/**
 * Google Calendar persistence: the user's connection (tokens encrypted at
 * rest), the event <-> task links, and the few task reads/writes the sync
 * needs. Queries are written with `$n` placeholders and run on both drivers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import type { Database } from 'sqlite';
import { serializeSqliteWrite, withSqliteTransaction } from '../../database/sqliteWrites';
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
  const sql = 'SELECT user_id FROM google_calendar_connections WHERE user_id = $1 ORDER BY connection_id FOR UPDATE';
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

  return withSqliteTransaction(sqlite => {
    tx.sqlite = sqlite;
    return transaction.run(tx, work);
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
  connection_id: string;
  google_subject: string | null;
  user_id: string;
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
  id: string;
  subject: string | null;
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
  id: row.connection_id,
  subject: row.google_subject,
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

export async function listConnections(userId: string, id?: string): Promise<CalendarConnection[]> {
  const rows = await many<ConnectionRow>(
    `SELECT c.user_id, c.connection_id, c.google_email, c.google_subject, c.import_events, c.export_tasks,
       c.connected_at, c.needs_reconnect, c.last_synced_at, c.last_sync_error, q.retry_at, q.attempts, i.due_at AS import_retry_at FROM google_calendar_connections c
     LEFT JOIN google_calendar_quota q ON q.user_id = c.user_id AND q.connection_id = c.connection_id AND q.connected_at = c.connected_at
     LEFT JOIN google_calendar_imports i ON i.user_id = c.user_id AND i.connection_id = c.connection_id
       AND i.connected_at = c.connected_at AND i.attempts > 0
     WHERE c.user_id = $1 ${id === undefined ? '' : 'AND c.connection_id = $2'}
     ORDER BY c.connected_at, c.connection_id`, id === undefined ? [userId] : [userId, id],
  );
  return rows.map(toConnection);
}

// Unaddressed legacy requests are safe only with exactly one connection.
export async function getConnection(userId: string, id?: string): Promise<CalendarConnection | null> {
  const matches = await listConnections(userId, id);
  return matches.length === 1 ? matches[0] : null;
}

function tokenContext(userId: string, id: string): string {
  return id === 'legacy' ? userId : JSON.stringify([userId, id]);
}

export async function getCalendarGrant(userId: string, id?: string): Promise<(CalendarTokens & { connectedAt: string }) | null> {
  const rows = await many<{
    connection_id: string; connected_at: string; access_token: string; refresh_token: string;
  }>(
    `SELECT connection_id, access_token, refresh_token, connected_at FROM google_calendar_connections
     WHERE user_id = $1 ${id === undefined ? '' : 'AND connection_id = $2'}`,
    id === undefined ? [userId] : [userId, id],
  );
  if (rows.length !== 1) return null;
  const [row] = rows;
  const context = tokenContext(userId, row.connection_id);
  const accessToken = decryptCalendarToken(row.access_token, context);
  const refreshToken = decryptCalendarToken(row.refresh_token, context);
  if (!accessToken || !refreshToken) return null;
  return { accessToken, refreshToken, connectedAt: row.connected_at };
}

export async function getConnectionTokens(userId: string, id?: string): Promise<CalendarTokens | null> {
  const grant = await getCalendarGrant(userId, id);
  return grant && { accessToken: grant.accessToken, refreshToken: grant.refreshToken };
}

// Recover a detached namespace without keeping tokens or the email after disconnect.
const accountKey = (userId: string, subject: string | null, email: string | null) =>
  createHash('sha256').update(JSON.stringify([userId, subject, subject ? null : email?.trim().toLowerCase()])).digest('hex');

export class CalendarConnectionChanged extends Error {}

// Only a signed-in user can decide which verified Google identity owns an
// unidentified legacy connection. A version is valid for one state only.
export class CalendarRecoveryRequired extends Error {
  constructor(readonly version: string) {
    super('Calendar recovery requires confirmation');
  }
}

interface CalendarRecovery {
  version: string;
  choice: 'recover' | 'separate';
}

/** Reauthorize the same Google identity or append a new primary calendar. */
export async function saveConnection(
  userId: string,
  tokens: CalendarTokens,
  email: string | null,
  capture?: (connectedAt: string, id: string) => Promise<void>,
  subject: string | null = null,
  target?: { id: string; connectedAt: string },
  recovery?: CalendarRecovery,
): Promise<string> {
  return calendarTransaction(userId, async () => {
    const accounts = await listConnections(userId);
    const normalized = email?.trim().toLowerCase();
    let previous = accounts.find(c => subject && c.subject === subject)
      ?? accounts.find(c => !c.subject && normalized && c.email?.trim().toLowerCase() === normalized);
    type History = { connection_id: string; connected_at: string };
    let history = !previous && normalized ? await one<History>(
      `SELECT connection_id, connected_at FROM google_calendar_history WHERE user_id = $1 AND account_key IN ($2, $3)`,
      [userId, accountKey(userId, subject, email), accountKey(userId, null, email)],
    ) : null;
    if (previous || history) {
      // A known identity must never be repurposed for a different connection.
      if (recovery) throw new CalendarConnectionChanged();
    } else {
      const legacy = accounts.find(c => c.id === 'legacy' && !c.subject && !c.email?.trim());
      if (target && (!legacy || target.id !== legacy.id || target.connectedAt !== legacy.connectedAt)) {
        throw new CalendarConnectionChanged();
      }
      const detached = legacy ? null : await one<History>(
        `SELECT connection_id, connected_at FROM google_calendar_history
         WHERE user_id = $1 AND account_key = 'unidentified' AND connection_id = 'legacy'`, [userId],
      );
      const version = legacy ? 'active:' + legacy.connectedAt : detached ? 'detached:' + detached.connected_at : null;
      if (version && !recovery) throw new CalendarRecoveryRequired(version);
      if (recovery) {
        if (!subject || !normalized || version !== recovery.version) throw new CalendarConnectionChanged();
        if (recovery.choice === 'recover') {
          previous = legacy;
          history = detached;
        }
      }
    }
    if (target && (previous?.id !== target.id || previous.connectedAt !== target.connectedAt)) {
      throw new CalendarConnectionChanged();
    }
    if (previous) await capture?.(previous.connectedAt, previous.id);
    const id = previous?.id ?? history?.connection_id ?? randomUUID();
    if (!previous && accounts.some(c => c.id === id)) throw new CalendarConnectionChanged();
    const context = tokenContext(userId, id);
    const previousMs = Date.parse(previous?.connectedAt ?? history?.connected_at ?? '') || 0;
    const now = new Date(Math.max(Date.now(), previousMs + 1)).toISOString();
    await exec(
      `INSERT INTO google_calendar_connections
         (user_id, connection_id, google_subject, access_token, refresh_token, google_email, export_tasks, connected_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, connection_id) DO UPDATE SET
         google_subject = excluded.google_subject, access_token = excluded.access_token,
         refresh_token = excluded.refresh_token, google_email = excluded.google_email,
         needs_reconnect = FALSE, last_synced_at = NULL, last_sync_error = NULL,
         connected_at = excluded.connected_at, updated_at = excluded.updated_at`,
      [userId, id, subject, encryptCalendarToken(tokens.accessToken, context),
        encryptCalendarToken(tokens.refreshToken, context), email, accounts.length === 0, now, now],
    );
    await clearImportState(userId, id);
    await exec('DELETE FROM google_calendar_quota WHERE user_id = $1 AND connection_id = $2', [userId, id]);
    await exec('DELETE FROM google_calendar_history WHERE user_id = $1 AND connection_id = $2', [userId, id]);
    return id;
  }, 'afterCommit');
}

