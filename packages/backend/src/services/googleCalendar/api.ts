/**
 * The Google Calendar calls the sync makes, behind an interface so the
 * engine can be tested without Google (`__setCalendarApiFactoryForTesting`).
 * Everything runs on the user's primary calendar.
 */
import { google } from 'googleapis';
import type { CalendarEvent } from './mapping';
import { createCalendarOAuthClient, GOOGLE_REQUEST_TIMEOUT_MS } from './oauth';
import { getConnectionTokens, saveRefreshedTokens } from './store';

const CALENDAR_ID = 'primary';
const PAGE_SIZE = 250;
/** 10 pages of 250: beyond that the listing is reported as incomplete. */
const MAX_PAGES = 10;

export interface CalendarApi {
  /**
   * Events between the two instants, recurring ones expanded into their
   * occurrences. `complete` is false when the listing was cut short: the
   * caller must not read "missing" as "deleted".
   */
  listEvents(range: { timeMin: string; timeMax: string }): Promise<{ events: CalendarEvent[]; complete: boolean }>;
  /**
   * One event, as Google has it now (a deleted one may come back as
   * `cancelled`). Null when Google no longer has it at all.
   */
  getEvent(eventId: string): Promise<CalendarEvent | null>;
  /** 'exists' when the calendar already has an event with that id (even a deleted one). */
  insertEvent(event: CalendarEvent & { id: string }): Promise<'created' | 'exists'>;
  /** 'gone' when the event no longer exists, or is deleted (`cancelled`) and the patch doesn't revive it. */
  patchEvent(eventId: string, changes: CalendarEvent): Promise<'updated' | 'gone'>;
  /** Deleting an event that is already gone is not an error. */
  deleteEvent(eventId: string): Promise<void>;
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

const createGoogleCalendarApi = async (userId: string): Promise<CalendarApi> => {
  const tokens = await getConnectionTokens(userId);
  if (!tokens) throw new CalendarAuthError(`No Google Calendar tokens for user ${userId}`);

  const auth = createCalendarOAuthClient();
  auth.setCredentials({ access_token: tokens.accessToken, refresh_token: tokens.refreshToken });
  // Persist refreshed tokens, so the next sync doesn't start from an expired one.
  auth.on('tokens', (fresh) => {
    if (!fresh.access_token) return;
    saveRefreshedTokens(userId, {
      accessToken: fresh.access_token,
      refreshToken: fresh.refresh_token ?? tokens.refreshToken,
    }).catch((error) => console.error('[googleCalendar] could not save refreshed tokens:', error));
  });

  const calendar = google.calendar({ version: 'v3', auth, timeout: GOOGLE_REQUEST_TIMEOUT_MS });

  return {
    async listEvents({ timeMin, timeMax }) {
      const events: CalendarEvent[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const response = await calendar.events.list({
          calendarId: CALENDAR_ID,
          timeMin,
          timeMax,
          singleEvents: true,
          showDeleted: false,
          orderBy: 'startTime',
          maxResults: PAGE_SIZE,
          pageToken,
        });
        events.push(...(response.data.items ?? []));
        pageToken = response.data.nextPageToken ?? undefined;
        if (!pageToken) return { events, complete: true };
      }
      return { events, complete: false };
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

    async patchEvent(eventId, changes) {
      try {
        const response = await calendar.events.patch({ calendarId: CALENDAR_ID, eventId, requestBody: changes });
        // Google keeps a deleted event for a while, as `cancelled`, and a patch
        // still succeeds: it stays deleted unless the patch itself confirms it.
        if (response.data.status === 'cancelled' && changes.status !== 'confirmed') return 'gone';
        return 'updated';
      } catch (error) {
        if (isGone(error)) return 'gone';
        throw error;
      }
    },

    async deleteEvent(eventId) {
      try {
        await calendar.events.delete({ calendarId: CALENDAR_ID, eventId });
      } catch (error) {
        if (!isGone(error)) throw error;
      }
    },
  };
};

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export type CalendarApiFactory = (userId: string) => Promise<CalendarApi>;

let factory: CalendarApiFactory = createGoogleCalendarApi;

export const getCalendarApi = (userId: string): Promise<CalendarApi> => factory(userId);

export function __setCalendarApiFactoryForTesting(testFactory: CalendarApiFactory | null): void {
  factory = testFactory ?? createGoogleCalendarApi;
}
