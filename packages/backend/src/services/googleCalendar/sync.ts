/**
 * Google Calendar sync engine.
 *
 * Two independent flows, each with its own switch on the connection:
 *
 *  - Import (`import_events`): the events of today and the next
 *    IMPORT_DAYS days on the user's primary calendar show up as tasks
 *    (`tasks.source = 'google_calendar'`): their own events and the
 *    invitations they accepted (see `shouldImportEvent`). Google owns those: when an event's
 *    title, day or time changes there, the task follows; when it is cancelled
 *    or declined, an open task goes away. Edits made in Jarvi stay until the
 *    event itself changes, and are never written back to Google.
 *
 *  - Export (`export_tasks`): a Jarvi task with a day and a time becomes a
 *    30-minute event. Jarvi owns those: editing the task updates the event,
 *    and deleting the task (or removing its time) deletes the event.
 *
 * Both are reconciliations of current state, not reactions to single changes,
 * so every way a task can be written (web, WhatsApp, MCP, notes, recurrence)
 * is covered by the periodic sweep, and a run that fails halfway is repaired
 * by the next one. `google_calendar_links` remembers each event <-> task pair
 * and is what keeps the two flows from feeding each other: an imported task
 * is never exported and an exported event is never imported.
 *
 * Triggers: a node-cron sweep (every 10 minutes), a debounced export right
 * after a task is written in the web app, and POST /api/google-calendar/sync.
 */
import { randomUUID } from 'node:crypto';
import cron from 'node-cron';
import { getUserLocale, t } from '../../i18n';
import { getIO, hasIO } from '../../utils/ioManager';
import { getDateTimeForTimezone } from '../agent/core/time';
import { getUserTimezone, localWallClockToUtcIso, rescheduleRemindersForTask } from '../reminderService';
import { getCalendarApi, isAuthRevoked, isRateLimited, type CalendarApi } from './api';
import type { CalendarEvent } from './mapping';
import {
  addDaysToDate,
  dateOnly,
  eventToTaskFields,
  exportEventId,
  exportFingerprint,
  importFingerprint,
  shouldImportEvent,
  taskToEventBody,
  toExportableTask,
  type ExportableTask,
} from './mapping';
import { isGoogleCalendarConfigured } from './oauth';
import {
  claimLink,
  deleteConnection,
  deleteImportLinksBefore,
  deleteImportLinksWithoutTask,
  deleteLink,
  deleteLinks,
  deleteOpenImportedTasks,
  deleteOpenTask,
  getConnection,
  GOOGLE_CALENDAR_TASK_SOURCE,
  insertImportedTask,
  listLinkedTasks,
  listLinks,
  listSyncableUserIds,
  listTimedTasks,
  markNeedsReconnect,
  markSynced,
  tombstoneImportLinksWithoutTask,
  tombstoneLink,
  updateImportedTask,
  updateLink,
  type CalendarLink,
} from './store';

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const DEFAULT_IMPORT_DAYS = 14;

/** How far ahead events are imported (today + N days). GOOGLE_CALENDAR_IMPORT_DAYS, 1 to 60. */
export const importWindowDays = (): number => {
  const parsed = Number.parseInt(process.env.GOOGLE_CALENDAR_IMPORT_DAYS ?? '', 10);
  if (!Number.isFinite(parsed)) return DEFAULT_IMPORT_DAYS;
  return Math.min(60, Math.max(1, parsed));
};

/** Calendar writes per run; what is left waits for the next run. */
const MAX_EXPORT_WRITES_PER_RUN = 100;

/** Import links are forgotten this long after their event's day. */
const LINK_RETENTION_DAYS = 60;

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

export interface CalendarSyncResult {
  /** 'synced', or why nothing ran. */
  status: 'synced' | 'not_connected' | 'needs_reconnect' | 'throttled' | 'failed';
  /** Events that became tasks. */
  imported: number;
  /** Imported tasks that followed a change in Google. */
  updated: number;
  /** Imported tasks removed because their event is gone. */
  removed: number;
  /** Tasks that became events. */
  exported: number;
  /** Events that followed a change to their task. */
  exportUpdated: number;
  /** Events removed because their task is gone or lost its time. */
  exportRemoved: number;
}

const emptyResult = (status: CalendarSyncResult['status']): CalendarSyncResult => ({
  status,
  imported: 0,
  updated: 0,
  removed: 0,
  exported: 0,
  exportUpdated: 0,
  exportRemoved: 0,
});