export async function saveRefreshedTokens(
  userId: string, connectedAt: string, tokens: CalendarTokens, connectionId?: string,
): Promise<void> {
  const id = connectionId ?? (await getConnection(userId))?.id;
  if (!id) return;
  const context = tokenContext(userId, id);
  await exec(
    `UPDATE google_calendar_connections SET access_token = $1, refresh_token = $2, updated_at = $3
     WHERE user_id = $4 AND connected_at = $5 AND connection_id = $6`,
    [encryptCalendarToken(tokens.accessToken, context), encryptCalendarToken(tokens.refreshToken, context),
      nowIso(), userId, connectedAt, id],
  );
}

export async function saveSettings(
  userId: string,
  settings: { importEvents?: boolean; exportTasks?: boolean },
  expected?: CalendarConnection,
): Promise<void> {
  if (!transaction.getStore()) return calendarTransaction(userId, () => saveSettings(userId, settings, expected));
  const current = await getConnection(userId, expected?.id);
  if (!current || (expected && current.connectedAt !== expected.connectedAt)) throw new CalendarConnectionChanged();
  if (settings.exportTasks) {
    await exec(`UPDATE google_calendar_connections SET export_tasks = FALSE
      WHERE user_id = $1 AND connection_id <> $2 AND COALESCE(export_tasks, TRUE) = TRUE`, [userId, current.id]);
  }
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
  values.push(nowIso(), userId, current.id);
  await exec(
    `UPDATE google_calendar_connections
     SET ${columns.join(', ')}, updated_at = $${values.length - 2}
     WHERE user_id = $${values.length - 1} AND connection_id = $${values.length}`,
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
      'UPDATE google_calendar_connections SET last_sync_error = $1, updated_at = $2 WHERE user_id = $3 AND connected_at = $4 AND connection_id = $5 AND COALESCE(needs_reconnect, FALSE) = FALSE',
      [error, now, userId, connectedAt, connection.id],
    );
    return;
  }
  await exec(
    `UPDATE google_calendar_connections
     SET last_synced_at = $1, last_sync_error = $2, updated_at = $3
     WHERE user_id = $4 AND connected_at = $5 AND connection_id = $6 AND COALESCE(needs_reconnect, FALSE) = FALSE`,
    [now, error, now, userId, connectedAt, connection.id],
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
    const current = await getConnection(userId, connection.id);
    if (current?.connectedAt !== connectedAt) return;
    const deadline = Math.max(current.quotaRetryAt, retryDeadline(current.quotaAttempts));
    await exec(
      `INSERT INTO google_calendar_quota (user_id, connected_at, retry_at, attempts, connection_id)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, connection_id) DO UPDATE SET
         connected_at = excluded.connected_at, retry_at = excluded.retry_at, attempts = excluded.attempts`,
      [userId, connectedAt, deadline, current.quotaAttempts + 1, connection.id],
    );
    return deadline;
  });
}

