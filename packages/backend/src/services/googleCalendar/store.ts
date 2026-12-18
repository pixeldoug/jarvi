/**
 * Google Calendar persistence: the user's connection (tokens encrypted at
 * rest), the event <-> task links, and the few task reads/writes the sync
 * needs. Queries are written with `$n` placeholders and run on both drivers.
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { open, type Database } from 'sqlite';
import { getDatabase, getPool, isPostgreSQL } from '../../database';
import { decryptCalendarToken, encryptCalendarToken, GOOGLE_REQUEST_TIMEOUT_MS } from './oauth';
import { GOOGLE_CALENDAR_TASK_SOURCE, type ImportedTaskFields } from './mapping';
import {
  flushCalendarTaskNotifications, notifyLocal, publishCalendarTasksChanged, queueCalendarTasksChanged,
} from './taskNotifications';

// ---------------------------------------------------------------------------
// Driver helpers
// ---------------------------------------------------------------------------

// Keep all calendar queries inside a transaction on its own connection.
// Task schedules use the same handle. No Google calls or Socket.IO emits here.
interface CalendarTransaction {
  userId: string;
  pg?: PoolClient;
  sqlite?: Database;
  tasksChanged: boolean;
}
const transaction = new AsyncLocalStorage<CalendarTransaction>();
// Channel registration, webhook delivery and sync status also write to
// SQLite. Queue them with the transactions so they cannot contend for the
// file lock while the transaction is waiting for a sqlite3 worker thread.
let sqliteQueue: Promise<void> = Promise.resolve();
function serializeSqliteWrite<T>(work: () => Promise<T>): Promise<T> {
  const pending = sqliteQueue.then(work);
  sqliteQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

type TaskNotification = 'atomic' | 'afterCommit';

export async function calendarTransaction<T>(
  userId: string, work: () => Promise<T>, notification: TaskNotification = 'atomic',
): Promise<T> {
  if (transaction.getStore()) throw new Error('Nested calendar transaction');
  const tx: CalendarTransaction = { userId, tasksChanged: false };
  const result = await runTransaction(tx, work, notification);
  // A socket refresh must only see committed rows, on either driver.
  if (tx.tasksChanged) notifyLocal(userId);
  return result;
}

// Account deletion can overlap a Calendar purge after its deadline. Both
// transactions must lock the connection before touching tasks or links.
export async function lockCalendarConnection(pg: PoolClient, userId: string): Promise<void> {
  const sql = 'SELECT user_id FROM google_calendar_connections WHERE user_id = $1 FOR UPDATE';
  const locked = await pg.query(sql, [userId]);
  if (!locked.rowCount) {
    // Serialize against a first-time grant when there is no connection to lock.
    await pg.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    await pg.query(sql, [userId]);
  }
}

async function runTransaction<T>(
  tx: CalendarTransaction, work: () => Promise<T>, notification: TaskNotification,
): Promise<T> {
  const { userId } = tx;
  if (isPostgreSQL()) {
    const pg = await getPool().connect();
    tx.pg = pg;
    try {
      await pg.query('BEGIN');
      await lockCalendarConnection(pg, userId);
      const result = await transaction.run(tx, work);
      if (tx.tasksChanged) {
        if (notification === 'atomic') await publishCalendarTasksChanged(pg, userId);
        else await queueCalendarTasksChanged(pg, userId);
      }
      await pg.query('COMMIT');
      // A failed NOTIFY (including its implicit commit) must never undo an
      // opt-out, disconnect or grant replacement. Local clients still refresh.
      if (tx.tasksChanged && notification === 'afterCommit') {
        await flushCalendarTaskNotifications(pg, userId).catch(() => {
          console.warn('[googleCalendar] post-commit task notification failed');
        });
      }
      return result;
    } catch (error) {
      await pg.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      pg.release();
    }
  }

  // SQLite only has one writer. Use a dedicated handle so other requests
  // cannot accidentally commit/roll back with this transaction.
  return serializeSqliteWrite(async () => {
    const sqlite = await open(getDatabase().config);
    tx.sqlite = sqlite;
    try {
      await sqlite.exec('BEGIN IMMEDIATE');
      const result = await transaction.run(tx, work);
      await sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      await sqlite.exec('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      await sqlite.close();
    }
  });
}

const sql = (text: string): string => (isPostgreSQL() ? text : text.replace(/\$\d+/g, '?'));

async function one<T>(text: string, params: unknown[]): Promise<T | null> {
  if (isPostgreSQL()) {
    const result = await (transaction.getStore()?.pg ?? getPool()).query(text, params);
    return (result.rows[0] as T) ?? null;
  }
  return (await (transaction.getStore()?.sqlite ?? getDatabase()).get<T>(sql(text), params)) ?? null;
}

async function many<T>(text: string, params: unknown[]): Promise<T[]> {
  if (isPostgreSQL()) {
    const result = await (transaction.getStore()?.pg ?? getPool()).query(text, params);
    return result.rows as T[];
  }
  return (await (transaction.getStore()?.sqlite ?? getDatabase()).all<T[]>(sql(text), params)) ?? [];
}

/** Runs a write and returns how many rows it touched. */
async function exec(text: string, params: unknown[]): Promise<number> {
  if (isPostgreSQL()) {
    const result = await (transaction.getStore()?.pg ?? getPool()).query(text, params);
    return result.rowCount ?? 0;
  }
  const handle = transaction.getStore()?.sqlite;
  const write = async (sqlite: Database) => (await sqlite.run(sql(text), params)).changes ?? 0;
  return handle ? write(handle) : serializeSqliteWrite(() => write(getDatabase()));
}

