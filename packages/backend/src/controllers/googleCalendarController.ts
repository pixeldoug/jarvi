/**
 * Google Calendar connection endpoints (/api/google-calendar).
 *
 * The OAuth dance mirrors Gmail's (gmailController.ts): `connect` returns the
 * consent URL with a signed state, Google comes back to `callback` without our
 * bearer token, and the web app redeems a sealed handoff on `complete` with
 * the user's JWT, so only the user who started the flow ends up connected.
 */
import { Request, Response } from 'express';
import { sendError } from '../i18n/http';
import { channelRetirement } from '../services/googleCalendar/push';
import { getGmailTokens } from '../services/gmailService';
import {
  buildCalendarAuthUrl,
  CALENDAR_HANDOFF_TTL_MS,
  createCalendarOAuthClient,
  createCalendarState,
  readCalendarState,
  grantsCalendarEvents,
  isGoogleCalendarConfigured,
  openCalendarHandoff,
  sealCalendarHandoff,
} from '../services/googleCalendar/oauth';
import {
  deleteConnection,
  CalendarConnectionChanged,
  CalendarRecoveryRequired,
  type CalendarConnection,
  listConnections,
  calendarDb,
  getConnectionTokens,
  saveConnection,
  saveSettings,
} from '../services/googleCalendar/store';
import {
  disableCalendarImports,
  importWindowDays,
  purgeCalendarConnection,
  serializeCalendarChange,
  syncUserCalendar,
} from '../services/googleCalendar/sync';

const frontendAppUrl = (params: Record<string, string>): string => {
  const redirectBase = (process.env.FRONTEND_URL ?? 'http://localhost:3000').split(',')[0].trim().replace(/\/$/, '');
  return `${redirectBase}/apps?${new URLSearchParams({ app: 'google-calendar', ...params }).toString()}`;
};

/** Answers 503 and returns false while the OAuth env vars are missing. */
const requireConfigured = (req: Request, res: Response): boolean => {
  if (isGoogleCalendarConfigured()) return true;
  sendError(res, req, 503, 'GOOGLE_CALENDAR_NOT_CONFIGURED', 'errors.googleCalendar.notConfigured');
  return false;
};

/**
 * Withdraws Jarvi's access at Google. A Google account has ONE grant per
 * OAuth client, shared by every token issued to it, so revoking here would
 * also cut a Gmail connection made with the same client: callers skip it then.
 */
const revokeGrant = async (refreshToken: string, context: string): Promise<void> => {
  try {
    await createCalendarOAuthClient().revokeToken(refreshToken);
  } catch {
    console.warn(`[googleCalendarController] revoke (${context}) failed`);
  }
};

// The same Google identity can also be attached to a different Jarvi user.
// If we cannot rule out a shared Calendar grant, only disconnect locally.
async function sharedCalendarGrant(connection: CalendarConnection): Promise<boolean> {
  if (!connection.email && !connection.subject) return true;
  const row = await calendarDb.one(
    `SELECT 1 FROM google_calendar_connections
     WHERE (lower(trim(google_email)) = $1 OR google_subject = $2)
       AND NOT (user_id = $3 AND connection_id = $4) LIMIT 1`,
    [connection.email?.trim().toLowerCase() ?? null, connection.subject, connection.userId, connection.id],
  );
  return Boolean(row);
}

async function removeAccountCalendar(userId: string): Promise<void> {
  const accounts = await listConnections(userId);
  const revocations = Promise.allSettled(accounts.map(async account => {
    if (!isGoogleCalendarConfigured()) return;
    const tokens = await getConnectionTokens(userId, account.id);
    if (tokens && !await sharedCalendarGrant(account)) await revokeGrant(tokens.refreshToken, 'account deletion');
  }));
  await Promise.allSettled(accounts.map(account =>
    saveSettings(userId, { importEvents: false, exportTasks: false }, account)));
  await Promise.all([revocations, purgeCalendarConnection(userId)]);
}

