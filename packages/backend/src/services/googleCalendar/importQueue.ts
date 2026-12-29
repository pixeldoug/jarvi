import { randomUUID } from 'node:crypto';
import { CalendarQuotaPause } from './api';
import {
  calendarDb as db, calendarTransaction, clearImportState, getConnection, retryDeadline, type CalendarConnection, type CalendarJob,
} from './store';

// A failure can interrupt watch registration or individual lookups
// even when there is no next page to save.
export interface ImportProgress {
  fullRun: boolean;
  /** Reconcile these IDs against current Google state even after a window change. */
  recheck?: string[];
}

interface ImportPage extends ImportProgress {
  windowKey: string;
  syncToken: string | null;
  pageToken: string;
  revision: string | number;
  missing: string[];
  cancelled: string[];
}

type ImportCheckpoint = ImportProgress | ImportPage;

export interface ImportLease {
  connection_id: string;
  user_id: string;
  connected_at: string;
  lease_id: string;
  full_run: boolean | number;
  revision: string | number;
  attempts: number;
  sync_token: string | null;
  window_key: string | null;
  watch_due: string | number;
  checkpoint?: ImportCheckpoint;
  /** Opt-out retired the listing. Only its outstanding export remains. */
  exportOnly?: boolean;
}

// A single row holds the cursor, a durable wake-up and a lease across replicas.
// All times here are wall-clock milliseconds, independent of the event timezone.
const LEASE_MS = 5 * 60_000;
// Match toConnection for legacy nullable switches on both drivers.
const canImport = 'COALESCE(c.import_events, TRUE) = TRUE AND COALESCE(c.needs_reconnect, FALSE) = FALSE';
const canResumeExport = 'c.import_events = FALSE AND COALESCE(c.export_tasks, TRUE) = TRUE AND COALESCE(c.needs_reconnect, FALSE) = FALSE';

// Only repair an orphan while holding the connection lock. A stale worker
// can never reset the current grant's channel, cursor or retry deadline.
async function ensureImportRow(connection: CalendarConnection, dueAt: number | null): Promise<void> {
  const { userId, connectedAt, id } = connection;
  const existing = await db.one<{ connected_at: string }>(
    'SELECT connected_at FROM google_calendar_imports WHERE user_id = $1 AND connection_id = $2', [userId, id],
  );
  if (existing?.connected_at === connectedAt) return;
  if (existing) await clearImportState(userId, id);
  await db.exec(
    `INSERT INTO google_calendar_imports (user_id, connected_at, due_at, connection_id)
     VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, connection_id) DO NOTHING`,
    [userId, connectedAt, dueAt, id],
  );
}

// Called under the grant lock in the task-restore transaction. A delta that
// already advanced past this event won't repeat it. Fence an older listing so
// its commit cannot clear this lookup, while retaining its cursor and backoff.
export async function recheckRestoredEvent(connection: CalendarConnection, eventId: string): Promise<void> {
  const { userId, id, connectedAt } = connection;
  const now = Date.now();
  await ensureImportRow(connection, now);
  const row = await db.one<{ retry_event_ids: string | null }>(
    `UPDATE google_calendar_imports
     SET revision = revision + 1, due_at = COALESCE(due_at, $1), lease_id = NULL, lease_until = 0
     WHERE user_id = $2 AND connection_id = $3 AND connected_at = $4 RETURNING retry_event_ids`,
    [now, userId, id, connectedAt],
  );
  if (!row) throw new Error('Calendar import changed during restore');
  const ids = new Set<string>(JSON.parse(row.retry_event_ids ?? '[]'));
  ids.add(eventId);
  await db.exec(
    `UPDATE google_calendar_imports SET retry_event_ids = $1
     WHERE user_id = $2 AND connection_id = $3 AND connected_at = $4`,
    [JSON.stringify([...ids]), userId, id, connectedAt],
  );
}