// Shared driver helpers for the calendar import queue.
export const calendarDb = { one, many, exec };

// Cross-replica exclusion for one outbound write (including a possible
// conflict PATCH and OAuth refresh) or one grant transition. No connection
// or SQL transaction is held while waiting for Google. Abandoned locks expire.
const WRITE_LOCK_MS = 6 * GOOGLE_REQUEST_TIMEOUT_MS;

export async function withCalendarWriteLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const owner = randomUUID();
  const deadline = Date.now() + WRITE_LOCK_MS;
  let wait = 50;
  for (;;) {
    const now = Date.now();
    const acquired = await exec(
      `INSERT INTO google_calendar_write_locks (user_id, owner_id, expires_at)
       VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET
         owner_id = excluded.owner_id, expires_at = excluded.expires_at
       WHERE google_calendar_write_locks.expires_at <= $4`,
      [userId, owner, now + WRITE_LOCK_MS, now],
    );
    if (acquired) break;
    if (now >= deadline) throw new Error('Calendar write lock timed out');
    await delay(wait);
    wait = Math.min(wait * 2, 500);
  }
  try {
    return await work();
  } finally {
    try {
      await exec('DELETE FROM google_calendar_write_locks WHERE user_id = $1 AND owner_id = $2', [userId, owner]);
    } catch {
      // The reservation expires. Do not replace a committed result or the original failure.
      console.warn('[googleCalendar] write lock release failed, awaiting expiration');
    }
  }
}

const nowIso = (): string => new Date().toISOString();

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

interface ConnectionRow {
  user_id: string;
  access_token: string;
  refresh_token: string;
  google_email: string | null;
  import_events: boolean | number | null;
  export_tasks: boolean | number | null;
  needs_reconnect: boolean | number | null;
  last_synced_at: string | null;
  last_sync_error: string | null;
  connected_at: string;
  retry_at: string | number | null;
  import_retry_at: string | number | null;
  attempts: number | null;
}

export interface CalendarConnection {
  userId: string;
  email: string | null;
  /** Google events show up as tasks. */
  importEvents: boolean;
  /** Tasks with a day and a time are written to the calendar. */
  exportTasks: boolean;
  /** Google no longer accepts the stored tokens. */
  needsReconnect: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  connectedAt: string;
  quotaRetryAt: number;
  importRetryAt: number;
  quotaAttempts: number;
}

export interface CalendarTokens {
  accessToken: string;
  refreshToken: string;
}

const toConnection = (row: ConnectionRow): CalendarConnection => ({
  userId: row.user_id,
  email: row.google_email,
  importEvents: row.import_events == null ? true : Boolean(row.import_events),
  exportTasks: row.export_tasks == null ? true : Boolean(row.export_tasks),
  needsReconnect: Boolean(row.needs_reconnect),
  lastSyncedAt: row.last_synced_at,
  lastSyncError: row.last_sync_error,
  connectedAt: row.connected_at,
  quotaRetryAt: Number(row.retry_at ?? 0),
  importRetryAt: Number(row.import_retry_at ?? 0),
  quotaAttempts: row.attempts ?? 0,
});