export async function clearExpiredQuota(connection: CalendarConnection): Promise<void> {
  if (!connection.quotaAttempts) return;
  // A concurrent failure can extend the deadline while this run is finishing.
  await exec(
    'DELETE FROM google_calendar_quota WHERE user_id = $1 AND connected_at = $2 AND retry_at = $3 AND retry_at <= $4 AND connection_id = $5',
    [connection.userId, connection.connectedAt, connection.quotaRetryAt, Date.now(), connection.id],
  );
}

export async function markNeedsReconnect(connection: CalendarConnection): Promise<boolean> {
  const { userId, connectedAt } = connection;
  return calendarTransaction(userId, async () => {
    const matched = await exec(
      `UPDATE google_calendar_connections
       SET needs_reconnect = TRUE, last_sync_error = $1, updated_at = $2
       WHERE user_id = $3 AND connected_at = $4 AND connection_id = $5`,
      ['reauth_required', nowIso(), userId, connectedAt, connection.id],
    );
    if (matched) await clearImportState(userId, connection.id);
    return Boolean(matched);
  });
}

// SQLite may be running without FK enforcement.
export async function clearImportState(userId: string, id: string): Promise<void> {
  for (const table of ['channels', 'import_pages', 'imports']) {
    await exec(`DELETE FROM google_calendar_${table} WHERE user_id = $1 AND connection_id = $2`, [userId, id]);
  }
}

export async function deleteConnection(
  userId: string, expectedGrant?: string, capture?: (connectedAt: string, id: string) => Promise<void>, id?: string,
): Promise<number | null> {
  return calendarTransaction(userId, async () => {
    const current = await getConnection(userId, id);
    if (!current) return expectedGrant ? null : 0;
    if (expectedGrant && current.connectedAt !== expectedGrant) return null;
    await capture?.(current.connectedAt, current.id);
    await clearImportState(userId, current.id);
    const removed = await removeOpenImportedTasksKeepingHistory(userId, current.id);
    // Never hand an existing export to a different account, even after disconnect.
    const key = current.email?.trim() || current.subject
      ? accountKey(userId, current.subject, current.email)
      : current.id === 'legacy' ? 'unidentified' : null;
    if (key) {
      await exec(`INSERT INTO google_calendar_history (user_id, account_key, connection_id, connected_at)
        VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, account_key) DO UPDATE SET
          connection_id = excluded.connection_id, connected_at = excluded.connected_at`,
        [userId, key, current.id, current.connectedAt]);
    }
    await exec('DELETE FROM google_calendar_quota WHERE user_id = $1 AND connection_id = $2', [userId, current.id]);
    await exec('DELETE FROM google_calendar_connections WHERE user_id = $1 AND connection_id = $2', [userId, current.id]);
    return removed;
  }, 'afterCommit');
}

