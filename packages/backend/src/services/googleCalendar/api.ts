/**
 * The Google Calendar calls the sync makes, behind an interface so the
 * engine can be tested without Google (`__setCalendarApiFactoryForTesting`).
 * Everything runs on the user's primary calendar.
 */
import { google, type calendar_v3 } from 'googleapis';
import type { CalendarEvent } from './mapping';
import { createCalendarOAuthClient, GOOGLE_REQUEST_TIMEOUT_MS } from './oauth';
import { getCalendarGrant, saveRefreshedTokens } from './store';

const CALENDAR_ID = 'primary';
const PAGE_SIZE = 250;
/** Bound one worker turn. The next turn resumes at the saved page. */
const MAX_PAGES = 10;

export interface EventListing {
  events: CalendarEvent[];
  complete: boolean;
  nextPageToken?: string;
  nextSyncToken?: string;
  /** This request failed after at least one successful page. */
  pageFailure?: 'quota' | 'retry';
  /** Another worker has already scheduled this cooldown. */
  pausedUntil?: number;
}

/** Another worker has already recorded the quota error for this grant. */
export class CalendarQuotaPause extends Error {
  constructor(readonly retryAt: number) {
    super('Calendar quota cooldown in progress');
  }
}

/** A rejected continuation invalidates the listing. Keep only IDs for a fresh lookup. */
export class CalendarPageRejected extends Error {
  constructor(readonly code: 400 | 410, readonly eventIds: string[]) {
    super('Calendar page rejected');
  }
}

export type EventQuery = ({ timeMin: string; timeMax: string } | { syncToken: string }) & { pageToken?: string };