export async function getConnection(userId: string): Promise<CalendarConnection | null> {
  const row = await one<ConnectionRow>(
    // Read all deadlines together. A debounce or continuation (attempts = 0)
    // does not prevent the user from manually refreshing the calendar.
    `SELECT c.*, q.retry_at, q.attempts, i.due_at AS import_retry_at FROM google_calendar_connections c
     LEFT JOIN google_calendar_quota q ON q.user_id = c.user_id AND q.connected_at = c.connected_at
     LEFT JOIN google_calendar_imports i ON i.user_id = c.user_id AND i.connected_at = c.connected_at AND i.attempts > 0
     WHERE c.user_id = $1`, [userId],
  );
  return row ? toConnection(row) : null;
}

/** Read tokens and their grant version together. A delayed OAuth refresh
 * must never overwrite another connection's credentials. */
export async function getCalendarGrant(userId: string): Promise<(CalendarTokens & { connectedAt: string }) | null> {
  const row = await one<Pick<ConnectionRow, 'access_token' | 'refresh_token' | 'connected_at'>>(
    'SELECT access_token, refresh_token, connected_at FROM google_calendar_connections WHERE user_id = $1',
    [userId],
  );
  if (!row) return null;
  const accessToken = decryptCalendarToken(row.access_token, userId);
  const refreshToken = decryptCalendarToken(row.refresh_token, userId);
  if (!accessToken || !refreshToken) return null;
  return { accessToken, refreshToken, connectedAt: row.connected_at };
}

export async function getConnectionTokens(userId: string): Promise<CalendarTokens | null> {
  const grant = await getCalendarGrant(userId);
  return grant && { accessToken: grant.accessToken, refreshToken: grant.refreshToken };
}

/** Creates the connection, or replaces the tokens of an existing one (its two switches are kept). */
export async function saveConnection(
  userId: string,
  tokens: CalendarTokens,
  email: string | null,
  capture?: (connectedAt: string) => Promise<void>,
): Promise<number> {
  return calendarTransaction(userId, async () => {
    const previous = await getConnection(userId);
    if (previous) await capture?.(previous.connectedAt);
    // Even reauthorizations within a single millisecond get distinct versions.
    const previousMs = Date.parse(previous?.connectedAt ?? '') || 0;
    const now = new Date(Math.max(Date.now(), previousMs + 1)).toISOString();
    let removed = 0;
    if (previous?.email && email && previous.email !== email) {
      removed = await deleteOpenImportedTasks(userId);
      await deleteLinks(userId);
    }
    await exec(
      `INSERT INTO google_calendar_connections
         (user_id, access_token, refresh_token, google_email, import_events, export_tasks,
          needs_reconnect, last_synced_at, last_sync_error, connected_at, updated_at)
       VALUES ($1, $2, $3, $4, TRUE, TRUE, FALSE, NULL, NULL, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         google_email = excluded.google_email,
         needs_reconnect = FALSE,
         last_synced_at = NULL,
         last_sync_error = NULL,
         connected_at = excluded.connected_at,
         updated_at = excluded.updated_at`,
      [userId, encryptCalendarToken(tokens.accessToken, userId), encryptCalendarToken(tokens.refreshToken, userId), email, now, now],
    );
    await clearImportState(userId);
    await exec('DELETE FROM google_calendar_quota WHERE user_id = $1', [userId]);
    return removed;
  }, 'afterCommit');
}

/** Google rotated the access token (and sometimes the refresh token). */
export async function saveRefreshedTokens(userId: string, connectedAt: string, tokens: CalendarTokens): Promise<void> {
  await exec(
    `UPDATE google_calendar_connections
     SET access_token = $1, refresh_token = $2, updated_at = $3
     WHERE user_id = $4 AND connected_at = $5`,
    [encryptCalendarToken(tokens.accessToken, userId), encryptCalendarToken(tokens.refreshToken, userId), nowIso(), userId, connectedAt],
  );
}

/** Writes only the switches given, so two tabs changing different ones don't undo each other. */
export async function saveSettings(
  userId: string,
  settings: { importEvents?: boolean; exportTasks?: boolean },
): Promise<void> {
  const columns: string[] = [];
  const values: unknown[] = [];
  if (typeof settings.importEvents === 'boolean') {
    values.push(settings.importEvents);
    columns.push(`import_events = $${values.length}`);
  }
  if (typeof settings.exportTasks === 'boolean') {
    values.push(settings.exportTasks);
    columns.push(`export_tasks = $${values.length}`);
  }
  if (columns.length === 0) return;
  values.push(nowIso(), userId);
  await exec(
    `UPDATE google_calendar_connections
     SET ${columns.join(', ')}, updated_at = $${values.length - 1}
     WHERE user_id = $${values.length}`,
    values,
  );
}