export async function claimImport(connection: CalendarConnection, pendingOnly: boolean): Promise<ImportLease | null> {
  const { userId, connectedAt } = connection;
  return calendarTransaction(userId, async () => {
    const current = await getConnection(userId, connection.id);
    if (!current || current.needsReconnect || current.connectedAt !== connectedAt) return null;
    if (current.quotaRetryAt > Date.now() || current.importEvents !== connection.importEvents) return null;
    const exportOnly = !current.importEvents;
    if (exportOnly && (!pendingOnly || !current.exportTasks)) return null;
    if (!pendingOnly) await ensureImportRow(connection, null);
    const now = Date.now();
    const id = randomUUID();
    // A full run owes an export even if the first checkpoint fails. Keep
    // a wake-up behind the lease in case the worker dies before releasing it.
    const acquired = await db.exec(
      `UPDATE google_calendar_imports
       SET lease_id = $1, lease_until = $2, full_run = full_run OR $3, due_at = COALESCE(due_at, $4)
       WHERE user_id = $5 AND connected_at = $6 AND lease_until <= $7
         ${exportOnly ? 'AND full_run = TRUE' : ''}
         AND ${pendingOnly ? 'due_at <= $8' : '(attempts = 0 OR due_at <= $8)'} AND connection_id = $9`,
      [id, now + LEASE_MS, !pendingOnly, now, userId, connectedAt, now, now, connection.id],
    );
    if (!acquired) return null;
    const row = await db.one<ImportLease & { continuation: string | null; retry_event_ids: string | null }>(
      `SELECT i.*, p.continuation FROM google_calendar_imports i
       LEFT JOIN google_calendar_import_pages p ON p.user_id = i.user_id AND p.connection_id = i.connection_id
       WHERE i.user_id = $1 AND i.lease_id = $2 AND i.connection_id = $3`,
      [userId, id, connection.id],
    );
    if (!row) return null;
    const { continuation, retry_event_ids, ...lease } = row;
    if (exportOnly) return { ...lease, exportOnly };
    if (continuation) lease.checkpoint = JSON.parse(continuation) as ImportCheckpoint;
    if (retry_event_ids) {
      const retryIds = JSON.parse(retry_event_ids) as string[];
      lease.checkpoint ??= { fullRun: Boolean(lease.full_run) };
      lease.checkpoint.recheck = [...new Set([...(lease.checkpoint.recheck ?? []), ...retryIds])];
    }
    return lease;
  });
}

// A quota pause stops new Google calls, not the local commit of pages that
// have already been read. Check it in the same statement as the lease.
export async function renewImportLease(lease: ImportLease, step: 'request' | 'commit'): Promise<boolean> {
  const now = Date.now();
  const renewed = await db.exec(
    `UPDATE google_calendar_imports SET lease_until = $1 WHERE user_id = $2 AND lease_id = $3
       AND connected_at = $4 AND lease_until > $5 AND connection_id = $6
       AND EXISTS (SELECT 1 FROM google_calendar_connections c
         WHERE c.user_id = google_calendar_imports.user_id AND c.connection_id = google_calendar_imports.connection_id AND c.connected_at = google_calendar_imports.connected_at
           AND ${lease.exportOnly ? canResumeExport : canImport})
       ${step === 'request' ? `AND NOT EXISTS (SELECT 1 FROM google_calendar_quota q
         WHERE q.user_id = google_calendar_imports.user_id AND q.connection_id = google_calendar_imports.connection_id AND q.connected_at = google_calendar_imports.connected_at
           AND q.retry_at > $7)` : ''}`,
    [now + LEASE_MS, lease.user_id, lease.lease_id, lease.connected_at, now, lease.connection_id, ...(step === 'request' ? [now] : [])],
  );
  return renewed > 0;
}

export class CalendarImportSuperseded extends Error {}

export async function checkImport(lease: ImportLease, step: 'request' | 'commit'): Promise<void> {
  if (await renewImportLease(lease, step)) return;
  if (step === 'request') {
    const current = await getConnection(lease.user_id, lease.connection_id);
    if (current?.connectedAt === lease.connected_at && current.quotaRetryAt > Date.now()) {
      throw new CalendarQuotaPause(current.quotaRetryAt);
    }
  }
  throw new CalendarImportSuperseded('Calendar import superseded');
}

