/**
 * Google Calendar <-> Jarvi task mapping. Pure functions: no database, no
 * network (see sync.ts for the engine that uses them).
 *
 * A task's schedule is `due_date` (YYYY-MM-DD) plus `time` (HH:MM), both wall
 * clock in the user's timezone, like the rest of the app (reminderService).
 */
import crypto from 'crypto';
import type { calendar_v3 } from 'googleapis';

export type CalendarEvent = calendar_v3.Schema$Event;

/** Source of a task that mirrors a Google Calendar event. */
export const GOOGLE_CALENDAR_TASK_SOURCE = 'google_calendar';

/** Marks an event Jarvi created, so the import never turns it back into a task. */
export const JARVI_TASK_PROPERTY = 'jarviTaskId';

/** A task has no duration; its event gets this one. */
export const EXPORTED_EVENT_MINUTES = 30;

const MAX_TITLE_LENGTH = 300;

// C0/C1 controls, line/paragraph separators and the bidi overrides/isolates.
const UNSAFE_TITLE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * An event's title as one line of plain text. Whoever sent the invitation
 * wrote it, and it ends up in the task list, in WhatsApp messages and in what
 * the assistant reads: no line breaks to fake a second message or a section,
 * no direction overrides to show one text and mean another. Cut by code
 * point, so an emoji is never left in half.
 */
export const cleanEventTitle = (summary: unknown): string => {
  if (typeof summary !== 'string') return '';
  const oneLine = summary.replace(UNSAFE_TITLE_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(oneLine).slice(0, MAX_TITLE_LENGTH).join('').trim();
};

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** `YYYY-MM-DD` from what the drivers return (Date in PostgreSQL, text in SQLite). */
export const dateOnly = (value: string | Date | null | undefined): string | null => {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    // node-postgres reads a TIMESTAMP (no zone) as that wall clock in the
    // server's zone: the local fields are the stored day, whatever TZ is.
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
};

/** `HH:MM` from "9:30" / "09:30" / "09:30:00"; null when it isn't a clock time. */
export const normalizeClock = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

/** The wall clock an instant shows in `timezone`. */
export const zonedWallClock = (instant: Date, timezone: string): { date: string; time: string } => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
  const hour = String(Number(get('hour')) % 24).padStart(2, '0');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}` };
};

export const addDaysToDate = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  const next = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
};

/** Wall-clock arithmetic (23:50 + 30 min is 00:20 the next day). */
export const addMinutesToWallClock = (
  date: string,
  time: string,
  minutes: number,
): { date: string; time: string } => {
  const [y, m, d] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const next = new Date(Date.UTC(y, (m || 1) - 1, d || 1, hour, minute + minutes));
  return { date: next.toISOString().slice(0, 10), time: next.toISOString().slice(11, 16) };
};

// ---------------------------------------------------------------------------
// Google event -> task
// ---------------------------------------------------------------------------

export const isJarviEvent = (event: CalendarEvent): boolean =>
  Boolean(event.extendedProperties?.private?.[JARVI_TASK_PROPERTY]);

/**
 * Events that become tasks: the ones the user put on their calendar, and the
 * invitations they answered "yes" or "maybe".
 *
 * An invitation nobody answered and an event Google created from an e-mail
 * (`fromGmail`) are on the calendar because someone else sent something, with
 * no action from the user. Their titles would go straight into the task list,
 * the WhatsApp summaries and what the assistant reads, so they wait for the
 * user's answer in Google first.
 *
 * Also left out: cancelled events, declined invitations, Jarvi's own events,
 * and the non-meeting kinds Google keeps in the same list (working location,
 * out of office, focus time, birthdays).
 */
export const shouldImportEvent = (event: CalendarEvent): boolean => {
  if (!event.id || event.status === 'cancelled') return false;
  if (isJarviEvent(event)) return false;
  if (event.eventType && event.eventType !== 'default') return false;
  // No entry for the user among the guests: it is their own event.
  const self = event.attendees?.find((attendee) => attendee.self);
  if (!self || event.organizer?.self) return true;
  return self.responseStatus === 'accepted' || self.responseStatus === 'tentative';
};

export interface ImportedTaskFields {
  title: string;
  /** YYYY-MM-DD */
  dueDate: string;
  /** HH:MM; null for an all-day event */
  time: string | null;
}

/** Null when the event has no usable start. */
export const eventToTaskFields = (
  event: CalendarEvent,
  timezone: string,
  untitledTitle: string,
): ImportedTaskFields | null => {
  const title = cleanEventTitle(event.summary) || untitledTitle;

  const allDay = dateOnly(event.start?.date);
  if (allDay) return { title, dueDate: allDay, time: null };

  const startsAt = event.start?.dateTime ? new Date(event.start.dateTime) : null;
  if (!startsAt || Number.isNaN(startsAt.getTime())) return null;
  const { date, time } = zonedWallClock(startsAt, timezone);
  return { title, dueDate: date, time };
};

export const importFingerprint = (fields: ImportedTaskFields): string =>
  JSON.stringify([fields.title, fields.dueDate, fields.time]);

// ---------------------------------------------------------------------------
// Task -> Google event
// ---------------------------------------------------------------------------

export interface ExportableTask {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  dueDate: string;
  /** HH:MM */
  time: string;
}

export interface TaskScheduleRow {
  id: string;
  title: string;
  due_date: string | Date | null;
  time: string | null;
}

/** A task goes to the calendar only with both a day and a time. */
export const toExportableTask = (row: TaskScheduleRow): ExportableTask | null => {
  const dueDate = dateOnly(row.due_date);
  const time = normalizeClock(row.time);
  const title = (row.title ?? '').trim();
  if (!dueDate || !time || !title) return null;
  return { id: row.id, title, dueDate, time };
};

/** What the event copies from the task, and the timezone its time is written in. */
export const exportFingerprint = (task: ExportableTask, timezone: string): string =>
  JSON.stringify([task.title, task.dueDate, task.time, timezone]);

/**
 * The event id of a task: always the same, so creating it twice (a retry
 * after a crash, two servers at once) hits "already exists" instead of
 * leaving two events. Google ids are base32hex: lowercase a-v and 0-9.
 */
export const exportEventId = (taskId: string): string =>
  `jarvi${crypto.createHash('sha256').update(taskId).digest('hex').slice(0, 40)}`;

export interface EventBodyOptions {
  /** Shown in the event's description. */
  description: string;
  /** Link back to Jarvi, shown as the event's source. */
  sourceUrl?: string | null;
}

export const taskToEventBody = (
  task: ExportableTask,
  timezone: string,
  options: EventBodyOptions,
): CalendarEvent => {
  const end = addMinutesToWallClock(task.dueDate, task.time, EXPORTED_EVENT_MINUTES);
  const body: CalendarEvent = {
    summary: task.title,
    description: options.description,
    start: { dateTime: `${task.dueDate}T${task.time}:00`, timeZone: timezone },
    end: { dateTime: `${end.date}T${end.time}:00`, timeZone: timezone },
    extendedProperties: { private: { [JARVI_TASK_PROPERTY]: task.id } },
  };
  if (options.sourceUrl) body.source = { title: 'Jarvi', url: options.sourceUrl };
  return body;
};
