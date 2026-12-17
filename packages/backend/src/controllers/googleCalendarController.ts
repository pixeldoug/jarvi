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
  emailFromIdToken,
  grantsCalendarEvents,
  isGoogleCalendarConfigured,
  openCalendarHandoff,
  sealCalendarHandoff,
  verifyCalendarState,
} from '../services/googleCalendar/oauth';
import {
  deleteConnection,
  getConnection,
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
  } catch (error) {
    console.error(`[googleCalendarController] revoke (${context}) failed:`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

async function removeAccountCalendar(userId: string): Promise<void> {
  // Read the token before deleting it. Once captured, revocation is
  // independent of the switches, local cleanup and remote channel stop.
  const tokens = isGoogleCalendarConfigured() ? await getConnectionTokens(userId).catch(error => {
    console.error('[googleCalendarController] token lookup before deletion failed:', error);
    return null;
  }) : null;
  const revoke = tokens && revokeGrant(tokens.refreshToken, 'account deletion');
  await saveSettings(userId, { importEvents: false, exportTasks: false }).catch(error => {
    console.error('[googleCalendarController] disabling sync before deletion failed:', error);
  });
  await Promise.all([revoke, purgeCalendarConnection(userId)]);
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

export const googleCalendarStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const configured = isGoogleCalendarConfigured();
    const connection = await getConnection(req.user.id);
    res.json({
      configured,
      connected: connection !== null,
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

export const googleCalendarConnect = (req: Request, res: Response): void => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    if (!requireConfigured(req, res)) return;

    res.json({ url: buildCalendarAuthUrl(createCalendarState(req.user.id)) });
  } catch (error) {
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

  const stateUserId = code && state ? verifyCalendarState(state) : null;
  if (!code || !stateUserId || !isGoogleCalendarConfigured()) {
    res.redirect(frontendAppUrl({ gcal: 'error', reason: 'invalid_state' }));
    return;
  }

  try {
    const { tokens } = await createCalendarOAuthClient().getToken(code);
    if (!tokens.access_token || !tokens.refresh_token) {
      res.redirect(frontendAppUrl({ gcal: 'error', reason: 'no_refresh_token' }));
      return;
    }
    // The consent screen lets the user untick the calendar permission.
    if (!grantsCalendarEvents(tokens.scope)) {
      res.redirect(frontendAppUrl({ gcal: 'error', reason: 'missing_permission' }));
      return;
    }

    const handoff = sealCalendarHandoff({
      uid: stateUserId,
      at: tokens.access_token,
      rt: tokens.refresh_token,
      em: emailFromIdToken(tokens.id_token),
      exp: Date.now() + CALENDAR_HANDOFF_TTL_MS,
    });
    res.redirect(frontendAppUrl({ gcal: 'confirm', handoff }));
  } catch (error) {
    console.error('[googleCalendarController] callback error:', {
      error: error instanceof Error ? error.message : String(error),
    });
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
    if (!handoff) {
      sendError(res, req, 400, 'INVALID_HANDOFF', 'errors.googleCalendar.invalidHandoff');
      return;
    }

    if (handoff.uid !== req.user.id) {
      // Someone else's connect link: this person granted calendar access to a
      // Jarvi account that isn't theirs. The tokens are dropped here (the
      // handoff is the only copy and it expires in minutes), and the grant is
      // killed too, unless this person already uses it: a revoke takes every
      // connection of that Google account with it (see revokeGrant), which
      // would let anyone with a link disconnect somebody else's Gmail and Calendar.
      const userId = req.user.id;
      const inUse =
        (await getConnection(userId).catch(() => null)) !== null ||
        (await getGmailTokens(userId).catch(() => null)) !== null;
      if (!inUse) void revokeGrant(handoff.rt, 'account mismatch');
      sendError(res, req, 403, 'ACCOUNT_MISMATCH', 'errors.googleCalendar.accountMismatch');
      return;
    }

    const userId = req.user.id;
    const retirement = channelRetirement(userId);
    await serializeCalendarChange(userId, () =>
      saveConnection(userId, { accessToken: handoff.at, refreshToken: handoff.rt }, handoff.em, retirement.capture),
    );
    void retirement.stopAfterCommit();
    // First sync in the background: the response doesn't wait for Google.
    void syncUserCalendar(userId);

    res.json({ success: true, email: handoff.em });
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
    const connection = await getConnection(userId);
    if (!connection) {
      sendError(res, req, 400, 'GOOGLE_CALENDAR_NOT_CONNECTED', 'errors.googleCalendar.notConnected');
      return;
    }

    const next = {
      importEvents: typeof importEvents === 'boolean' ? importEvents : connection.importEvents,
      exportTasks: typeof exportTasks === 'boolean' ? exportTasks : connection.exportTasks,
    };
    const exportSetting = typeof exportTasks === 'boolean' ? exportTasks : undefined;
    if (importEvents === false) {
      await disableCalendarImports(connection, exportSetting);
    } else {
      await saveSettings(userId, { importEvents: importEvents === true ? true : undefined, exportTasks: exportSetting });
    }

    // An import-only retry must not delay newly enabled exports. The
    // account-wide quota guard still applies to both directions.
    if (!connection.importEvents && next.importEvents) {
      void syncUserCalendar(userId);
    } else if (!connection.exportTasks && next.exportTasks) {
      void syncUserCalendar(userId, { scope: 'export' });
    }

    res.json({ success: true, ...next });
  } catch (error) {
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

    const result = await syncUserCalendar(req.user.id, {
      minIntervalMs: auto ? AUTO_SYNC_MIN_INTERVAL_MS : MANUAL_SYNC_MIN_INTERVAL_MS,
    });
    if (auto) {
      res.json(result);
      return;
    }

    // Older clients treat any successful response as a completed sync.
    if (result.status === 'continuing' && req.body?.supportsContinuation !== true) {
      sendError(res, req, 409, 'GOOGLE_CALENDAR_SYNC_PENDING', 'errors.googleCalendar.syncPending');
      return;
    }
    if (result.status === 'not_connected') {
      sendError(res, req, 400, 'GOOGLE_CALENDAR_NOT_CONNECTED', 'errors.googleCalendar.notConnected');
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
    const connection = await getConnection(userId);
    if (!connection) {
      res.json({ success: true, removedTasks: 0 });
      return;
    }
    const tokens = isGoogleCalendarConfigured() ? await getConnectionTokens(userId).catch(() => null) : null;
    const retirement = channelRetirement(userId);
    // Atomically fence the worker and remove open mirrors. A newer OAuth
    // grant supersedes this request, including any remote revocation.
    const removedTasks = await serializeCalendarChange(userId, () =>
      deleteConnection(userId, connection.connectedAt, retirement.capture));
    if (removedTasks === null) {
      sendError(res, req, 409, 'GOOGLE_CALENDAR_CONNECTION_CHANGED', 'errors.googleCalendar.connectionChanged');
      return;
    }
    await retirement.stopAfterCommit();
    // With Gmail connected, revoking would disconnect it too.
    if (tokens && !(await getGmailTokens(userId)) && !(await getConnection(userId))) {
      void revokeGrant(tokens.refreshToken, 'disconnect');
    }

    res.json({ success: true, removedTasks });
  } catch (error) {
    console.error('[googleCalendarController] disconnect error:', error);
    sendError(res, req, 500, 'GOOGLE_CALENDAR_DISCONNECT_FAILED', 'errors.googleCalendar.disconnectFailed');
  }
};