async function saveCheckpoint(lease: ImportLease, checkpoint: ImportCheckpoint): Promise<void> {
  await db.exec(
    `INSERT INTO google_calendar_import_pages (user_id, continuation, connection_id) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, connection_id) DO UPDATE SET continuation = excluded.continuation`,
    [lease.user_id, JSON.stringify(checkpoint), lease.connection_id],
  );
}

// Save the next page in the same transaction as the task writes. Keep the
// last completed sync token intact until the final batch succeeds.
export async function continueImport(
  lease: ImportLease, page: ImportPage, dueAt = Date.now(), attempts = 0,
): Promise<void> {
  const updated = await db.exec(
    `UPDATE google_calendar_imports
     SET due_at = $1, attempts = $2, retry_event_ids = NULL, lease_id = NULL, lease_until = 0
     WHERE user_id = $3 AND lease_id = $4 AND connection_id = $5`,
    [dueAt, attempts, lease.user_id, lease.lease_id, lease.connection_id],
  );
  if (!updated) throw new Error('Calendar import superseded');
  await saveCheckpoint(lease, page);
}

// Any notification since the first page must cause another pass, even if
// the final page was fetched after the notification arrived.
export async function commitImport(
  lease: ImportLease, windowKey: string, token: string | null, revision = lease.revision, exportPending = false,
): Promise<void> {
  // Keep the lease and wake-up until the export outcome is recorded. If
  // the worker dies, the next claim resumes from the committed cursor.
  const updated = exportPending ? await db.exec(
    `UPDATE google_calendar_imports
     SET sync_token = $1, window_key = $2, attempts = 0, full_run = TRUE, retry_event_ids = NULL,
         revision = CASE WHEN revision = $3 THEN 0 ELSE revision END
     WHERE user_id = $4 AND lease_id = $5 AND connection_id = $6`,
    [token, windowKey, revision, lease.user_id, lease.lease_id, lease.connection_id],
  ) : await db.exec(
    `UPDATE google_calendar_imports
     SET sync_token = $1, window_key = $2, attempts = 0, full_run = FALSE, retry_event_ids = NULL,
         due_at = CASE WHEN revision = $3 THEN NULL ELSE due_at END,
         revision = CASE WHEN revision = $4 THEN 0 ELSE revision END,
         lease_id = NULL, lease_until = 0
     WHERE user_id = $5 AND lease_id = $6 AND connection_id = $7`,
    [token, windowKey, revision, revision, lease.user_id, lease.lease_id, lease.connection_id],
  );
  if (updated && lease.checkpoint) {
    await db.exec('DELETE FROM google_calendar_import_pages WHERE user_id = $1 AND connection_id = $2', [lease.user_id, lease.connection_id]);
  }
}

export async function finishCalendarExport(lease: ImportLease): Promise<void> {
  if (lease.exportOnly) {
    // If import was re-enabled during the last write, preserve its fresh listing.
    await calendarTransaction(lease.user_id, async () => {
      if ((await getConnection(lease.user_id, lease.connection_id))?.importEvents) {
        await rescheduleImport(lease, 'pause', 0);
        return;
      }
      await db.exec('DELETE FROM google_calendar_imports WHERE user_id = $1 AND lease_id = $2 AND connection_id = $3',
        [lease.user_id, lease.lease_id, lease.connection_id]);
    });
    return;
  }
  await db.exec(
    `UPDATE google_calendar_imports
     SET full_run = FALSE, lease_id = NULL, lease_until = 0,
         due_at = CASE WHEN revision = 0 THEN NULL ELSE due_at END
     WHERE user_id = $1 AND lease_id = $2 AND connection_id = $3`,
    [lease.user_id, lease.lease_id, lease.connection_id],
  );
}

