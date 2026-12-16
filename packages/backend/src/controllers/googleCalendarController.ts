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
  forgetCalendarData,
  importWindowDays,
  purgeCalendarConnection,
  removeImportedTasks,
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
const revokeGrant = (refreshToken: string, context: string): void => {
  createCalendarOAuthClient()
    .revokeToken(refreshToken)
    .catch((error) =>
      console.error(`[googleCalendarController] revoke (${context}) failed:`, {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
};

/**
 * Best-effort: drops the user's calendar grant at Google and the connection
 * itself. For account deletion (the Gmail tokens go with the account, so
 * nothing else needs the grant).
 */
export const revokeGoogleCalendarAccess = async (userId: string): Promise<void> => {
  try {
    if (!isGoogleCalendarConfigured()) return;
    const tokens = await getConnectionTokens(userId);
    if (tokens) revokeGrant(tokens.refreshToken, 'account deletion');
  } catch (error) {
    console.error('[googleCalendarController] revoke before deletion failed:', error);
  }
  try {
    // After any sync that is running: it must not write tasks or links for an
    // account that is going away. Bounded, so a slow sync can't hold the deletion.
    await Promise.race([
      purgeCalendarConnection(userId),
      new Promise<void>((resolve) => setTimeout(resolve, 10_000).unref?.()),
    ]);
  } catch (error) {
    console.error('[googleCalendarController] cleanup before deletion failed:', error);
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
      if (!inUse) revokeGrant(handoff.rt, 'account mismatch');
      sendError(res, req, 403, 'ACCOUNT_MISMATCH', 'errors.googleCalendar.accountMismatch');
      return;
    }

    const userId = req.user.id;
    const previous = await getConnection(userId);
    // A different Google account: what was mirrored from the old one goes away first.
    if (previous?.email && handoff.em && previous.email !== handoff.em) {
      await forgetCalendarData(userId);
    }

    await saveConnection(userId, { accessToken: handoff.at, refreshToken: handoff.rt }, handoff.em);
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
    await saveSettings(userId, {
      importEvents: typeof importEvents === 'boolean' ? importEvents : undefined,
      exportTasks: typeof exportTasks === 'boolean' ? exportTasks : undefined,
    });

    // Import off: the mirrored tasks leave the list. Anything turned on: catch up now.
    if (connection.importEvents && !next.importEvents) await removeImportedTasks(userId);
    const turnedOn =
      (!connection.importEvents && next.importEvents) || (!connection.exportTasks && next.exportTasks);
    if (turnedOn) void syncUserCalendar(userId);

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

    if (result.status === 'not_connected') {
      sendError(res, req, 400, 'GOOGLE_CALENDAR_NOT_CONNECTED', 'errors.googleCalendar.notConnected');
      return;
    }
    if (result.status === 'needs_reconnect') {
      sendError(res, req, 409, 'GOOGLE_CALENDAR_RECONNECT', 'errors.googleCalendar.needsReconnect');
      return;
    }
    if (result.status === 'failed') {
      sendError(res, req, 502, 'GOOGLE_CALENDAR_SYNC_FAILED', 'errors.googleCalendar.syncFailed');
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
    const tokens = isGoogleCalendarConfigured() ? await getConnectionTokens(userId).catch(() => null) : null;

    // Connection first: a sync that starts meanwhile finds nothing to do.
    await deleteConnection(userId);
    const removedTasks = await forgetCalendarData(userId, { keepImportHistory: true });

    // See revokeGrant: with Gmail connected, revoking would disconnect it too.
    if (tokens && !(await getGmailTokens(userId))) revokeGrant(tokens.refreshToken, 'disconnect');

    res.json({ success: true, removedTasks });
  } catch (error) {
    console.error('[googleCalendarController] disconnect error:', error);
    sendError(res, req, 500, 'GOOGLE_CALENDAR_DISCONNECT_FAILED', 'errors.googleCalendar.disconnectFailed');
  }
};