const changedTasks = (result: CalendarSyncResult): boolean =>
  result.imported + result.updated + result.removed > 0;

/** Tells the user's open web tabs to refetch their tasks. */
export const emitCalendarTasksChanged = (userId: string): void => {
  if (!hasIO()) return;
  getIO().to(`user:${userId}`).emit('task:changed', { source: GOOGLE_CALENDAR_TASK_SOURCE });
};

// ---------------------------------------------------------------------------
// Import: Google events -> tasks
// ---------------------------------------------------------------------------

/**
 * The event as Google has it now; undefined when Google couldn't answer
 * (the link is looked at again on the next run).
 */
async function lookUpEvent(ctx: SyncContext, eventId: string): Promise<CalendarEvent | null | undefined> {
  try {
    return await ctx.api.getEvent(eventId);
  } catch (error) {
    if (isAuthRevoked(error) || isRateLimited(error)) throw error;
    console.error(`[googleCalendar] could not look up an event for user ${ctx.userId}:`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/** Reminders set relative to the task's time move with it (best effort). */
async function followNewSchedule(taskId: string): Promise<void> {
  try {
    await rescheduleRemindersForTask(taskId);
  } catch (error) {
    console.error('[googleCalendar] could not reschedule reminders:', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

interface SyncContext {
  userId: string;
  api: CalendarApi;
  timezone: string;
  /** Today in the user's timezone, YYYY-MM-DD. */
  today: string;
  links: CalendarLink[];
  result: CalendarSyncResult;
}

async function importEvents(ctx: SyncContext, untitledTitle: string): Promise<void> {
  const { userId, api, timezone, today, result } = ctx;
  const lastDay = addDaysToDate(today, importWindowDays());
  const timeMin = localWallClockToUtcIso(today, '00:00', timezone);
  const timeMax = localWallClockToUtcIso(addDaysToDate(lastDay, 1), '00:00', timezone);
  if (!timeMin || !timeMax) throw new Error(`Invalid import window for timezone ${timezone}`);

  const { events, complete } = await api.listEvents({ timeMin, timeMax });

  const linkByEvent = new Map(ctx.links.map((link) => [link.event_id, link]));
  const taskById = new Map((await listLinkedTasks(userId)).map((task) => [task.id, task]));
  /** Events that are still on the calendar as something to import. */
  const present = new Set<string>();

  for (const event of events) {
    if (!event.id) continue;
    const link = linkByEvent.get(event.id);
    // An event Jarvi wrote for one of the user's tasks.
    if (link?.direction === 'export') continue;
    if (!shouldImportEvent(event)) continue;
    const fields = eventToTaskFields(event, timezone, untitledTitle);
    if (!fields) continue;

    present.add(event.id);
    // Started before today and still running: leave what is there as it is.
    if (fields.dueDate < today) continue;

    const fingerprint = importFingerprint(fields);

    if (!link) {
      const taskId = randomUUID();
      const linkId = await claimLink({
        userId,
        taskId,
        eventId: event.id,
        direction: 'import',
        fingerprint,
        eventDate: fields.dueDate,
      });
      if (!linkId) continue;
      try {
        await insertImportedTask(userId, taskId, fields);
      } catch (error) {
        await deleteLink(userId, linkId);
        throw error;
      }
      result.imported++;
      continue;
    }

    // The user deleted this event's task in Jarvi: it stays deleted.
    if (link.removed_at) continue;

    if (!taskById.has(link.task_id)) {
      await tombstoneLink(userId, link.id);
      continue;
    }

    if (link.fingerprint !== fingerprint) {
      await updateImportedTask(userId, link.task_id, fields);
      await followNewSchedule(link.task_id);
      await updateLink(userId, link.id, { fingerprint, eventDate: fields.dueDate });
      result.updated++;
    }
  }

  // A listing cut short says nothing about the events it left out.
  if (!complete) return;

  for (const link of ctx.links) {
    if (link.direction !== 'import' || present.has(link.event_id)) continue;
    // Outside the window we just listed: unknown, not gone.
    if (!link.event_date || link.event_date < today || link.event_date > lastDay) continue;
    // Already settled (task deleted by the user, or kept after its event went).
    if (link.removed_at) continue;

    // Missing from the listing: cancelled, declined, or moved to a day outside
    // the window. Only Google can tell which.
    const current = await lookUpEvent(ctx, link.event_id);
    if (current === undefined) continue;
    const task = taskById.get(link.task_id);
    const moved = current && shouldImportEvent(current) ? eventToTaskFields(current, timezone, untitledTitle) : null;
    if (moved) {
      // Still on the calendar, on another day: the task follows it.
      const fingerprint = importFingerprint(moved);
      if (task && link.fingerprint !== fingerprint) {
        await updateImportedTask(userId, task.id, moved);
        await followNewSchedule(task.id);
        result.updated++;
      }
      await updateLink(userId, link.id, { fingerprint, eventDate: moved.dueDate });
      continue;
    }

    // Cancelled, deleted or declined: an open task goes with it, and so does
    // the link, so a restored event comes back as a task.
    if (task && !task.completed && (await deleteOpenTask(userId, task.id))) {
      result.removed++;
      await deleteLink(userId, link.id);
      continue;
    }
    // A completed task stays as history, and a deleted one stays deleted: the
    // link is kept, so restoring the event brings back neither.
    await tombstoneLink(userId, link.id);
  }

  await deleteImportLinksBefore(userId, addDaysToDate(today, -LINK_RETENTION_DAYS));
}

// ---------------------------------------------------------------------------
// Export: timed tasks -> Google events
// ---------------------------------------------------------------------------

const frontendUrl = (): string | null => {
  const first = (process.env.FRONTEND_URL ?? '').split(',')[0]?.trim().replace(/\/$/, '');
  return first && /^https?:\/\//.test(first) ? first : null;
};

async function exportTasks(ctx: SyncContext, eventDescription: string): Promise<{ failures: number }> {
  const { userId, api, timezone, today, result } = ctx;
  const bodyOptions = { description: eventDescription, sourceUrl: frontendUrl() };

  const importedTaskIds = new Set(
    ctx.links.filter((link) => link.direction === 'import').map((link) => link.task_id),
  );
  const exportLinks = ctx.links.filter((link) => link.direction === 'export');
  const linkByTask = new Map(exportLinks.map((link) => [link.task_id, link]));

  const rows = await listTimedTasks(userId);
  const exportable = new Map<string, { task: ExportableTask; completed: boolean }>();
  for (const row of rows) {
    // A task that mirrors a Google event already is on the calendar.
    if (row.source === GOOGLE_CALENDAR_TASK_SOURCE || importedTaskIds.has(row.id)) continue;
    const task = toExportableTask(row);
    if (task) exportable.set(row.id, { task, completed: Boolean(row.completed) });
  }

  let writes = 0;
  let failures = 0;
  const guard = async (work: () => Promise<void>): Promise<void> => {
    writes++;
    try {
      await work();
    } catch (error) {
      // Revoked access or throttling won't get better within this run.
      if (isAuthRevoked(error) || isRateLimited(error)) throw error;
      failures++;
      console.error(`[googleCalendar] export step failed for user ${userId}:`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  for (const { task, completed } of exportable.values()) {
    if (writes >= MAX_EXPORT_WRITES_PER_RUN) break;
    const link = linkByTask.get(task.id);
    const fingerprint = exportFingerprint(task, timezone);

    if (!link) {
      // Nothing to put on a calendar for what is done or already past.
      if (completed || task.dueDate < today) continue;
      const eventId = exportEventId(task.id);
      const linkId = await claimLink({
        userId,
        taskId: task.id,
        eventId,
        direction: 'export',
        fingerprint,
        eventDate: null,
      });
      if (!linkId) continue;
      await guard(async () => {
        try {
          const body = taskToEventBody(task, timezone, bodyOptions);
          const outcome = await api.insertEvent({ ...body, id: eventId });
          // The id is taken by an earlier event of this task (a retry, or one
          // left from a previous connection): bring it back up to date.
          if (outcome === 'exists') await api.patchEvent(eventId, { ...body, status: 'confirmed' });
        } catch (error) {
          await deleteLink(userId, linkId);
          throw error;
        }
        result.exported++;
      });
      continue;
    }

    // The user deleted this task's event in Google: it stays deleted.
    if (link.removed_at || link.fingerprint === fingerprint) continue;

    await guard(async () => {
      const outcome = await api.patchEvent(link.event_id, taskToEventBody(task, timezone, bodyOptions));
      if (outcome === 'gone') {
        await tombstoneLink(userId, link.id);
        return;
      }
      await updateLink(userId, link.id, { fingerprint, eventDate: null });
      result.exportUpdated++;
    });
  }

  // Events whose task was deleted or no longer has a day and a time.
  for (const link of exportLinks) {
    if (exportable.has(link.task_id)) continue;
    if (writes >= MAX_EXPORT_WRITES_PER_RUN) break;
    await guard(async () => {
      if (!link.removed_at) await api.deleteEvent(link.event_id);
      await deleteLink(userId, link.id);
      result.exportRemoved++;
    });
  }

  return { failures };
}

// ---------------------------------------------------------------------------
// One user
// ---------------------------------------------------------------------------

export interface CalendarSyncOptions {
  /** 'export' skips the import (used right after a task is written). */
  scope?: 'all' | 'export';
  /** Skip when the last sync is more recent than this. */
  minIntervalMs?: number;
  now?: Date;
}

/** One sync at a time per user (per process; the link claims cover several processes). */
const queues = new Map<string, Promise<unknown>>();

const inUserQueue = <T>(userId: string, work: () => Promise<T>): Promise<T> => {
  const previous = queues.get(userId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  queues.set(userId, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (queues.get(userId) === next) queues.delete(userId);
    });
  return next;
};

async function runUserSync(userId: string, options: CalendarSyncOptions): Promise<CalendarSyncResult> {
  const connection = await getConnection(userId);
  if (!connection) return emptyResult('not_connected');
  if (connection.needsReconnect) return emptyResult('needs_reconnect');

  const now = options.now ?? new Date();
  if (options.minIntervalMs && connection.lastSyncedAt) {
    const elapsed = now.getTime() - new Date(connection.lastSyncedAt).getTime();
    if (elapsed >= 0 && elapsed < options.minIntervalMs) return emptyResult('throttled');
  }

  const result = emptyResult('synced');
  const fullRun = options.scope !== 'export';
  let failures = 0;
  try {
    const [timezone, locale, api, links] = await Promise.all([
      getUserTimezone(userId),
      getUserLocale(userId),
      getCalendarApi(userId),
      listLinks(userId),
    ]);
    const ctx: SyncContext = {
      userId,
      api,
      timezone,
      today: getDateTimeForTimezone(timezone, now).isoDate,
      links,
      result,
    };

    if (connection.importEvents && options.scope !== 'export') {
      await importEvents(ctx, t(locale, 'notifications.googleCalendar.untitledEvent'));
      // The export below must see the links the import just wrote.
      ctx.links = await listLinks(userId);
    }
    if (connection.exportTasks) {
      ({ failures } = await exportTasks(ctx, t(locale, 'notifications.googleCalendar.eventDescription')));
    }

    await markSynced(userId, failures > 0 ? 'partial' : null, fullRun, now);
  } catch (error) {
    result.status = 'failed';
    // Recording the outcome is best effort: the run already failed.
    if (isAuthRevoked(error)) {
      result.status = 'needs_reconnect';
      await markNeedsReconnect(userId).catch(() => undefined);
    } else {
      await markSynced(userId, isRateLimited(error) ? 'rate_limited' : 'sync_failed', fullRun, now).catch(
        () => undefined,
      );
    }
    console.error(`[googleCalendar] sync failed for user ${userId}:`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (changedTasks(result)) emitCalendarTasksChanged(userId);
  return result;
}

/** Syncs one user's calendar. Never throws: the outcome is in `status`. */
export const syncUserCalendar = (
  userId: string,
  options: CalendarSyncOptions = {},
): Promise<CalendarSyncResult> =>
  inUserQueue(userId, () =>
    runUserSync(userId, options).catch((error) => {
      // e.g. the database failing before the run starts: one user's failure
      // must not stop the sweep or reach a timer as a rejection.
      console.error(`[googleCalendar] sync could not run for user ${userId}:`, {
        error: error instanceof Error ? error.message : String(error),
      });
      return emptyResult('failed');
    }),
  );

// ---------------------------------------------------------------------------
// Turning things off
// ---------------------------------------------------------------------------

/**
 * The import was turned off: the open tasks that only mirror an event leave
 * the list. Completed ones stay. Returns how many were removed.
 */
export const removeImportedTasks = (userId: string): Promise<number> =>
  inUserQueue(userId, async () => {
    const removed = await removeOpenImportedTasksKeepingHistory(userId);
    if (removed > 0) emitCalendarTasksChanged(userId);
    return removed;
  });

/**
 * Removes the open mirrors and their links. Completed tasks and tasks the user
 * deleted keep their links, so turning the import on again (or connecting the
 * calendar again) brings back neither a duplicate nor a deleted task.
 */
async function removeOpenImportedTasksKeepingHistory(userId: string): Promise<number> {
  await tombstoneImportLinksWithoutTask(userId);
  const removed = await deleteOpenImportedTasks(userId);
  await deleteImportLinksWithoutTask(userId);
  return removed;
}

/**
 * The calendar was disconnected, or replaced by another Google account:
 * imported open tasks leave the list and the export links are forgotten.
 * Events Jarvi wrote stay on the user's calendar; if they connect again, the
 * same events are picked up (see `exportEventId`).
 *
 * `keepImportHistory` (a plain disconnect) keeps the import links of completed
 * and deleted tasks, so connecting the same account again doesn't bring those
 * events back. Another account's event ids never match them, so they are harmless.
 */
export const forgetCalendarData = (
  userId: string,
  options: { keepImportHistory?: boolean } = {},
): Promise<number> =>
  inUserQueue(userId, async () => {
    let removed: number;
    if (options.keepImportHistory) {
      removed = await removeOpenImportedTasksKeepingHistory(userId);
      await deleteLinks(userId, 'export');
    } else {
      removed = await deleteOpenImportedTasks(userId);
      await deleteLinks(userId);
    }
    if (removed > 0) emitCalendarTasksChanged(userId);
    return removed;
  });

/**
 * The account is being deleted: once any running sync is done, the connection
 * and the links go, so nothing queued behind this finds a calendar to sync.
 * The tasks themselves go with the account.
 */
export const purgeCalendarConnection = (userId: string): Promise<void> =>
  inUserQueue(userId, async () => {
    await deleteConnection(userId);
    await deleteLinks(userId);
  });

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

const pendingExports = new Map<string, NodeJS.Timeout>();

/**
 * A task was just written: put it on the calendar soon. Debounced per user
 * (a drag that saves ten tasks is one run) and best-effort: the sweep covers
 * whatever this misses. No-op for users without a connection.
 */
export function requestCalendarExport(userId: string, delayMs = 2000): void {
  if (!isGoogleCalendarConfigured()) return;
  const existing = pendingExports.get(userId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    pendingExports.delete(userId);
    void syncUserCalendar(userId, { scope: 'export' });
  }, delayMs);
  timer.unref?.();
  pendingExports.set(userId, timer);
}

let sweepRunning = false;

/** Syncs every connected user, one after the other. */
export async function runCalendarSyncSweep(): Promise<{ users: number }> {
  if (sweepRunning) return { users: 0 };
  sweepRunning = true;
  try {
    const userIds = await listSyncableUserIds();
    for (const userId of userIds) {
      await syncUserCalendar(userId);
    }
    return { users: userIds.length };
  } catch (error) {
    console.error('[googleCalendar] sweep failed:', error);
    return { users: 0 };
  } finally {
    sweepRunning = false;
  }
}

const DEFAULT_SYNC_CRON = '*/10 * * * *';
let scheduledSweep: cron.ScheduledTask | null = null;

/**
 * Starts the periodic sweep (node-cron, like the other schedulers: no Redis).
 * Does nothing until the OAuth env vars are set. GOOGLE_CALENDAR_SYNC_CRON
 * overrides the default of every 10 minutes.
 */
export function startGoogleCalendarSyncScheduler(): cron.ScheduledTask | null {
  if (scheduledSweep) return scheduledSweep;
  if (!isGoogleCalendarConfigured()) {
    console.log('📅 Google Calendar sync is off (OAuth env vars not set)');
    return null;
  }
  const configured = process.env.GOOGLE_CALENDAR_SYNC_CRON?.trim();
  const expression = configured && cron.validate(configured) ? configured : DEFAULT_SYNC_CRON;
  scheduledSweep = cron.schedule(expression, () => {
    void runCalendarSyncSweep();
  });
  console.log(`📅 Google Calendar sync scheduler initialized (${expression})`);
  return scheduledSweep;
}