// No implicit first-account fallback. Old clients may omit the ID only
// while the choice is unambiguous. A stale tab cannot disconnect a new grant.
async function requestedConnection(userId: string, input: { connectionId?: unknown; connectedAt?: unknown } = {}) {
  const { connectionId, connectedAt } = input;
  if (connectionId !== undefined && (typeof connectionId !== 'string' || !connectionId)) {
    throw new CalendarConnectionChanged();
  }
  const accounts = await listConnections(userId, connectionId);
  const [account] = accounts;
  if (accounts.length > 1 || (connectionId !== undefined && !account) ||
      (connectedAt !== undefined && connectedAt !== account?.connectedAt)) throw new CalendarConnectionChanged();
  return account;
}

function changed(req: Request, res: Response, connectionId?: string): void {
  sendError(res, req, 409, 'GOOGLE_CALENDAR_CONNECTION_CHANGED', 'errors.googleCalendar.connectionChanged',
    undefined, connectionId ? { connectionId } : undefined);
}

/**
 * Best-effort: drops the user's calendar grant at Google and the connection
 * itself. For account deletion (the Gmail tokens go with the account, so
 * nothing else needs the grant).
 */
export const revokeGoogleCalendarAccess = async (userId: string): Promise<void> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    // One deadline for the entire cleanup, including both remote calls.
    await Promise.race([
      removeAccountCalendar(userId),
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, 10_000);
        timer.unref?.();
      }),
    ]);
  } catch (error) {
    console.error('[googleCalendarController] cleanup before deletion failed:', error);
  } finally {
    clearTimeout(timer);
  }
};

// ---------------------------------------------------------------------------
// GET /status
// ---------------------------------------------------------------------------

// The legacy UI displays exactly one connection and sends no target on
// reconnect. Keep its OAuth request bound to the account in that summary.
function summaryConnection(accounts: CalendarConnection[]): CalendarConnection | undefined {
  return accounts.find(account => account.exportTasks) ?? accounts[0];
}

export const googleCalendarStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const configured = isGoogleCalendarConfigured();
    const connections = await listConnections(req.user.id);
    const connection = summaryConnection(connections);
    const accounts = connections.map(
      ({ id, email, connectedAt, importEvents, exportTasks, needsReconnect, lastSyncedAt, lastSyncError }) =>
        ({ id, email, connectedAt, importEvents, exportTasks, needsReconnect, lastSyncedAt, lastSyncError }),
    );
    res.json({
      configured,
      connected: accounts.length > 0,
      taskExportActive: configured && accounts.some(account => account.exportTasks && !account.needsReconnect),
      accounts,
      email: connection?.email ?? null,
      importEvents: connection?.importEvents ?? true,
      exportTasks: connection?.exportTasks ?? true,
      needsReconnect: connection?.needsReconnect ?? false,
      lastSyncedAt: connection?.lastSyncedAt ?? null,
      importDays: importWindowDays(),
    });
  } catch (error) {
    console.error('[googleCalendarController] status error:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

// ---------------------------------------------------------------------------
// GET /connect
// ---------------------------------------------------------------------------

export const googleCalendarConnect = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    if (!requireConfigured(req, res)) return;

    let account: CalendarConnection | undefined;
    if (req.query?.connectionId !== undefined) {
      account = await requestedConnection(req.user.id, req.query);
    } else if (req.query?.intent !== 'add') {
      // Another tab may already have repaired the grant. Only an explicit
      // addition can connect a different identity when an account exists.
      account = summaryConnection(await listConnections(req.user.id));
    }
    const target = account && { id: account.id, connectedAt: account.connectedAt };
    res.json({ url: buildCalendarAuthUrl(createCalendarState(req.user.id, target)) });
  } catch (error) {
    if (error instanceof CalendarConnectionChanged) return changed(req, res);
    console.error('[googleCalendarController] connect error:', error);
    sendError(res, req, 500, 'GOOGLE_CALENDAR_CONNECT_FAILED', 'errors.googleCalendar.connectFailed');
  }
};

// ---------------------------------------------------------------------------
// GET /callback — Google redirects here; no bearer token on this request
// ---------------------------------------------------------------------------