export interface CalendarJob { userId: string; connectionId: string }

export async function listSyncableConnections(): Promise<CalendarJob[]> {
  const rows = await many<{ user_id: string; connection_id: string }>(
    `SELECT user_id, connection_id FROM google_calendar_connections
     WHERE needs_reconnect IS NULL OR needs_reconnect = FALSE ORDER BY last_synced_at`, [],
  );
  return rows.map(row => ({ userId: row.user_id, connectionId: row.connection_id }));
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

export type LinkDirection = 'import' | 'export';

export interface CalendarLink {
  connection_id: string;
  id: string;
  user_id: string;
  task_id: string;
  event_id: string;
  direction: LinkDirection;
  fingerprint: string | null;
  export_state: 'deleting' | 'removed' | 'reinserting' | 'conflict' | 'verifying' | 'restoring' | null;
  restore_etag: string | null;
  event_date: string | null;
  removed_at: string | null;
}

export async function listLinks(userId: string, id?: string): Promise<CalendarLink[]> {
  return many<CalendarLink>(
    `SELECT id, user_id, connection_id, task_id, event_id, direction, fingerprint, export_state, restore_etag, event_date, removed_at
     FROM google_calendar_links WHERE user_id = $1 ${id === undefined ? '' : 'AND connection_id = $2'}`,
    id === undefined ? [userId] : [userId, id],
  );
}

/**
 * Reserves the event <-> task pair before either side is written. False when
 * the event already has a link (another sync got there first): the caller
 * must not create anything.
 */
export async function claimLink(link: {
  connectionId: string;
  userId: string;
  taskId: string;
  eventId: string;
  direction: LinkDirection;
  fingerprint: string | null;
  eventDate: string | null;
  exportState?: CalendarLink['export_state'];
}): Promise<string | null> {
  const id = randomUUID();
  const now = nowIso();
  const inserted = await exec(
    `INSERT INTO google_calendar_links
       (id, user_id, task_id, event_id, direction, fingerprint, event_date, removed_at, created_at, updated_at, connection_id, export_state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9, $10, $11)
     ON CONFLICT DO NOTHING`,
    [id, link.userId, link.taskId, link.eventId, link.direction, link.fingerprint, link.eventDate, now, now, link.connectionId, link.exportState ?? null],
  );
  return inserted > 0 ? id : null;
}

export async function updateLink(
  userId: string,
  id: string,
  values: {
    fingerprint: string | null; eventDate: string | null;
    exportState?: CalendarLink['export_state']; restoreEtag?: string | null;
  },
): Promise<void> {
  await exec(
    `UPDATE google_calendar_links SET fingerprint = $1, event_date = $2, updated_at = $3, export_state = $4, restore_etag = $5
     WHERE id = $6 AND user_id = $7`,
    [values.fingerprint, values.eventDate, nowIso(), values.exportState ?? null, values.restoreEtag ?? null, id, userId],
  );
}

/** One side was deleted by the user: keep the link so the pair isn't recreated. */
export async function tombstoneLink(userId: string, id: string): Promise<void> {
  const now = nowIso();
  await exec(
    'UPDATE google_calendar_links SET removed_at = $1, updated_at = $2, export_state = NULL, restore_etag = NULL WHERE id = $3 AND user_id = $4',
    [now, now, id, userId],
  );
}

// Storage only. An undo received in time can wait behind a Calendar write.
// The receipt and any Google deletion discovered later must survive that wait.
export const RECEIPT_CLEANUP_GRACE_MS = 10 * 60_000;

// Both cleanup queries pass the storage cutoff as their third parameter.
const noPendingUndo = `NOT EXISTS (SELECT 1 FROM task_undo_receipts r
  WHERE r.user_id = google_calendar_links.user_id AND r.task_id = google_calendar_links.task_id
    AND r.expires_at > $3)`;

export async function pruneDeletedExports(userId: string, connectionId: string): Promise<void> {
  await exec(
    `DELETE FROM google_calendar_links
     WHERE user_id = $1 AND connection_id = $2 AND direction = 'export'
       AND (removed_at IS NOT NULL OR export_state = 'removed')
       AND NOT EXISTS (SELECT 1 FROM tasks t
         WHERE t.user_id = google_calendar_links.user_id AND t.id = google_calendar_links.task_id)
       AND ${noPendingUndo}`,
    [userId, connectionId, Date.now() - RECEIPT_CLEANUP_GRACE_MS],
  );
}

export async function deleteLink(userId: string, id: string): Promise<void> {
  await exec('DELETE FROM google_calendar_links WHERE id = $1 AND user_id = $2', [id, userId]);
}

export async function deleteLinks(userId: string, id: string, direction?: LinkDirection): Promise<void> {
  await exec(`DELETE FROM google_calendar_links WHERE user_id = $1 AND connection_id = $2
    ${direction ? 'AND direction = $3' : ''}`, direction ? [userId, id, direction] : [userId, id]);
}

/**
 * Import links whose task is already gone were left by the user deleting that
 * task in Jarvi: mark them, so the event never comes back as a task.
 */
export async function tombstoneImportLinksWithoutTask(userId: string, id: string): Promise<void> {
  const now = nowIso();
  await exec(
    `UPDATE google_calendar_links SET removed_at = $1, updated_at = $2
     WHERE user_id = $3 AND direction = 'import' AND removed_at IS NULL
       AND task_id NOT IN (SELECT id FROM tasks WHERE user_id = $4) AND connection_id = $5`,
    [now, now, userId, userId, id],
  );
}

/**
 * Forgets the import links of the tasks the sync itself just removed (open
 * mirrors), so those events come back if the import is turned on again. The
 * links of completed tasks and of tasks the user deleted stay.
 */
export async function deleteImportLinksWithoutTask(userId: string, id: string): Promise<void> {
  await exec(
    `DELETE FROM google_calendar_links
     WHERE user_id = $1 AND direction = 'import' AND removed_at IS NULL
       AND task_id NOT IN (SELECT id FROM tasks WHERE user_id = $2) AND connection_id = $3`,
    [userId, userId, id],
  );
}

/** Import links of days long gone: nothing can recreate those events' tasks any more. */
export async function deleteImportLinksBefore(userId: string, id: string, date: string): Promise<void> {
  // Retention is part of the listing. Only deletion of still-active links
  // by legacy cleanup should invalidate the cursor.
  await exec(
    `UPDATE google_calendar_links SET removed_at = $1
     WHERE user_id = $2 AND direction = 'import' AND event_date < $3 AND removed_at IS NULL AND connection_id = $4`,
    [nowIso(), userId, date, id],
  );
  await exec(
    `DELETE FROM google_calendar_links
     WHERE user_id = $1 AND connection_id = $2 AND direction = 'import'
       AND ${noPendingUndo} AND event_date < $4`,
    [userId, id, Date.now() - RECEIPT_CLEANUP_GRACE_MS, date],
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
export async function listLinkedTasks(userId: string, id: string): Promise<SyncTaskRow[]> {
  return many<SyncTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks
     WHERE user_id = $1
       AND id IN (SELECT task_id FROM google_calendar_links WHERE user_id = $2 AND connection_id = $3)`,
    [userId, userId, id],
  );
}

/** Tasks with a day and a time: the ones that can sit on a calendar. */
export async function listTimedTasks(userId: string, id: string): Promise<SyncTaskRow[]> {
  return many<SyncTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks
     WHERE user_id = $1 AND due_date IS NOT NULL AND time IS NOT NULL AND time <> '' AND calendar_export = TRUE
       AND NOT EXISTS (SELECT 1 FROM google_calendar_links l WHERE l.user_id = tasks.user_id
         AND l.task_id = tasks.id AND (l.direction = 'import' OR l.connection_id <> $2))`,
    [userId, id],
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
export async function deleteOpenImportedTasks(userId: string, id: string): Promise<number> {
  return writeTasks(
    userId,
    `DELETE FROM tasks
     WHERE user_id = $1
       AND (completed IS NULL OR completed = FALSE)
       AND id IN (
         SELECT task_id FROM google_calendar_links
         WHERE user_id = $2 AND direction = 'import' AND removed_at IS NULL AND connection_id = $3
       )`,
    [userId, userId, id],
  );
}

/**
 * Removes the open mirrors and their links. Completed tasks and tasks the user
 * deleted keep their links, so turning the import on again (or connecting the
 * calendar again) brings back neither a duplicate nor a deleted task.
 */
export async function removeOpenImportedTasksKeepingHistory(userId: string, id: string): Promise<number> {
  await tombstoneImportLinksWithoutTask(userId, id);
  const removed = await deleteOpenImportedTasks(userId, id);
  await deleteImportLinksWithoutTask(userId, id);
  return removed;
}
