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
 * Triggers: Calendar push, a safety sweep (every 10 minutes), a debounced export right
 * after a task is written in the web app, and POST /api/google-calendar/sync.
 */
import { randomUUID } from 'node:crypto';
import cron from 'node-cron';
import { getUserLocale, t } from '../../i18n';
import { listenForCalendarTasks, retryCalendarTaskNotifications } from './taskNotifications';
import { getDateTimeForTimezone } from '../agent/core/time';
import { getUserTimezone, localWallClockToUtcIso, rescheduleRemindersForTask } from '../reminderService';
import {
  CalendarPageRejected, CalendarQuotaPause, getCalendarApi, googleErrorStatus, isAuthRevoked, isRateLimited,
  type CalendarApi, type EventQuery,
} from './api';
import {
  CalendarImportSuperseded, checkImport, claimImport, commitImport, continueImport, createImportDrainer, finishCalendarExport,
  renewImportLease, rescheduleImport, scheduleWatches, type ImportLease, type ImportProgress,
} from './importQueue';
import { ensureWatch, notificationAddress, channelRetirement } from './push';
import type { CalendarEvent } from './mapping';
import {
  addDaysToDate,
  JARVI_TASK_PROPERTY,
  eventToTaskFields,
  exportEventId,
  exportFingerprint,
  GOOGLE_CALENDAR_TASK_SOURCE,
  importFingerprint,
  shouldImportEvent,
  taskToEventBody,
  toExportableTask,
  type ExportableTask,
} from './mapping';
import { isGoogleCalendarConfigured } from './oauth';
import {
  calendarDb,
  claimLink,
  calendarTransaction,
  clearExpiredQuota,
  clearImportState,
  deleteConnection,
  deleteImportLinksBefore,
  deleteLink,
  deleteLinks,
  deleteOpenImportedTasks,
  deleteOpenTask,
  getConnection,
  insertImportedTask,
  listLinkedTasks,
  listLinks,
  listSyncableConnections,
  listConnections,
  CalendarConnectionChanged,
  listTimedTasks,
  markNeedsReconnect,
  markSynced,
  pruneDeletedExports,
  recordQuotaLimit,
  removeOpenImportedTasksKeepingHistory,
  retryDeadline,
  saveSettings,
  tombstoneLink,
  updateImportedTask,
  updateLink,
  withCalendarWriteLock,
  type CalendarLink,
  type CalendarConnection,
  type SyncTaskRow,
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
  status: 'synced' | 'continuing' | 'not_connected' | 'needs_reconnect' | 'throttled' | 'failed';
  throttleReason?: 'quota' | 'retry' | 'recent' | 'busy';
  retryAfterSeconds?: number;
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
  /** Individual writes that failed while the rest of the run succeeded. */
  exportFailures?: number;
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

interface SyncContext {
  userId: string;
  connection: CalendarConnection;
  api: CalendarApi;
  timezone: string;
  /** Today in the user's timezone, YYYY-MM-DD. */
  today: string;
  links: CalendarLink[];
  result: CalendarSyncResult;
}

async function importEvents(ctx: SyncContext, untitledTitle: string, lease: ImportLease, progress: ImportProgress): Promise<void> {
  const { userId, api, timezone, today, result } = ctx;
  const lastDay = addDaysToDate(today, importWindowDays());
  const timeMin = localWallClockToUtcIso(today, '00:00', timezone);
  const timeMax = localWallClockToUtcIso(addDaysToDate(lastDay, 1), '00:00', timezone);
  if (!timeMin || !timeMax) throw new Error(`Invalid import window for timezone ${timezone}`);

  // Reseed on a new local day, timezone or horizon. Events entering the
  // window then appear even if they haven't changed since the last delta.
  const windowKey = JSON.stringify([timezone, timeMin, timeMax]);
  const { checkpoint } = lease;
  const savedPage = checkpoint && 'pageToken' in checkpoint ? checkpoint : undefined;
  const recheck = new Set(checkpoint?.recheck);
  // A rolled-back delta can replay the last committed cursor in the same
  // window. Never resume a partial delta after a snapshot lookup failed.
  let page = savedPage?.windowKey === windowKey && !(recheck.size && savedPage.syncToken) ? savedPage : undefined;
  const previousCursor = !savedPage && lease.window_key === windowKey ? lease.sync_token : null;
  let cursor = page ? page.syncToken : previousCursor;
  const query = cursor ? { syncToken: cursor } : { timeMin, timeMax };
  const beforeRequest = () => checkImport(lease, 'request');
  const readListing = async (request: EventQuery) => {
    try {
      return await api.listEvents(request, beforeRequest);
    } catch (error) {
      if (error instanceof CalendarPageRejected) {
        // The replacement snapshot can also fail. Persist the evidence
        // before trying it, without trusting any data from the rejected list.
        const seen = new Set(error.eventIds);
        for (const link of ctx.links) {
          if (link.direction === 'import' && !link.removed_at && seen.has(link.event_id)) recheck.add(link.event_id);
        }
        progress.recheck = [...recheck];
      }
      throw error;
    }
  };
  let listing;
  try {
    listing = await readListing(page ? { ...query, pageToken: page.pageToken } : query);
  } catch (error) {
    const status = googleErrorStatus(error);
    const expired = (cursor || page) && status === 410;
    const rejectedPage = page && status === 400 && !isAuthRevoked(error) && !isRateLimited(error);
    if (!expired && !rejectedPage && !(error instanceof CalendarPageRejected)) throw error;
    // Restart a rejected continuation or expired cursor from a fresh snapshot.
    page = undefined;
    cursor = null;
    listing = await readListing({ timeMin, timeMax });
  }
  const { events, complete, nextPageToken, nextSyncToken, pageFailure } = listing;
  // Share a new quota limit immediately, before applying the successful pages.
  // A cooldown observed from another worker already has its own deadline.
  const resumeAt = pageFailure === 'quota' ? await recordQuotaLimit(ctx.connection)
    : pageFailure === 'retry' ? retryDeadline(lease.attempts) : listing.pausedUntil;
  const delta = Boolean(cursor);
  const revision = page?.revision ?? lease.revision;
  const exportPending = progress.fullRun && ctx.connection.exportTasks;
  const changed = new Map(events.map((event) => [event.id, event]));
  // A restart discards the page token, but an explicit cancellation from
  // the old listing still needs to be checked, even after local midnight.
  if (savedPage && !page) {
    for (const id of savedPage.cancelled) recheck.add(id);
  }
  // A deferred cancellation may have been restored between batches.
  // A fresh row wins, otherwise verify it before removing the task.
  const deferred = (page?.cancelled ?? []).filter(id => !changed.has(id));
  if (complete) {
    for (const id of deferred) recheck.add(id);
  }
  // Only the links from the start of a snapshot can be missing. Subtract
  // each batch, so later turns never look up events already seen.
  const candidates = delta ? [] : page?.missing ?? ctx.links
    .filter((link) => link.direction === 'import' && !link.removed_at &&
      link.event_date && link.event_date >= today && link.event_date <= lastDay)
    .map((link) => link.event_id);
  const absent = new Map<string, CalendarEvent | null>();
  let canAdvance = complete;

  // On rollback a new window can exclude both ends of a move. Keep the
  // linked IDs touched by the delta as well as snapshot cancellations.
  const pending = new Set(recheck);
  for (const link of ctx.links) {
    if (link.direction !== 'import' || link.removed_at) continue;
    const event = changed.get(link.event_id);
    if (event && (delta || !shouldImportEvent(event))) pending.add(link.event_id);
  }
  if (!delta && complete) {
    for (const id of candidates) {
      if (!changed.has(id)) pending.add(id);
    }
  }
  progress.recheck = [...pending];

  // Resolve missing events before opening a transaction. Slow network calls
  // must not hold a row lock or prevent an opt-out from completing.
  if (complete) {
    for (const eventId of pending) {
      if (changed.has(eventId)) continue;
      await beforeRequest();
      const current = await lookUpEvent(ctx, eventId);
      if (current === undefined) {
        // Retain the last checkpoint instead of repeating a large snapshot.
        if (savedPage || recheck.has(eventId)) throw new Error('Calendar lookup failed during reconciliation');
        canAdvance = false;
      } else absent.set(eventId, current);
    }
  }

  // Lock the grant, then renew and lock the lease before the first write.
  // A disconnect either fences this whole batch out or cleans up after it.
  const effects = { imported: 0, updated: 0, removed: 0 };
  await calendarTransaction(userId, async () => {
    await checkImport(lease, 'commit');
    if (delta && complete && !changed.size && !absent.size) {
      await commitImport(lease, windowKey, nextSyncToken ?? null, revision, exportPending);
      return;
    }
    const linkByEvent = new Map(ctx.links.map((link) => [link.event_id, link]));
    const taskById = new Map((await listLinkedTasks(userId, ctx.connection.id)).map((task) => [task.id, task]));
    /** Events that are still on the calendar as something to import. */
    const present = new Set<string>();

    for (const event of changed.values()) {
      if (!event.id) continue;
      const link = linkByEvent.get(event.id);
      // An event Jarvi wrote for one of the user's tasks.
      if (link?.direction === 'export') continue;
      if (!shouldImportEvent(event)) continue;
      const fields = eventToTaskFields(event, timezone, untitledTitle);
      if (!fields) continue;

      present.add(event.id);
      // Skip past events. In a delta an existing task can explicitly move
      // into the past, which the full sweep handles through lookUpEvent.
      if (fields.dueDate < today && (!delta || !link)) continue;

      const fingerprint = importFingerprint(fields);

      // A delta cannot carry timeMin/timeMax. Existing links follow moves,
      // but don't import a newly created event beyond the horizon.
      if (!link && fields.dueDate > lastDay) continue;

      if (!link) {
        const taskId = randomUUID();
        const linkId = await claimLink({
          connectionId: ctx.connection.id, userId,
          taskId,
          eventId: event.id,
          direction: 'import',
          fingerprint,
          eventDate: fields.dueDate,
        });
        if (!linkId) continue;
        await insertImportedTask(userId, taskId, fields);
        effects.imported++;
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
        await rescheduleRemindersForTask(link.task_id, { db: calendarDb, timezone });
        await updateLink(userId, link.id, { fingerprint, eventDate: fields.dueDate });
        effects.updated++;
      }
    }

    // Never infer a deletion from an incomplete listing. Defer explicit
    // cancellations too, until all pages have had a chance to restore them.
    if (complete) {
      for (const link of ctx.links) {
        if (link.direction !== 'import' || present.has(link.event_id)) continue;
        // An unchanged event is absent from a delta by design.
        if (delta && !changed.has(link.event_id) && !recheck.has(link.event_id)) continue;
        if (!delta && !recheck.has(link.event_id) &&
            (!link.event_date || link.event_date < today || link.event_date > lastDay)) continue;
        // Already settled (task deleted by the user, or kept after its event went).
        if (link.removed_at) continue;

        // Missing from the listing: cancelled, declined, or moved to a day outside
        // the window. Only Google can tell which.
        const current = changed.get(link.event_id) ?? absent.get(link.event_id);
        if (current === undefined) continue;
        const task = taskById.get(link.task_id);
        const moved = current && shouldImportEvent(current) ? eventToTaskFields(current, timezone, untitledTitle) : null;
        if (moved) {
          // Still on the calendar, on another day: the task follows it.
          const fingerprint = importFingerprint(moved);
          if (task && link.fingerprint !== fingerprint) {
            await updateImportedTask(userId, task.id, moved);
            await rescheduleRemindersForTask(task.id, { db: calendarDb, timezone });
            effects.updated++;
          }
          await updateLink(userId, link.id, { fingerprint, eventDate: moved.dueDate });
          continue;
        }

        // Cancelled, deleted or declined: an open task goes with it, and so does
        // the link, so a restored event comes back as a task.
        if (task && !task.completed && (await deleteOpenTask(userId, task.id))) {
          effects.removed++;
          // This deletion belongs to the current listing, not legacy cleanup.
          await tombstoneLink(userId, link.id);
          await deleteLink(userId, link.id);
          continue;
        }
        // A completed task stays as history, and a deleted one stays deleted: the
        // link is kept, so restoring the event brings back neither.
        await tombstoneLink(userId, link.id);
      }

      await deleteImportLinksBefore(userId, ctx.connection.id, addDaysToDate(today, -LINK_RETENTION_DAYS));
      await commitImport(lease, windowKey, canAdvance ? nextSyncToken ?? null : null, revision, exportPending);
    } else {
      if (!nextPageToken || nextPageToken === page?.pageToken) throw new Error('Calendar listing did not advance');
      const cancelled = ctx.links
        .filter((link) => link.direction === 'import' && !link.removed_at &&
          changed.has(link.event_id) && !present.has(link.event_id))
        .map((link) => link.event_id);
      await continueImport(lease, {
        windowKey, syncToken: cursor, pageToken: nextPageToken, revision, fullRun: progress.fullRun,
        cancelled: [...deferred, ...cancelled],
        missing: candidates.filter((id) => !changed.has(id)),
        recheck: [...recheck].filter((id) => !present.has(id)),
      }, resumeAt, pageFailure ? lease.attempts + 1 : 0);
      if (pageFailure) await markSynced(ctx.connection, pageFailure === 'quota' ? 'rate_limited' : 'sync_failed', false);
    }
  });

  Object.assign(result, effects);
  if (resumeAt) {
    result.status = pageFailure ? 'failed' : 'throttled';
    result.throttleReason = pageFailure ?? 'quota';
    result.retryAfterSeconds = retrySeconds(resumeAt - Date.now());
  } else if (!complete) result.status = 'continuing';
}

// ---------------------------------------------------------------------------
// Export: timed tasks -> Google events
// ---------------------------------------------------------------------------

const frontendUrl = (): string | null => {
  const first = (process.env.FRONTEND_URL ?? '').split(',')[0]?.trim().replace(/\/$/, '');
  return first && /^https?:\/\//.test(first) ? first : null;
};

class ExportInterrupted extends Error {}

// A timeout or a closed connection can hide an applied write. Keep the
// reservation on its original calendar until we reconcile the outcome.
function isRejectedWrite(status: number | null): boolean {
  return status !== null && status >= 400 && status < 500 && status !== 408 && status !== 499;
}

// A lost confirmation response can hide a successful restoration followed
// by a manual deletion. Only the exact cancellation we saw is safe to retry.
function canRestoreCancellation(link: CalendarLink, event: CalendarEvent | null): boolean {
  if (link.export_state === 'restoring') {
    return Boolean(link.restore_etag && link.restore_etag === event?.etag);
  }
  // 'deleting' records intent only. An unapplied DELETE followed by a
  // manual cancellation is indistinguishable from a lost success response.
  return link.export_state === 'removed' || link.export_state === 'conflict';
}

// A cooldown or disabled switch blocks new requests, including the PATCH
// after a 409. A completed Google write still belongs to the same grant.
async function checkExport(connection: CalendarConnection, step: 'request' | 'commit' = 'request'): Promise<void> {
  const current = await getConnection(connection.userId, connection.id);
  if (current?.connectedAt !== connection.connectedAt) throw new ExportInterrupted();
  if (step === 'request' && (!current.exportTasks || current.needsReconnect || current.quotaRetryAt > Date.now())) {
    throw new ExportInterrupted();
  }
}

// The grant lock makes the check and link mutation indivisible with respect
// to a disconnect or account switch, without holding it during Google I/O.
function writeExportLink<T>(
  connection: CalendarConnection, step: 'request' | 'commit', work: () => Promise<T>,
): Promise<T> {
  return calendarTransaction(connection.userId, async () => {
    await checkExport(connection, step);
    return work();
  });
}

async function exportTasks(
  ctx: SyncContext, eventDescription: string, lease: ImportLease | null,
): Promise<{ failures: number }> {
  const { userId, connection, api, timezone, today, result } = ctx;
  const bodyOptions = { description: eventDescription, sourceUrl: frontendUrl() };

  const importedTaskIds = new Set(
    ctx.links.filter((link) => link.direction === 'import').map((link) => link.task_id),
  );
  const exportLinks = ctx.links.filter((link) => link.direction === 'export');
  const linkByTask = new Map(exportLinks.map((link) => [link.task_id, link]));

  const rows = await listTimedTasks(userId, connection.id);
  const exportable = new Map<string, { task: ExportableTask; completed: boolean }>();
  for (const row of rows) {
    // A task that mirrors a Google event already is on the calendar.
    if (row.source === GOOGLE_CALENDAR_TASK_SOURCE || importedTaskIds.has(row.id)) continue;
    const task = toExportableTask(row);
    if (task) exportable.set(row.id, { task, completed: Boolean(row.completed) });
  }

  // Renew under the outbound write lock, after any wait for a previous
  // writer. An export-only pass has no import lease.
  const checkRequest = async () => {
    await checkExport(connection);
    if (lease && !await renewImportLease(lease, 'request')) throw new ExportInterrupted();
  };

  // Reject stale decisions when another worker already replaced the link.
  const currentLink = (link: CalendarLink) => calendarDb.one(
    `SELECT 1 FROM google_calendar_links WHERE id = $1 AND user_id = $2 AND connection_id = $3
       AND direction = 'export' AND COALESCE(fingerprint, '') = $4 AND COALESCE(removed_at, '') = $5
       AND COALESCE(export_state, '') = $6 AND COALESCE(restore_etag, '') = $7`,
    [link.id, userId, connection.id, link.fingerprint ?? '', link.removed_at ?? '', link.export_state ?? '',
      link.restore_etag ?? ''],
  );
  // Preserve the original destination and the reason the event disappeared.
  // A disabled task spends no further Google requests or write budget.
  const rememberRemoval = (linkId: string) => writeExportLink(connection, 'commit', () =>
    updateLink(userId, linkId, { fingerprint: null, eventDate: null, exportState: 'removed' }));
  // An owned, active event confirms an uncertain INSERT or rules out a
  // pending deletion. Record it before rechecking the task or quota so a
  // later manual cancellation stays final. The empty tuple forces an update.
  const rememberActive = (linkId: string) => writeExportLink(connection, 'commit', () =>
    updateLink(userId, linkId, { fingerprint: '[]', eventDate: null }));
  const lookupExport = async (link: CalendarLink) => {
    const event = await api.getEvent(link.event_id);
    // Google may forget the ID before the next pass. A manual cancellation
    // is final even if the task or quota changed during the lookup.
    if ((!event && link.export_state === 'deleting') ||
        (event?.status === 'cancelled' && !canRestoreCancellation(link, event))) {
      await writeExportLink(connection, 'commit', async () => {
        if (await currentLink(link)) await tombstoneLink(userId, link.id);
      });
      return null;
    }
    if (!event || event.status === 'cancelled' || link.fingerprint !== null ||
        event.extendedProperties?.private?.[JARVI_TASK_PROPERTY] !== link.task_id) {
      return { event, link };
    }
    if (!await currentLink(link)) throw new ExportInterrupted();
    await rememberActive(link.id);
    return { event, link: { ...link, fingerprint: '[]', event_date: null, export_state: null, restore_etag: null } };
  };
  // Completion, opt-out and deletion must all interpret the same Google
  // cancellation identically, including while a confirmation is pending.
  const reconcileCancellation = (link: CalendarLink, event: CalendarEvent | null) => {
    // A missing reinsertion leaves the original reservation intact. An
    // explicit cancellation may follow a successful INSERT and is final.
    if ((!event && link.export_state === 'reinserting') || canRestoreCancellation(link, event)) {
      return rememberRemoval(link.id);
    }
    const unconfirmedInsert = link.fingerprint === null && link.export_state === null;
    return writeExportLink(connection, 'commit', () =>
      !event && unconfirmedInsert ? deleteLink(userId, link.id) : tombstoneLink(userId, link.id));
  };

  // A deletion and its undo receipt commit together. Read the task, grant
  // and deadline in one snapshot, including after a wait for another worker.
  const exportState = async (taskId: string) => {
    const row = await calendarDb.one<(SyncTaskRow | { id: null }) & { undo_until: number | string | null }>(
      `SELECT t.id, t.title, t.due_date, t.time, t.completed, t.source,
              COALESCE(r.restore_until, r.expires_at) AS undo_until
       FROM google_calendar_connections c
       LEFT JOIN tasks t ON t.user_id = c.user_id AND t.id = $1 AND t.calendar_export = TRUE
         AND t.due_date IS NOT NULL AND t.time IS NOT NULL AND t.time <> ''
         AND COALESCE(t.source, '') <> 'google_calendar'
       LEFT JOIN task_undo_receipts r ON r.user_id = c.user_id AND r.task_id = $2
       WHERE c.user_id = $3 AND c.connection_id = $4 AND c.connected_at = $5
         AND COALESCE(c.export_tasks, TRUE) = TRUE AND COALESCE(c.needs_reconnect, FALSE) = FALSE
         AND NOT EXISTS (SELECT 1 FROM google_calendar_quota q WHERE q.user_id = c.user_id
           AND q.connection_id = c.connection_id AND q.connected_at = c.connected_at AND q.retry_at > $6)`,
      [taskId, taskId, userId, connection.id, connection.connectedAt, Date.now()],
    );
    if (!row) throw new ExportInterrupted();
    // Cleanup must use the same date, time and title checks as the listing.
    return {
      task: row.id === null ? null : toExportableTask(row),
      completed: row.id !== null && Boolean(row.completed),
      hasReceipt: row.undo_until !== null,
      canUndo: row.undo_until !== null && Number(row.undo_until) > Date.now(),
    };
  };

  const stillEligible = async (taskId: string, beforeInsert?: string) => {
    const { task, completed } = await exportState(taskId);
    if (!task) return false;
    if (!beforeInsert) return true;
    return !completed && task.dueDate >= today && exportFingerprint(task, timezone) === beforeInsert;
  };

  let writes = 0;
  let failures = 0;
  const guard = async (work: () => Promise<void>): Promise<void> => {
    writes++;
    try {
      await serializeCalendarChange(userId, async () => {
        await checkRequest();
        await work();
      });
    } catch (error) {
      // Revoked access or throttling won't get better within this run.
      if (error instanceof ExportInterrupted || isAuthRevoked(error) || isRateLimited(error)) throw error;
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

    const canCreate = !completed && task.dueDate >= today;
    // A confirmed local removal reserves its original destination without
    // repeated lookups until the task becomes eligible again.
    if (!canCreate && link?.export_state === 'removed') continue;
    if (!link || (canCreate && !link.removed_at && link.fingerprint === null)) {
      if (!link && !canCreate) continue;
      const eventId = link?.event_id ?? exportEventId(task.id);
      await guard(async () => {
        if ((link && !await currentLink(link)) || !await stillEligible(task.id)) return;
        // NULL means the outcome of an insert or delete is uncertain. Reuse
        // the deterministic ID and original account until Google confirms it.
        const linkId = link ? link.id : await writeExportLink(connection, 'request', () => claimLink({
          connectionId: connection.id, userId, taskId: task.id, eventId, direction: 'export',
          fingerprint: null, eventDate: null,
        }));
        if (!linkId) return;
        // Reconcile a known Jarvi deletion directly, before any new INSERT
        // can fail and obscure its origin. Only reuse the id for creation
        // when Google has actually forgotten it.
        const reactivating = link?.export_state === 'removed' || link?.export_state === 'deleting' ||
          link?.export_state === 'reinserting';
        const observed = reactivating ? await lookupExport(link) : undefined;
        if (observed === null) return;
        const previous = observed?.event;
        const reinserting = reactivating && !previous;
        if (reinserting && link.export_state !== 'reinserting') {
          // Persist the original ownership across a crash or lost response.
          await writeExportLink(connection, 'request', () =>
            updateLink(userId, linkId, { fingerprint: null, eventDate: null, exportState: 'reinserting' }));
        }
        const body = taskToEventBody(task, timezone, bodyOptions);
        let mayHaveInserted = false;
        let outcome;
        try {
          await checkRequest();
          // Reserving the link can wait on another account's import. Recheck
          // after that wait, immediately before disclosing anything to Google.
          if (!await stillEligible(task.id, fingerprint)) return;
          // A conflict or attempted confirmation already has a remote id.
          if (previous || link?.export_state === 'conflict' || link?.export_state === 'verifying' ||
              link?.export_state === 'restoring') {
            outcome = 'exists';
          } else {
            mayHaveInserted = true;
            outcome = await api.insertEvent({ ...body, id: eventId });
          }
        } catch (error) {
          if (isRejectedWrite(googleErrorStatus(error))) mayHaveInserted = false;
          throw error;
        } finally {
          // Only an unsent or rejected first INSERT can release the account.
          if (!mayHaveInserted) {
            if (!link) await deleteLink(userId, linkId);
            else if (reinserting) await rememberRemoval(linkId);
          }
        }
        if (outcome === 'exists') {
          if (!link || link.export_state === null) {
            // A first-attempt conflict predates this reservation. A conflict
            // on retry may be our lost INSERT. Keep probing that ID without
            // permission to revive it, even if the next GET is interrupted.
            await writeExportLink(connection, 'commit', () => updateLink(userId, linkId, {
              fingerprint: null, eventDate: null, exportState: link ? 'verifying' : 'conflict',
            }));
          }
          await checkRequest();
          const event = previous ?? await api.getEvent(eventId);
          if (!event && (reinserting || link?.export_state === 'conflict')) {
            // Google forgot the conflicting ID. Retry only on this account.
            return rememberRemoval(linkId);
          }
          if (link && (!event || event.status === 'cancelled') &&
              (reinserting || !canRestoreCancellation(link, event))) {
            // An uncertain INSERT or a different cancellation after a
            // confirmation must never authorize a new restoration.
            await writeExportLink(connection, 'commit', () => tombstoneLink(userId, linkId));
            return;
          }
          // A cancelled event may have lost its private fields. Only active
          // events carrying our exact task ID may be edited on a collision.
          if (!event || (event.status !== 'cancelled' && event.extendedProperties?.private?.[JARVI_TASK_PROPERTY] !== task.id)) {
            throw new Error('Calendar event ownership not confirmed');
          }
          const restoring = event.status === 'cancelled';
          if (restoring) {
            // Commit the observed version before sending anything. The
            // next run can distinguish an unapplied PATCH from a new delete.
            await writeExportLink(connection, 'request', () => updateLink(userId, linkId, {
              fingerprint: null, eventDate: null, exportState: 'restoring', restoreEtag: event.etag,
            }));
          } else if (!previous) {
            // A collision looked up here did not go through lookupExport.
            // This also confirms a first INSERT whose response was lost.
            await rememberActive(linkId);
          }
          let mayHaveRestored = false;
          let patched;
          try {
            await checkRequest();
            if (!await stillEligible(task.id, restoring ? fingerprint : undefined)) return;
            mayHaveRestored = restoring;
            patched = restoring
              ? await api.patchEvent(eventId, { ...body, status: 'confirmed' }, event.etag ?? undefined)
              : await api.patchEvent(eventId, body);
            // A 404/410 means Google forgot Jarvi's cancellation before
            // the PATCH. Keep the reservation for a same-account INSERT.
            if (patched === 'gone') mayHaveRestored = false;
          } catch (error) {
            // A refused request did not restore anything. A precondition
            // failure, however, needs a fresh read of the changed event.
            const status = googleErrorStatus(error);
            if (isAuthRevoked(error) || (isRejectedWrite(status) && status !== 412)) {
              mayHaveRestored = false;
            }
            throw error;
          } finally {
            if (restoring && !mayHaveRestored) await rememberRemoval(linkId);
          }
          if (patched === 'gone') {
            if (restoring) throw new Error('Calendar event disappeared before confirmation');
            await writeExportLink(connection, 'commit', () => tombstoneLink(userId, linkId));
            return;
          }
        }
        await writeExportLink(connection, 'commit', () => updateLink(userId, linkId, { fingerprint, eventDate: null }));
        result.exported++;
      });
      continue;
    }

    // The user deleted this task's event in Google: it stays deleted.
    if (link.removed_at || link.fingerprint === fingerprint) continue;

    await guard(async () => {
      if (!await currentLink(link) || !await stillEligible(task.id)) return;
      // A task can be completed or expire between an ambiguous response
      // and the retry. Reconcile an existing event without creating one.
      if (link.fingerprint === null) {
        const observed = await lookupExport(link);
        if (!observed) return;
        const { event } = observed;
        if (!event || event.status === 'cancelled') {
          return reconcileCancellation(link, event);
        }
        if (event.extendedProperties?.private?.[JARVI_TASK_PROPERTY] !== task.id) {
          throw new Error('Calendar event ownership not confirmed');
        }
        await checkRequest();
        if (!await stillEligible(task.id)) return;
      }
      const outcome = await api.patchEvent(link.event_id, taskToEventBody(task, timezone, bodyOptions));
      await writeExportLink(connection, 'commit', async () => {
        if (outcome === 'gone') return tombstoneLink(userId, link.id);
        await updateLink(userId, link.id, { fingerprint, eventDate: null });
      });
      if (outcome !== 'gone') result.exportUpdated++;
    });
  }

  // Both kinds of cancellation survive while the task exists or can be undone.
  const inactive = (link: CalendarLink) => link.removed_at !== null || link.export_state === 'removed';
  if (exportLinks.some(link => inactive(link) && !exportable.has(link.task_id))) {
    await writeExportLink(connection, 'commit', () => pruneDeletedExports(userId, connection.id));
  }

  // Events whose task was deleted or no longer has a day and a time.
  for (const link of exportLinks) {
    if (inactive(link) || exportable.has(link.task_id)) continue;
    if (writes >= MAX_EXPORT_WRITES_PER_RUN) break;
    await guard(async () => {
      if (!await currentLink(link)) return;
      const state = await exportState(link.task_id);
      if (state.task) return;
      let owned = true;
      // An undo accepted before expiry may still be waiting for this lock.
      // Check for a manual cancellation before recording local intent.
      if (link.fingerprint === null || state.hasReceipt) {
        const observed = await lookupExport(link);
        if (!observed) return;
        const { event } = observed;
        await checkRequest();
        if (!await currentLink(observed.link) || await stillEligible(link.task_id)) return;
        if (!event || event.status === 'cancelled') {
          return reconcileCancellation(link, event);
        }
        // A read may discover a manual cancellation during the undo window.
        // Leave a live event and its link intact until the deadline.
        if (state.canUndo) return;
        if (link.fingerprint === null) {
          owned = event.extendedProperties?.private?.[JARVI_TASK_PROPERTY] === link.task_id;
        }
      }
      if (owned) {
        // Record intent before the DELETE, including an unconfirmed insert
        // whose ownership we just verified.
        await writeExportLink(connection, 'request', () =>
          updateLink(userId, link.id, { fingerprint: null, eventDate: null, exportState: 'deleting' }));
        const pending = { ...link, fingerprint: null, export_state: 'deleting' as const, restore_etag: null };
        let mayHaveDeleted = false;
        let outcome;
        try {
          await checkRequest();
          if (!await currentLink(pending)) return;
          // Undo or a second deletion may have committed during the lookup.
          const latest = await exportState(link.task_id);
          if (latest.task || latest.canUndo) return;
          // Compete atomically with admission of an in-flight undo. A request
          // arriving just before expiry may still be waiting for its first DB
          // write. Once cleanup wins, it cannot subsequently restore this task.
          if (latest.hasReceipt && !await calendarDb.exec(
            `UPDATE task_undo_receipts SET digest = ''
             WHERE user_id = $1 AND task_id = $2 AND COALESCE(restore_until, expires_at) <= $3`,
            [userId, link.task_id, Date.now()],
          )) return;
          mayHaveDeleted = true;
          outcome = await api.deleteEvent(link.event_id);
        } catch (error) {
          // Timeouts and server errors can leave the outcome unknown.
          if (isAuthRevoked(error) || isRejectedWrite(googleErrorStatus(error))) {
            mayHaveDeleted = false;
          }
          throw error;
        } finally {
          if (!mayHaveDeleted) {
            await writeExportLink(connection, 'commit', async () => {
              if (!await currentLink(pending)) return;
              // A previous uncertain write just passed the ownership lookup.
              // An empty tuple forces a PATCH, never a new INSERT or revival.
              await updateLink(userId, link.id, { fingerprint: link.fingerprint ?? '[]', eventDate: link.event_date });
            });
          }
        }
        if (outcome === 'gone') {
          // Even on a retry, a DELETE is only sent after confirming the
          // event is still active. An earlier successful DELETE stops at GET.
          await writeExportLink(connection, 'commit', () => tombstoneLink(userId, link.id));
          return;
        }
        await rememberRemoval(link.id);
        result.exportRemoved++;
      } else {
        await writeExportLink(connection, 'commit', () => deleteLink(userId, link.id));
      }
    });
  }

  return { failures };
}

// ---------------------------------------------------------------------------
// One user
// ---------------------------------------------------------------------------

export interface CalendarSyncOptions {
  connectionId?: string;
  /** Task writes only export. Queued work can include a full run's remaining export. */
  scope?: 'all' | 'export' | 'pendingImport';
  /** The selected grant must still be current when this job leaves the queue. */
  expectedGrant?: string;
  /** Resume an interrupted export only while imports remain disabled. */
  resumeExportOnly?: boolean;
  /** Skip when the last sync is more recent than this. */
  minIntervalMs?: number;
  now?: Date;
}

function userQueue() {
  const queues = new Map<string, Promise<unknown>>();
  return <T>(userId: string, work: () => Promise<T>): Promise<T> => {
    const previous = queues.get(userId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    queues.set(userId, next);
    void next.catch(() => undefined).finally(() => {
      if (queues.get(userId) === next) queues.delete(userId);
    });
    return next;
  };
}

const inUserQueue = userQueue();
const inWriteQueue = userQueue();
// A grant change waits for the current write only. It can interrupt a long
// export between tasks, or an import that's still waiting for a Google listing.
export function serializeCalendarChange<T>(userId: string, work: () => Promise<T>): Promise<T> {
  return inWriteQueue(userId, () => withCalendarWriteLock(userId, work));
}

const retrySeconds = (delayMs: number) => Math.max(1, Math.ceil(delayMs / 1000));

function throttled(reason: NonNullable<CalendarSyncResult['throttleReason']>, delayMs?: number): CalendarSyncResult {
  const result = emptyResult('throttled');
  result.throttleReason = reason;
  if (delayMs !== undefined) result.retryAfterSeconds = retrySeconds(delayMs);
  return result;
}

function syncDelay(connection: CalendarConnection, options: CalendarSyncOptions): CalendarSyncResult | null {
  const now = Date.now();
  const quota = connection.quotaRetryAt - now;
  const retry = connection.importEvents && options.scope !== 'export' ? connection.importRetryAt - now : 0;
  const elapsed = connection.lastSyncedAt
    ? (options.now?.getTime() ?? now) - Date.parse(connection.lastSyncedAt)
    : -1;
  const recent = options.minIntervalMs && elapsed >= 0 ? options.minIntervalMs - elapsed : 0;
  const delay = Math.max(quota, retry, recent);
  if (delay <= 0) return null;
  return throttled(delay === quota ? 'quota' : delay === retry ? 'retry' : 'recent', delay);
}

async function blockedSync(connection: CalendarConnection, options: CalendarSyncOptions): Promise<CalendarSyncResult> {
  const current = await getConnection(connection.userId, connection.id);
  if (!current || current.connectedAt !== connection.connectedAt) return emptyResult('not_connected');
  if (current.needsReconnect) return emptyResult('needs_reconnect');
  return syncDelay(current, options) ?? throttled('busy');
}

async function runUserSync(userId: string, options: CalendarSyncOptions): Promise<CalendarSyncResult> {
  const connection = await getConnection(userId, options.connectionId);
  if (!connection || (options.expectedGrant && connection.connectedAt !== options.expectedGrant)) {
    return emptyResult('not_connected');
  }
  if (connection.needsReconnect) return emptyResult('needs_reconnect');
  if (options.resumeExportOnly && (connection.importEvents || !connection.exportTasks)) return emptyResult('throttled');
  const delay = syncDelay(connection, options);
  if (delay) return delay;

  const now = options.now ?? new Date();

  const result = emptyResult('synced');
  const pending = options.scope === 'pendingImport';
  const progress: ImportProgress = { fullRun: !pending && options.scope !== 'export' };
  let lease: ImportLease | null = null;
  let exportLease: ImportLease | null = null;
  let failures = 0;
  try {
    if (pending && !connection.importEvents) {
      // Let the previous replica release its in-flight link reservation before
      // taking a fresh snapshot. Only an outstanding export can be claimed.
      exportLease = await serializeCalendarChange(userId, () => claimImport(connection, true));
      if (!exportLease) return emptyResult('throttled');
    } else if (connection.importEvents && options.scope !== 'export') {
      lease = await claimImport(connection, pending);
      if (!lease) return pending ? emptyResult('throttled') : blockedSync(connection, options);
      progress.fullRun ||= Boolean(lease.full_run || lease.checkpoint?.fullRun);
    }
    const [timezone, locale, api, links] = await Promise.all([
      getUserTimezone(userId),
      getUserLocale(userId),
      getCalendarApi(userId, connection.connectedAt, connection.id),
      listLinks(userId, connection.id),
    ]);
    const ctx: SyncContext = {
      userId,
      connection,
      api,
      timezone,
      today: getDateTimeForTimezone(timezone, now).isoDate,
      links,
      result,
    };

    if (lease) {
      await ensureWatch(api, lease);
      await importEvents(ctx, t(locale, 'notifications.googleCalendar.untitledEvent'), lease, progress);
      if (result.status === 'synced' && progress.fullRun && connection.exportTasks) exportLease = lease;
      lease = null;
      if (result.status === 'throttled' || result.status === 'failed') return result;
    }
    // A full run owes one export after the last page. A push-only listing
    // never exports, and an explicit export doesn't wait for the import.
    const { fullRun } = progress;
    const exportDue = fullRun || options.scope === 'export' || exportLease?.exportOnly;
    if (connection.exportTasks && exportDue && result.status !== 'continuing') {
      if (connection.importEvents && fullRun) ctx.links = await listLinks(userId, connection.id);
      ({ failures } = await exportTasks(ctx, t(locale, 'notifications.googleCalendar.eventDescription'), exportLease));
      if (exportLease && !await renewImportLease(exportLease, 'commit')) throw new ExportInterrupted();
      if (failures) result.exportFailures = failures;
    }

    const readCalendar = connection.importEvents && options.scope !== 'export';
    const wroteCalendar = result.exported + result.exportUpdated + result.exportRemoved > 0;
    if (!failures && (readCalendar || wroteCalendar)) await clearExpiredQuota(connection);
    const finished = fullRun && result.status === 'synced' && !failures;
    // A successful one-way pass cannot clear the other direction's error.
    if (finished || failures) await markSynced(connection, failures ? 'partial' : null, finished, now);
    if (exportLease?.exportOnly && failures) await rescheduleImport(exportLease, 'failure');
    else if (exportLease) await finishCalendarExport(exportLease);
  } catch (error) {
    // A new owner (including undo of an import) already scheduled the work.
    if (error instanceof CalendarImportSuperseded) return blockedSync(connection, options);
    if (error instanceof CalendarQuotaPause && lease) {
      await rescheduleImport(lease, 'pause', error.retryAt, progress);
      return blockedSync(connection, options);
    }
    if (error instanceof ExportInterrupted) {
      if (exportLease) await rescheduleImport(exportLease, 'pause');
      const blocked = await blockedSync(connection, options);
      // A manual sync is pinned to a grant even while waiting behind
      // another writer. The client must refresh a stale account selection.
      if (options.expectedGrant && blocked.status === 'not_connected') return blocked;
      const { throttleReason, retryAfterSeconds } = blocked;
      return { ...result, status: 'throttled', throttleReason, retryAfterSeconds };
    }
    result.status = 'failed';
    // Recording the outcome is best effort: the run already failed.
    if (isAuthRevoked(error)) {
      const revoked = await markNeedsReconnect(connection).catch(() => false);
      if (revoked) result.status = 'needs_reconnect';
    } else {
      const limited = isRateLimited(error);
      const deadline = limited ? await recordQuotaLimit(connection).catch(() => undefined) : undefined;
      if (deadline) {
        result.throttleReason = 'quota';
        result.retryAfterSeconds = retrySeconds(deadline - Date.now());
      }
      const outstanding = lease ?? exportLease;
      if (outstanding) {
        await rescheduleImport(outstanding, lease ? 'failure' : 'pause', deadline, lease ? progress : undefined).catch(() => undefined);
      }
      await markSynced(connection, limited ? 'rate_limited' : 'sync_failed', false, now).catch(() => undefined);
    }
    console.error(`[googleCalendar] sync failed for user ${userId}:`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return result;
}

/** Syncs one user's calendar. Never throws: the outcome is in `status`. */
export const syncUserCalendar = (
  userId: string,
  options: CalendarSyncOptions = {},
): Promise<CalendarSyncResult> =>
  inUserQueue(JSON.stringify([userId, options.connectionId]), () =>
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

// Commit the switch, cursor and mirrors together before notifying other instances.
export async function disableCalendarImports(connection: CalendarConnection, exportTasks?: boolean): Promise<number> {
  const { userId, connectedAt } = connection;
  const retirement = channelRetirement(userId);
  const { removed, resumeExport } = await calendarTransaction(userId, async () => {
    const current = await getConnection(userId, connection.id);
    if (current?.connectedAt !== connectedAt) throw new CalendarConnectionChanged();
    // The opt-out trigger clears full_run. Capture the outstanding export
    // under the connection lock before invalidating the old worker's lease.
    const resumeExport = current.exportTasks && exportTasks !== false && Boolean(await calendarDb.one(
      'SELECT 1 FROM google_calendar_imports WHERE user_id = $1 AND connected_at = $2 AND full_run = TRUE AND connection_id = $3',
      [userId, connectedAt, connection.id],
    ));
    await retirement.capture(connectedAt, connection.id);
    await saveSettings(userId, { importEvents: false, exportTasks }, connection);
    await clearImportState(userId, connection.id);
    const removed = await removeOpenImportedTasksKeepingHistory(userId, connection.id);
    if (resumeExport) {
      // Keep only the grant and its outstanding work. The regular worker can
      // recover this row after a restart, a quota pause or an expired lease.
      await calendarDb.exec(
        `INSERT INTO google_calendar_imports (user_id, connected_at, full_run, due_at, connection_id)
         VALUES ($1, $2, TRUE, $3, $4)`,
        [userId, connectedAt, Date.now(), connection.id],
      );
    }
    return { removed, resumeExport };
  }, 'afterCommit');
  // Start a fresh pass behind any local work, never reuse the old snapshot.
  if (resumeExport) void syncUserCalendar(userId, {
    scope: 'pendingImport', expectedGrant: connectedAt, connectionId: connection.id, resumeExportOnly: true,
  });
  await retirement.stopAfterCommit();
  return removed;
}

/** Explicit cleanup for a single calendar, independent of the other grants. */
export const forgetCalendarData = (
  userId: string, options: { keepImportHistory?: boolean; connectionId?: string } = {},
): Promise<number> =>
  inUserQueue(JSON.stringify([userId, options.connectionId]), () => calendarTransaction(userId, async () => {
    const current = await getConnection(userId, options.connectionId);
    if (!current) return 0;
    const removed = options.keepImportHistory
      ? await removeOpenImportedTasksKeepingHistory(userId, current.id)
      : await deleteOpenImportedTasks(userId, current.id);
    await deleteLinks(userId, current.id, options.keepImportHistory ? 'export' : undefined);
    return removed;
  }));

/** Jarvi account deletion also purges detached history. A delayed worker
 * cannot commit past the deleted connection and lease. */
export async function purgeCalendarConnection(userId: string): Promise<void> {
  const retirements: ReturnType<typeof channelRetirement>[] = [];
  await inUserQueue(JSON.stringify([userId, undefined]), () => serializeCalendarChange(userId, async () => {
    for (const connection of await listConnections(userId)) {
      const retirement = channelRetirement(userId);
      await deleteConnection(userId, connection.connectedAt, retirement.capture, connection.id);
      retirements.push(retirement);
    }
    await calendarDb.exec('DELETE FROM google_calendar_links WHERE user_id = $1', [userId]);
    await calendarDb.exec('DELETE FROM google_calendar_history WHERE user_id = $1', [userId]);
  }));
  await Promise.all(retirements.map(retirement => retirement.stopAfterCommit()));
}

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
    void listConnections(userId).then(accounts => {
      const destination = accounts.find(account => account.exportTasks);
      if (destination) return syncUserCalendar(userId, { scope: 'export', connectionId: destination.id });
    }).catch(() => console.warn('[googleCalendar] could not schedule export'));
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
    const jobs = await listSyncableConnections();
    for (const { userId, connectionId } of jobs) {
      await syncUserCalendar(userId, { connectionId });
    }
    return { users: new Set(jobs.map(job => job.userId)).size };
  } catch (error) {
    console.error('[googleCalendar] sweep failed:', error);
    return { users: 0 };
  } finally {
    sweepRunning = false;
  }
}

// Wake only the original, enabled destination when an undo expires. The
// indexed receipt survives process restarts. The cursor only avoids repeated
// wake-ups; the normal sweep still retries failures and interrupted work.
export function createUndoExpiryWorker() {
  let checkedThrough = 0;
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      const jobs = await calendarDb.many<{ user_id: string; connection_id: string; connected_at: string }>(
        `SELECT DISTINCT c.user_id, c.connection_id, c.connected_at
         FROM task_undo_receipts r
         JOIN google_calendar_links l ON l.user_id = r.user_id AND l.task_id = r.task_id AND l.direction = 'export'
         JOIN google_calendar_connections c ON c.user_id = l.user_id AND c.connection_id = l.connection_id
         WHERE COALESCE(r.restore_until, r.expires_at) > $1 AND COALESCE(r.restore_until, r.expires_at) <= $2
           AND l.removed_at IS NULL AND COALESCE(l.export_state, '') <> 'removed'
           AND COALESCE(c.export_tasks, TRUE) = TRUE AND COALESCE(c.needs_reconnect, FALSE) = FALSE`,
        [checkedThrough, now],
      );
      checkedThrough = now;
      for (const job of jobs) {
        await syncUserCalendar(job.user_id, {
          scope: 'export', connectionId: job.connection_id, expectedGrant: job.connected_at,
        });
      }
    } catch (error) {
      console.error('[googleCalendar] failed to read expired task undos', error);
    } finally {
      running = false;
    }
  };
}

function startImportWorker(): void {
  const drain = createImportDrainer(async ({ userId, connectionId }) => {
    const result = await syncUserCalendar(userId, { scope: 'pendingImport', connectionId });
    // On database failures a job may still be due. Wait for the idle poll
    // instead of retrying in a tight loop.
    return result.status === 'synced' || result.status === 'continuing';
  });
  if (notificationAddress()) {
    const renew = () => void scheduleWatches().catch((error) =>
      console.error('[googleCalendar] failed to schedule watches', error));
    renew();
    setInterval(renew, 60_000).unref();
  }
  const checkUndos = createUndoExpiryWorker();
  setInterval(() => {
    void drain();
    void checkUndos();
  }, 2000).unref();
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
  void listenForCalendarTasks();
  void retryCalendarTaskNotifications();
  startImportWorker();
  const configured = process.env.GOOGLE_CALENDAR_SYNC_CRON?.trim();
  const expression = configured && cron.validate(configured) ? configured : DEFAULT_SYNC_CRON;
  scheduledSweep = cron.schedule(expression, () => {
    void runCalendarSyncSweep();
  });
  console.log(`📅 Google Calendar sync scheduler initialized (${expression})`);
  return scheduledSweep;
}