export const googleCalendarCallback = async (req: Request, res: Response): Promise<void> => {
  // Query values can arrive as arrays or objects (`?code[x]=1`): only strings go on.
  const { state, error: oauthError } = req.query as Record<string, unknown>;
  const code = typeof req.query.code === 'string' ? req.query.code : undefined;

  if (oauthError !== undefined && oauthError !== '') {
    // Google's own short codes ("access_denied"); anything else (objects
    // included) is not read, let alone echoed.
    const reason = typeof oauthError === 'string' && /^[a-z_]{1,40}$/.test(oauthError) ? oauthError : 'oauth_error';
    res.redirect(frontendAppUrl({ gcal: 'error', reason }));
    return;
  }

  const intent = code && state ? readCalendarState(state) : null;
  if (!code || !intent || !isGoogleCalendarConfigured()) {
    res.redirect(frontendAppUrl({ gcal: 'error', reason: 'invalid_state' }));
    return;
  }

  try {
    const client = createCalendarOAuthClient();
    const { tokens } = await client.getToken(code);
    if (!tokens.access_token || !tokens.refresh_token) {
      res.redirect(frontendAppUrl({ gcal: 'error', reason: 'no_refresh_token' }));
      return;
    }
    // The consent screen lets the user untick the calendar permission.
    if (!grantsCalendarEvents(tokens.scope)) {
      res.redirect(frontendAppUrl({ gcal: 'error', reason: 'missing_permission' }));
      return;
    }

    const identity = tokens.id_token && (await client.verifyIdToken({
      idToken: tokens.id_token, audience: process.env.GOOGLE_CLIENT_ID_OAUTH?.trim(),
    })).getPayload();
    if (!identity || !identity.sub || !identity.email || !identity.email_verified) {
      res.redirect(frontendAppUrl({ gcal: 'error', reason: 'missing_permission' }));
      return;
    }
    const handoff = sealCalendarHandoff({
      ...intent,
      sub: identity.sub,
      at: tokens.access_token,
      rt: tokens.refresh_token,
      em: identity.email,
      exp: Date.now() + CALENDAR_HANDOFF_TTL_MS,
    });
    res.redirect(frontendAppUrl({ gcal: 'confirm', handoff }));
  } catch (error) {
    // Verification errors may include the ID token.
    console.warn('[googleCalendarController] token exchange or verification failed');
    res.redirect(frontendAppUrl({ gcal: 'error', reason: 'token_exchange_failed' }));
  }
};

// ---------------------------------------------------------------------------
// POST /complete — saves the handoff's tokens for the signed-in user
// ---------------------------------------------------------------------------

export const googleCalendarComplete = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    if (!requireConfigured(req, res)) return;

    const handoff = openCalendarHandoff((req.body ?? {}).handoff);
    if (!handoff?.sub || !handoff.em) {
      sendError(res, req, 400, 'INVALID_HANDOFF', 'errors.googleCalendar.invalidHandoff');
      return;
    }

    if (handoff.uid !== req.user.id) {
      // A revoke could also break the rightful owner's Calendar or Gmail.
      // Discard this handoff without touching any Google grant.
      sendError(res, req, 403, 'ACCOUNT_MISMATCH', 'errors.googleCalendar.accountMismatch');
      return;
    }

    const userId = req.user.id;
    const retirement = channelRetirement(userId);
    const choice = req.body?.recovery;
    const recovery = handoff.recoveryVersion && (choice === 'recover' || choice === 'separate')
      ? { version: handoff.recoveryVersion, choice } : undefined;
    if (Boolean(handoff.recoveryVersion) !== Boolean(recovery) || (choice !== undefined && !recovery)) {
      return changed(req, res, handoff.target?.id);
    }
    let connectionId: string;
    try {
      connectionId = await serializeCalendarChange(userId, () =>
        saveConnection(userId, { accessToken: handoff.at, refreshToken: handoff.rt }, handoff.em,
          retirement.capture, handoff.sub, handoff.target, recovery),
      );
    } catch (error) {
      // The redirect discarded the UI selection. Only the authenticated
      // handoff can identify the original target, even if its grant changed.
      if (error instanceof CalendarConnectionChanged) return changed(req, res, handoff.target?.id);
      if (!(error instanceof CalendarRecoveryRequired)) throw error;
      // No tokens are saved and no sync starts before confirmation. Bind the
      // decision to this identity, Jarvi user, snapshot and original expiry.
      res.setHeader('Cache-Control', 'no-store');
      return sendError(res, req, 409, 'GOOGLE_CALENDAR_RECOVERY_REQUIRED', 'errors.googleCalendar.recoveryRequired',
        undefined, {
          email: handoff.em,
          canConnectSeparately: !handoff.target,
          expiresAt: handoff.exp,
          handoff: sealCalendarHandoff({ ...handoff, recoveryVersion: error.version }),
        });
    }
    void retirement.stopAfterCommit();
    // First sync in the background: the response doesn't wait for Google.
    void syncUserCalendar(userId, { connectionId });

    res.json({ success: true, email: handoff.em, connectionId });
  } catch (error) {
    console.error('[googleCalendarController] complete error:', error);
    sendError(res, req, 500, 'GOOGLE_CALENDAR_COMPLETE_FAILED', 'errors.googleCalendar.completeFailed');
  }
};