// Only a failed request increments attempts. Release the lease and save
// interrupted work atomically, keeping any page and push revision.
export async function rescheduleImport(
  lease: ImportLease, reason: 'pause' | 'failure', deadline = retryDeadline(lease.attempts), progress?: ImportProgress,
): Promise<void> {
  // The checkpoint table may be the reason the batch rolled back. Keep
  // uncommitted IDs on the queue row and leave the last good page intact.
  const retryIds = progress?.recheck?.length ? JSON.stringify(progress.recheck) : null;
  await db.exec(
    `UPDATE google_calendar_imports
     SET due_at = $1, attempts = attempts + $2, retry_event_ids = COALESCE($3, retry_event_ids),
         lease_id = NULL, lease_until = 0
     WHERE user_id = $4 AND lease_id = $5 AND connection_id = $6`,
    [deadline, reason === 'failure' ? 1 : 0, retryIds, lease.user_id, lease.lease_id, lease.connection_id],
  );
}

// Backfill existing accounts on startup. Renewal also runs independently of
// the configurable reconciliation cron. Never shorten a failure's backoff.
export async function scheduleWatches(): Promise<void> {
  const now = Date.now();
  // Re-read after locking, in case the grant changed during the scan.
  const missing = await db.many<{ user_id: string; connection_id: string }>(
    `SELECT c.user_id, c.connection_id FROM google_calendar_connections c
     LEFT JOIN google_calendar_imports i ON i.user_id = c.user_id AND i.connection_id = c.connection_id
     WHERE ${canImport}
       AND (i.user_id IS NULL OR i.connected_at <> c.connected_at)`, [],
  );
  for (const { user_id, connection_id } of missing) {
    await calendarTransaction(user_id, async () => {
      const current = await getConnection(user_id, connection_id);
      if (current?.importEvents && !current.needsReconnect) {
        await ensureImportRow(current, now);
      }
    });
  }
  await db.exec(
    `UPDATE google_calendar_imports SET due_at = $1
     WHERE watch_due <= $2 AND due_at IS NULL AND lease_until <= $3`,
    [now, now, now],
  );
}

export async function pendingImports(limit: number): Promise<CalendarJob[]> {
  const now = Date.now();
  const rows = await db.many<{ user_id: string; connection_id: string }>(
    `SELECT i.user_id, i.connection_id FROM google_calendar_imports i
     JOIN google_calendar_connections c ON c.user_id = i.user_id AND c.connection_id = i.connection_id AND c.connected_at = i.connected_at
     WHERE i.due_at <= $1 AND i.lease_until <= $2
       AND ((${canImport}) OR (i.full_run = TRUE AND ${canResumeExport}))
       AND NOT EXISTS (SELECT 1 FROM google_calendar_quota q
         WHERE q.user_id = i.user_id AND q.connection_id = i.connection_id AND q.connected_at = i.connected_at AND q.retry_at > $3)
     ORDER BY CASE WHEN i.revision > 0 THEN 0 ELSE 1 END, i.due_at, i.user_id LIMIT $4`,
    [now, now, now, limit],
  );
  return rows.map(row => ({ userId: row.user_id, connectionId: row.connection_id }));
}

// Polling is only needed when idle. Refill a free slot immediately, with
// a single queue read in flight even if several requests finish together.
export function createImportDrainer(
  run: (job: CalendarJob) => Promise<boolean>,
  list = pendingImports,
): () => Promise<void> {
  const capacity = 8;
  const active = new Set<string>();
  let reading = false;
  let refill = false;

  async function drain(): Promise<void> {
    if (active.size >= capacity) return;
    if (reading) {
      refill = true;
      return;
    }
    reading = true;
    try {
      for (const job of await list(capacity)) {
        const key = JSON.stringify([job.userId, job.connectionId]);
        if (active.has(key)) continue;
        active.add(key);
        void run(job).catch(() => false).then((ok) => {
          active.delete(key);
          if (ok) void drain();
        });
        if (active.size === capacity) break;
      }
    } catch (error) {
      console.error('[googleCalendar] failed to read pending imports', error);
    } finally {
      reading = false;
      if (refill) {
        refill = false;
        void drain();
      }
    }
  }
  return drain;
}