/**
 * Records how a run went. Only a full run (import and export) moves
 * `last_synced_at`, the time the throttles compare against. Push imports,
 * failed attempts and immediate exports must not suppress a manual refresh.
 */
export async function markSynced(
  connection: CalendarConnection,
  error: string | null,
  fullRun = true,
  at: Date = new Date(),
): Promise<void> {
  const { userId, connectedAt } = connection;
  const now = at.toISOString();
  if (!fullRun) {
    await exec(
      'UPDATE google_calendar_connections SET last_sync_error = $1, updated_at = $2 WHERE user_id = $3 AND connected_at = $4 AND COALESCE(needs_reconnect, FALSE) = FALSE',
      [error, now, userId, connectedAt],
    );
    return;
  }
  await exec(
    `UPDATE google_calendar_connections
     SET last_synced_at = $1, last_sync_error = $2, updated_at = $3
     WHERE user_id = $4 AND connected_at = $5 AND COALESCE(needs_reconnect, FALSE) = FALSE`,
    [now, error, now, userId, connectedAt],
  );
}

export function retryDeadline(attempts: number): number {
  const delay = Math.min(300_000, 5000 * 2 ** Math.min(attempts, 6));
  return Date.now() + delay + Math.floor(Math.random() * delay / 4);
}

/** Serialize quota failures across replicas and ignore responses from retired grants. */
export async function recordQuotaLimit(connection: CalendarConnection): Promise<number | undefined> {
  const { userId, connectedAt } = connection;
  return calendarTransaction(userId, async () => {
    const current = await getConnection(userId);
    if (current?.connectedAt !== connectedAt) return;
    const deadline = Math.max(current.quotaRetryAt, retryDeadline(current.quotaAttempts));
    await exec(
      `INSERT INTO google_calendar_quota (user_id, connected_at, retry_at, attempts)
       VALUES ($1, $2, $3, $4) ON CONFLICT (user_id) DO UPDATE SET
         connected_at = excluded.connected_at, retry_at = excluded.retry_at, attempts = excluded.attempts`,
      [userId, connectedAt, deadline, current.quotaAttempts + 1],
    );
    return deadline;
  });
}

export async function clearExpiredQuota(connection: CalendarConnection): Promise<void> {
  if (!connection.quotaAttempts) return;
  // A concurrent failure can extend the deadline while this run is finishing.
  await exec(
    'DELETE FROM google_calendar_quota WHERE user_id = $1 AND connected_at = $2 AND retry_at = $3 AND retry_at <= $4',
    [connection.userId, connection.connectedAt, connection.quotaRetryAt, Date.now()],
  );
}

export async function markNeedsReconnect(connection: CalendarConnection): Promise<boolean> {
  const { userId, connectedAt } = connection;
  return calendarTransaction(userId, async () => {
    const matched = await exec(
      `UPDATE google_calendar_connections
       SET needs_reconnect = TRUE, last_sync_error = $1, updated_at = $2
       WHERE user_id = $3 AND connected_at = $4`,
      ['reauth_required', nowIso(), userId, connectedAt],
    );
    if (matched) await clearImportState(userId);
    return Boolean(matched);
  });
}

// SQLite may be running without FK enforcement. Explicitly remove both rows.
export async function clearImportState(userId: string): Promise<void> {
  await exec('DELETE FROM google_calendar_channels WHERE user_id = $1', [userId]);
  await exec('DELETE FROM google_calendar_import_pages WHERE user_id = $1', [userId]);
  await exec('DELETE FROM google_calendar_imports WHERE user_id = $1', [userId]);
}

export async function deleteConnection(
  userId: string, expectedGrant?: string, capture?: (connectedAt: string) => Promise<void>,
): Promise<number | null> {
  return calendarTransaction(userId, async () => {
    const current = await getConnection(userId);
    if (!current) return 0;
    if (expectedGrant && current.connectedAt !== expectedGrant) return null;
    await capture?.(current.connectedAt);
    await clearImportState(userId);
    const removed = await removeOpenImportedTasksKeepingHistory(userId);
    await deleteLinks(userId, 'export');
    await exec('DELETE FROM google_calendar_quota WHERE user_id = $1', [userId]);
    await exec('DELETE FROM google_calendar_connections WHERE user_id = $1', [userId]);
    return removed;
  }, 'afterCommit');
}