// ---------------------------------------------------------------------------
// PATCH /settings — { importEvents?: boolean; exportTasks?: boolean }
// ---------------------------------------------------------------------------

export const googleCalendarSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { importEvents, exportTasks } = (req.body ?? {}) as { importEvents?: unknown; exportTasks?: unknown };
    const invalid = (value: unknown) => value !== undefined && typeof value !== 'boolean';
    if (invalid(importEvents) || invalid(exportTasks) || (importEvents === undefined && exportTasks === undefined)) {
      sendError(res, req, 400, 'INVALID_SETTINGS', 'errors.googleCalendar.invalidSettings');
      return;
    }

    const userId = req.user.id;
    const expected = await requestedConnection(userId, req.body);
    if (!expected) {
      sendError(res, req, 400, 'GOOGLE_CALENDAR_NOT_CONNECTED', 'errors.googleCalendar.notConnected');
      return;
    }

    const exportSetting = typeof exportTasks === 'boolean' ? exportTasks : undefined;
    const applySettings = async () => {
      // A legacy request without a grant version must not follow a reconnect
      // while it waits. Refresh the switch values for the same grant only.
      const current = exportSetting === undefined ? expected : await requestedConnection(userId, req.body);
      if (current?.id !== expected.id || current.connectedAt !== expected.connectedAt) throw new CalendarConnectionChanged();
      if (importEvents === false) {
        await disableCalendarImports(current, exportSetting);
      } else {
        await saveSettings(userId, { importEvents: importEvents === true ? true : undefined, exportTasks: exportSetting }, current);
      }
      return current;
    };
    // Serialize destination changes with one outbound write, never the full sync.
    const connection = exportSetting === undefined
      ? await applySettings()
      : await serializeCalendarChange(userId, applySettings);

    const next = {
      importEvents: typeof importEvents === 'boolean' ? importEvents : connection.importEvents,
      exportTasks: exportSetting ?? connection.exportTasks,
    };
    // An import-only retry must not delay newly enabled exports. The
    // account-wide quota guard still applies to both directions.
    if (!connection.importEvents && next.importEvents) {
      void syncUserCalendar(userId, { connectionId: connection.id });
    } else if (!connection.exportTasks && next.exportTasks) {
      void syncUserCalendar(userId, { scope: 'export', connectionId: connection.id });
    }

    res.json({ success: true, ...next });
  } catch (error) {
    if (error instanceof CalendarConnectionChanged) return changed(req, res);
    console.error('[googleCalendarController] settings error:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

// ---------------------------------------------------------------------------
// POST /sync — { auto?: boolean }
// ---------------------------------------------------------------------------

/** `auto` syncs (the web app opening) are skipped when one ran this recently. */
const AUTO_SYNC_MIN_INTERVAL_MS = 2 * 60 * 1000;
/**
 * "Sincronizar agora" too, on a shorter leash: every run lists the calendar
 * with the Google quota all users share, so a client hammering the button (or
 * the endpoint) gets "nothing new" instead of one listing per request.
 */
const MANUAL_SYNC_MIN_INTERVAL_MS = 15 * 1000;

export const googleCalendarSyncNow = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const auto = (req.body ?? {}).auto === true;
    // The app opening asks on its own: a user without the integration is not an error.
    if (auto && !isGoogleCalendarConfigured()) {
      res.json({ status: 'not_connected' });
      return;
    }
    if (!requireConfigured(req, res)) return;

    const userId = req.user.id;
    if (auto && req.body?.connectionId === undefined) {
      const accounts = await listConnections(userId);
      const results = await Promise.all(accounts.map(account =>
        syncUserCalendar(userId, { connectionId: account.id, minIntervalMs: AUTO_SYNC_MIN_INTERVAL_MS })));
      if (results.length <= 1) res.json(results[0] ?? { status: 'not_connected' });
      else res.json({
        status: results.every(result => result.status === 'synced') ? 'synced' : 'partial',
        imported: results.reduce((sum, result) => sum + result.imported, 0),
        updated: results.reduce((sum, result) => sum + result.updated, 0),
        removed: results.reduce((sum, result) => sum + result.removed, 0),
      });
      return;
    }
    const connection = await requestedConnection(userId, req.body);
    if (!connection) {
      sendError(res, req, 400, 'GOOGLE_CALENDAR_NOT_CONNECTED', 'errors.googleCalendar.notConnected');
      return;
    }
    const result = await syncUserCalendar(userId, {
      connectionId: connection.id, expectedGrant: connection.connectedAt,
      minIntervalMs: auto ? AUTO_SYNC_MIN_INTERVAL_MS : MANUAL_SYNC_MIN_INTERVAL_MS,
    });
    if (auto) {
      res.json(result);
      return;
    }

    // Even a sync with no imports or writes can outlive the selected
    // grant. Recheck the original selection before any manual response.
    if (result.status === 'not_connected') return changed(req, res);
    await requestedConnection(userId, { connectionId: connection.id, connectedAt: connection.connectedAt });

    // Older clients treat any successful response as a completed sync.
    if (result.status === 'continuing' && req.body?.supportsContinuation !== true) {
      sendError(res, req, 409, 'GOOGLE_CALENDAR_SYNC_PENDING', 'errors.googleCalendar.syncPending');
      return;
    }
    if (result.status === 'needs_reconnect') {
      sendError(res, req, 409, 'GOOGLE_CALENDAR_RECONNECT', 'errors.googleCalendar.needsReconnect');
      return;
    }
    if (result.status === 'failed') {
      sendError(res, req, 502, 'GOOGLE_CALENDAR_SYNC_FAILED', 'errors.googleCalendar.syncFailed', undefined, {
        throttleReason: result.throttleReason, retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }
    res.json(result);
  } catch (error) {
    if (error instanceof CalendarConnectionChanged) return changed(req, res);
    console.error('[googleCalendarController] sync error:', error);
    sendError(res, req, 500, 'GOOGLE_CALENDAR_SYNC_FAILED', 'errors.googleCalendar.syncFailed');
  }
};

// ---------------------------------------------------------------------------
// DELETE /disconnect
// ---------------------------------------------------------------------------

export const googleCalendarDisconnect = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const userId = req.user.id;
    const connection = await requestedConnection(userId, req.body);
    if (!connection) {
      res.json({ success: true, removedTasks: 0 });
      return;
    }
    const retirement = channelRetirement(userId);
    const removedTasks = await serializeCalendarChange(userId, async () => {
      const tokens = isGoogleCalendarConfigured() ? await getConnectionTokens(userId, connection.id).catch(() => null) : null;
      const removed = await deleteConnection(userId, connection.connectedAt, retirement.capture, connection.id);
      if (removed === null) throw new CalendarConnectionChanged();
      await retirement.stopAfterCommit();
      // Gmail uses the same OAuth client. A local disconnect must never
      // revoke a shared grant. Fence reconnect until revocation finishes.
      try {
        if (tokens && !(await getGmailTokens(userId)) && !await sharedCalendarGrant(connection)) {
          await revokeGrant(tokens.refreshToken, 'disconnect');
        }
      } catch {
        console.warn('[googleCalendarController] skipped revocation after local disconnect');
      }
      return removed;
    });

    res.json({ success: true, removedTasks });
  } catch (error) {
    if (error instanceof CalendarConnectionChanged) return changed(req, res);
    console.error('[googleCalendarController] disconnect error:', error);
    sendError(res, req, 500, 'GOOGLE_CALENDAR_DISCONNECT_FAILED', 'errors.googleCalendar.disconnectFailed');
  }
};