const transportCodes = new Set([
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNRESET', 'ECONNABORTED', 'ECONNREFUSED',
  'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);

function retryablePageFailure(error: unknown): boolean {
  const status = googleErrorStatus(error);
  // DOMException also has a numeric code (e.g. 23 for TimeoutError).
  if (status !== null && status >= 100) return status === 408 || status >= 500;
  // Transport errors can be wrapped by the HTTP client without a response.
  const cause = error as { cause?: unknown; error?: unknown } | null;
  return [error, cause?.cause, cause?.error].some(item => {
    const e = item as { code?: string; name?: string; type?: string } | null;
    return transportCodes.has(e?.code ?? '') || e?.name === 'TimeoutError' ||
      e?.name === 'AbortError' || e?.type === 'request-timeout';
  });
}

export async function listEventBatch(
  query: EventQuery,
  fetchPage: (pageToken?: string) => Promise<calendar_v3.Schema$Events>,
  beforePage: () => Promise<void>,
): Promise<EventListing> {
  const events: CalendarEvent[] = [];
  let pageToken = query.pageToken;
  for (let page = 0; page < MAX_PAGES; page++) {
    try {
      await beforePage();
    } catch (error) {
      // A failed lease check must never be mistaken for a Google timeout.
      if (page === 0 || !(error instanceof CalendarQuotaPause)) throw error;
      return { events, complete: false, nextPageToken: pageToken, pausedUntil: error.retryAt };
    }
    let data: calendar_v3.Schema$Events;
    try {
      data = await fetchPage(pageToken);
    } catch (error) {
      // The first failed page is still unread. Let the caller persist earlier
      // pages and their cancellations without advancing the sync token.
      if (page === 0 || isAuthRevoked(error)) throw error;
      const partial = { events, complete: false, nextPageToken: pageToken };
      if (isRateLimited(error)) return { ...partial, pageFailure: 'quota' };
      if (retryablePageFailure(error)) return { ...partial, pageFailure: 'retry' };
      const status = googleErrorStatus(error);
      if (status === 400 || status === 410) {
        throw new CalendarPageRejected(status, events.flatMap(event => event.id ? [event.id] : []));
      }
      throw error;
    }
    events.push(...(data.items ?? []));
    pageToken = data.nextPageToken ?? undefined;
    if (!pageToken) return { events, complete: true, nextSyncToken: data.nextSyncToken ?? undefined };
  }
  return { events, complete: false, nextPageToken: pageToken };
}

export interface CalendarApi {
  watchEvents(channel: { id: string; token: string; address: string }): Promise<{
    resourceId: string;
    expiresAt: number;
  }>;
  stopChannel(id: string, resourceId: string): Promise<void>;
  /**
   * Initial window or changed events, recurring ones expanded into their
   * occurrences. `complete` is false when the listing was cut short: the
   * caller must not read "missing" as "deleted".
   */
  listEvents(query: EventQuery, beforePage: () => Promise<void>): Promise<EventListing>;
  /**
   * One event, as Google has it now (a deleted one may come back as
   * `cancelled`). Null when Google no longer has it at all.
   */
  getEvent(eventId: string): Promise<CalendarEvent | null>;
  /** 'exists' when the calendar already has an event with that id (even a deleted one). */
  insertEvent(event: CalendarEvent & { id: string }): Promise<'created' | 'exists'>;
  /** 'gone' for 404/410, or a still-cancelled event on an ordinary edit.
   * A confirmation that returns a cancellation has an uncertain outcome. */
  patchEvent(eventId: string, changes: CalendarEvent, etag?: string): Promise<'updated' | 'gone'>;
  /** A prior manual deletion must survive undo of a Jarvi task deletion. */
  deleteEvent(eventId: string): Promise<'deleted' | 'gone'>;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** No usable tokens for the user: the connection has to be made again. */
export class CalendarAuthError extends Error {
  constructor(message = 'Google Calendar authorization is no longer valid') {
    super(message);
    this.name = 'CalendarAuthError';
  }
}

interface GoogleErrorShape {
  code?: number | string;
  status?: number;
  message?: string;
  response?: { status?: number; data?: { error?: unknown; error_description?: unknown } };
}

export const googleErrorStatus = (error: unknown): number | null => {
  const shape = error as GoogleErrorShape | null;
  const status = shape?.response?.status ?? shape?.status ?? shape?.code;
  const parsed = typeof status === 'string' ? Number(status) : status;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
};

/** The refresh token was revoked or expired, or the access was withdrawn. */
export const isAuthRevoked = (error: unknown): boolean => {
  if (error instanceof CalendarAuthError) return true;
  const shape = error as GoogleErrorShape | null;
  const oauthError = shape?.response?.data?.error;
  if (oauthError === 'invalid_grant') return true;
  if (typeof shape?.message === 'string' && shape.message.includes('invalid_grant')) return true;
  return googleErrorStatus(error) === 401;
};

/** Google is throttling us: stop this run and try again on the next one. */
export const isRateLimited = (error: unknown): boolean => {
  const status = googleErrorStatus(error);
  if (status === 429) return true;
  if (status !== 403) return false;
  const message = String((error as GoogleErrorShape | null)?.message ?? '').toLowerCase();
  return message.includes('rate limit') || message.includes('quota');
};

const isGone = (error: unknown): boolean => {
  const status = googleErrorStatus(error);
  return status === 404 || status === 410;
};

// ---------------------------------------------------------------------------
// googleapis implementation
// ---------------------------------------------------------------------------

const createGoogleCalendarApi = async (userId: string, expectedGrant?: string, connectionId?: string): Promise<CalendarApi> => {
  const tokens = await getCalendarGrant(userId, connectionId);
  if (!tokens) throw new CalendarAuthError(`No Google Calendar tokens for user ${userId}`);
  if (expectedGrant && tokens.connectedAt !== expectedGrant) throw new Error('Calendar connection changed');

  const auth = createCalendarOAuthClient();
  auth.setCredentials({ access_token: tokens.accessToken, refresh_token: tokens.refreshToken });
  // Persist refreshed tokens, so the next sync doesn't start from an expired one.
  auth.on('tokens', (fresh) => {
    if (!fresh.access_token) return;
    saveRefreshedTokens(userId, tokens.connectedAt, {
      accessToken: fresh.access_token,
      refreshToken: fresh.refresh_token ?? tokens.refreshToken,
    }, connectionId).catch((error) => console.error('[googleCalendar] could not save refreshed tokens:', error));
  });

  const calendar = google.calendar({ version: 'v3', auth, timeout: GOOGLE_REQUEST_TIMEOUT_MS });

  return {
    async watchEvents(channel) {
      const { data } = await calendar.events.watch({
        calendarId: CALENDAR_ID,
        requestBody: { ...channel, type: 'web_hook' },
      });
      const expiresAt = Number(data.expiration);
      if (!data.resourceId || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        throw new Error('Invalid Google Calendar channel');
      }
      return { resourceId: data.resourceId, expiresAt };
    },

    async stopChannel(id, resourceId) {
      try {
        await calendar.channels.stop({ requestBody: { id, resourceId } });
      } catch (error) {
        if (!isGone(error)) throw error;
      }
    },

    async listEvents(query, beforePage) {
      return listEventBatch(query, async (pageToken) => {
        const response = await calendar.events.list({
          calendarId: CALENDAR_ID,
          // Only the initial listing is bounded. A delta must not send
          // timeMin, timeMax, orderBy or showDeleted=false.
          ...query,
          singleEvents: true,
          showDeleted: true,
          maxResults: PAGE_SIZE,
          pageToken,
        });
        return response.data;
      }, beforePage);
    },

    async getEvent(eventId) {
      try {
        const response = await calendar.events.get({ calendarId: CALENDAR_ID, eventId });
        return response.data;
      } catch (error) {
        if (isGone(error)) return null;
        throw error;
      }
    },

    async insertEvent(event) {
      try {
        await calendar.events.insert({ calendarId: CALENDAR_ID, requestBody: event });
        return 'created';
      } catch (error) {
        if (googleErrorStatus(error) === 409) return 'exists';
        throw error;
      }
    },

    async patchEvent(eventId, changes, etag) {
      try {
        // Only the engine can reconcile a lost confirmation response. A
        // blind retry could undo a newer cancellation by the calendar owner.
        const options = changes.status === 'confirmed'
          ? { retry: false, headers: etag ? { 'If-Match': etag } : undefined }
          : {};
        const response = await calendar.events.patch({ calendarId: CALENDAR_ID, eventId, requestBody: changes }, options);
        // Google keeps a deleted event for a while, as `cancelled`, and a patch
        // still succeeds: it stays deleted unless the patch itself confirms it.
        if (response.data.status === 'cancelled') {
          if (changes.status === 'confirmed') throw new Error('Calendar confirmation returned a cancellation');
          return 'gone';
        }
        return 'updated';
      } catch (error) {
        if (isGone(error)) return 'gone';
        throw error;
      }
    },

    async deleteEvent(eventId) {
      try {
        // Let the sync engine reconcile ambiguous results. A transparent
        // retry might report our own successful DELETE as already gone.
        await calendar.events.delete({ calendarId: CALENDAR_ID, eventId }, { retry: false });
        return 'deleted';
      } catch (error) {
        if (isGone(error)) return 'gone';
        throw error;
      }
    },
  };
};

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export type CalendarApiFactory = (userId: string, expectedGrant?: string, connectionId?: string) => Promise<CalendarApi>;

let factory: CalendarApiFactory = createGoogleCalendarApi;

export const getCalendarApi: CalendarApiFactory = (userId, expectedGrant, connectionId) => factory(userId, expectedGrant, connectionId);

export function __setCalendarApiFactoryForTesting(testFactory: CalendarApiFactory | null): void {
  factory = testFactory ?? createGoogleCalendarApi;
}