/** Users the scheduler syncs: connected, and Google still accepts their tokens. */
export async function listSyncableUserIds(): Promise<string[]> {
  const rows = await many<{ user_id: string }>(
    `SELECT user_id FROM google_calendar_connections
     WHERE needs_reconnect IS NULL OR needs_reconnect = FALSE
     ORDER BY last_synced_at`,
    [],
  );
  return rows.map((row) => row.user_id);
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

export type LinkDirection = 'import' | 'export';

export interface CalendarLink {
  id: string;
  user_id: string;
  task_id: string;
  event_id: string;
  direction: LinkDirection;
  fingerprint: string | null;
  event_date: string | null;
  removed_at: string | null;
}

export async function listLinks(userId: string): Promise<CalendarLink[]> {
  return many<CalendarLink>(
    `SELECT id, user_id, task_id, event_id, direction, fingerprint, event_date, removed_at
     FROM google_calendar_links WHERE user_id = $1`,
    [userId],
  );
}

/**
 * Reserves the event <-> task pair before either side is written. False when
 * the event already has a link (another sync got there first): the caller
 * must not create anything.
 */
export async function claimLink(link: {
  userId: string;
  taskId: string;
  eventId: string;
  direction: LinkDirection;
  fingerprint: string;
  eventDate: string | null;
}): Promise<string | null> {
  const id = randomUUID();
  const now = nowIso();
  const inserted = await exec(
    `INSERT INTO google_calendar_links
       (id, user_id, task_id, event_id, direction, fingerprint, event_date, removed_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9)
     ON CONFLICT (user_id, event_id) DO NOTHING`,
    [id, link.userId, link.taskId, link.eventId, link.direction, link.fingerprint, link.eventDate, now, now],
  );
  return inserted > 0 ? id : null;
}

export async function updateLink(
  userId: string,
  id: string,
  values: { fingerprint: string; eventDate: string | null },
): Promise<void> {
  await exec(
    'UPDATE google_calendar_links SET fingerprint = $1, event_date = $2, updated_at = $3 WHERE id = $4 AND user_id = $5',
    [values.fingerprint, values.eventDate, nowIso(), id, userId],
  );
}

/** One side was deleted by the user: keep the link so the pair isn't recreated. */
export async function tombstoneLink(userId: string, id: string): Promise<void> {
  const now = nowIso();
  await exec(
    'UPDATE google_calendar_links SET removed_at = $1, updated_at = $2 WHERE id = $3 AND user_id = $4',
    [now, now, id, userId],
  );
}

export async function deleteLink(userId: string, id: string): Promise<void> {
  await exec('DELETE FROM google_calendar_links WHERE id = $1 AND user_id = $2', [id, userId]);
}

export async function deleteLinks(userId: string, direction?: LinkDirection): Promise<void> {
  if (direction) {
    await exec('DELETE FROM google_calendar_links WHERE user_id = $1 AND direction = $2', [userId, direction]);
    return;
  }
  await exec('DELETE FROM google_calendar_links WHERE user_id = $1', [userId]);
}

/**
 * Import links whose task is already gone were left by the user deleting that
 * task in Jarvi: mark them, so the event never comes back as a task.
 */
export async function tombstoneImportLinksWithoutTask(userId: string): Promise<void> {
  const now = nowIso();
  await exec(
    `UPDATE google_calendar_links SET removed_at = $1, updated_at = $2
     WHERE user_id = $3 AND direction = 'import' AND removed_at IS NULL
       AND task_id NOT IN (SELECT id FROM tasks WHERE user_id = $4)`,
    [now, now, userId, userId],
  );
}

/**
 * Forgets the import links of the tasks the sync itself just removed (open
 * mirrors), so those events come back if the import is turned on again. The
 * links of completed tasks and of tasks the user deleted stay.
 */
export async function deleteImportLinksWithoutTask(userId: string): Promise<void> {
  await exec(
    `DELETE FROM google_calendar_links
     WHERE user_id = $1 AND direction = 'import' AND removed_at IS NULL
       AND task_id NOT IN (SELECT id FROM tasks WHERE user_id = $2)`,
    [userId, userId],
  );
}

/** Import links of days long gone: nothing can recreate those events' tasks any more. */
export async function deleteImportLinksBefore(userId: string, date: string): Promise<void> {
  // Retention is part of the listing. Only deletion of still-active links
  // by legacy cleanup should invalidate the cursor.
  await exec(
    `UPDATE google_calendar_links SET removed_at = $1
     WHERE user_id = $2 AND direction = 'import' AND event_date < $3 AND removed_at IS NULL`,
    [nowIso(), userId, date],
  );
  await exec(
    `DELETE FROM google_calendar_links
     WHERE user_id = $1 AND direction = 'import' AND event_date < $2`,
    [userId, date],
  );
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

// Coalesce all task mutations in a batch into one owner-scoped notification.
async function writeTasks(userId: string, sql: string, params: unknown[]): Promise<number> {
  const tx = transaction.getStore();
  if (tx?.userId !== userId) throw new Error('Calendar task write outside its user transaction');
  const changed = await exec(sql, params);
  if (changed > 0) tx.tasksChanged = true;
  return changed;
}

export interface SyncTaskRow {
  id: string;
  title: string;
  due_date: string | Date | null;
  time: string | null;
  completed: boolean | number | null;
  source: string | null;
}

const TASK_COLUMNS = 'id, title, due_date, time, completed, source';

/** The tasks behind the user's links (an imported task may have lost its time since). */
export async function listLinkedTasks(userId: string): Promise<SyncTaskRow[]> {
  return many<SyncTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks
     WHERE user_id = $1
       AND id IN (SELECT task_id FROM google_calendar_links WHERE user_id = $2)`,
    [userId, userId],
  );
}

/** Tasks with a day and a time: the ones that can sit on a calendar. */
export async function listTimedTasks(userId: string): Promise<SyncTaskRow[]> {
  return many<SyncTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks
     WHERE user_id = $1 AND due_date IS NOT NULL AND time IS NOT NULL AND time <> ''`,
    [userId],
  );
}

export async function insertImportedTask(
  userId: string,
  taskId: string,
  fields: ImportedTaskFields,
): Promise<void> {
  const now = nowIso();
  await writeTasks(
    userId,
    `INSERT INTO tasks (id, user_id, title, due_date, time, source, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [taskId, userId, fields.title, fields.dueDate, fields.time, GOOGLE_CALENDAR_TASK_SOURCE, now, now],
  );
}

/** The event changed in Google: its title, day and time follow. Nothing else is touched. */
export async function updateImportedTask(
  userId: string,
  taskId: string,
  fields: ImportedTaskFields,
): Promise<void> {
  await writeTasks(
    userId,
    'UPDATE tasks SET title = $1, due_date = $2, time = $3, updated_at = $4 WHERE id = $5 AND user_id = $6',
    [fields.title, fields.dueDate, fields.time, nowIso(), taskId, userId],
  );
}

/** Deletes the task only if it is still open (the user may have completed it meanwhile). */
export async function deleteOpenTask(userId: string, taskId: string): Promise<boolean> {
  const deleted = await writeTasks(
    userId,
    'DELETE FROM tasks WHERE id = $1 AND user_id = $2 AND (completed IS NULL OR completed = FALSE)',
    [taskId, userId],
  );
  return deleted > 0;
}

/**
 * Removes the tasks that only mirror a Google event and are still open (the
 * user turned the import off or disconnected). Completed ones stay as history.
 * Returns how many were removed.
 */
export async function deleteOpenImportedTasks(userId: string): Promise<number> {
  return writeTasks(
    userId,
    `DELETE FROM tasks
     WHERE user_id = $1
       AND (completed IS NULL OR completed = FALSE)
       AND id IN (
         SELECT task_id FROM google_calendar_links
         WHERE user_id = $2 AND direction = 'import' AND removed_at IS NULL
       )`,
    [userId, userId],
  );
}

/**
 * Removes the open mirrors and their links. Completed tasks and tasks the user
 * deleted keep their links, so turning the import on again (or connecting the
 * calendar again) brings back neither a duplicate nor a deleted task.
 */
export async function removeOpenImportedTasksKeepingHistory(userId: string): Promise<number> {
  await tombstoneImportLinksWithoutTask(userId);
  const removed = await deleteOpenImportedTasks(userId);
  await deleteImportLinksWithoutTask(userId);
  return removed;
}
