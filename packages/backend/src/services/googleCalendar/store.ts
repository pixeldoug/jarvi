/**
 * Google Calendar persistence: the user's connection (tokens encrypted at
 * rest), the event <-> task links, and the few task reads/writes the sync
 * needs. Queries are written with `$n` placeholders and run on both drivers.
 */
import { randomUUID } from 'node:crypto';
import { getDatabase, getPool, isPostgreSQL } from '../../database';
import { decryptCalendarToken, encryptCalendarToken } from './oauth';
import type { ImportedTaskFields } from './mapping';

// ---------------------------------------------------------------------------
// Driver helpers
// ---------------------------------------------------------------------------

const sql = (text: string): string => (isPostgreSQL() ? text : text.replace(/\$\d+/g, '?'));

async function one<T>(text: string, params: unknown[]): Promise<T | null> {
  if (isPostgreSQL()) {
    const result = await getPool().query(text, params);
    return (result.rows[0] as T) ?? null;
  }
  return (await getDatabase().get<T>(sql(text), params)) ?? null;
}

async function many<T>(text: string, params: unknown[]): Promise<T[]> {
  if (isPostgreSQL()) {
    const result = await getPool().query(text, params);
    return result.rows as T[];
  }
  return (await getDatabase().all<T[]>(sql(text), params)) ?? [];
}

/** Runs a write and returns how many rows it touched. */
async function exec(text: string, params: unknown[]): Promise<number> {
  if (isPostgreSQL()) {
    const result = await getPool().query(text, params);
    return result.rowCount ?? 0;
  }
  const result = await getDatabase().run(sql(text), params);
  return result.changes ?? 0;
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
});

export async function getConnection(userId: string): Promise<CalendarConnection | null> {
  const row = await one<ConnectionRow>('SELECT * FROM google_calendar_connections WHERE user_id = $1', [userId]);
  return row ? toConnection(row) : null;
}

/** Null when there is no connection or its tokens can't be read (key changed). */
export async function getConnectionTokens(userId: string): Promise<CalendarTokens | null> {
  const row = await one<Pick<ConnectionRow, 'access_token' | 'refresh_token'>>(
    'SELECT access_token, refresh_token FROM google_calendar_connections WHERE user_id = $1',
    [userId],
  );
  if (!row) return null;
  const accessToken = decryptCalendarToken(row.access_token, userId);
  const refreshToken = decryptCalendarToken(row.refresh_token, userId);
  if (!accessToken || !refreshToken) return null;
  return { accessToken, refreshToken };
}

/** Creates the connection, or replaces the tokens of an existing one (its two switches are kept). */
export async function saveConnection(
  userId: string,
  tokens: CalendarTokens,
  email: string | null,
): Promise<void> {
  const now = nowIso();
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
       last_sync_error = NULL,
       connected_at = excluded.connected_at,
       updated_at = excluded.updated_at`,
    [userId, encryptCalendarToken(tokens.accessToken, userId), encryptCalendarToken(tokens.refreshToken, userId), email, now, now],
  );
}

/** Google rotated the access token (and sometimes the refresh token). */
export async function saveRefreshedTokens(userId: string, tokens: CalendarTokens): Promise<void> {
  await exec(
    `UPDATE google_calendar_connections
     SET access_token = $1, refresh_token = $2, updated_at = $3
     WHERE user_id = $4`,
    [encryptCalendarToken(tokens.accessToken, userId), encryptCalendarToken(tokens.refreshToken, userId), nowIso(), userId],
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
 * `last_synced_at`, the time the throttles compare against: an export-only
 * run right after a task write must not make the next full sync look recent.
 */
export async function markSynced(
  userId: string,
  error: string | null,
  fullRun = true,
  at: Date = new Date(),
): Promise<void> {
  const now = at.toISOString();
  if (!fullRun) {
    await exec(
      'UPDATE google_calendar_connections SET last_sync_error = $1, updated_at = $2 WHERE user_id = $3',
      [error, now, userId],
    );
    return;
  }
  await exec(
    `UPDATE google_calendar_connections
     SET last_synced_at = $1, last_sync_error = $2, updated_at = $3
     WHERE user_id = $4`,
    [now, error, now, userId],
  );
}

export async function markNeedsReconnect(userId: string): Promise<void> {
  await exec(
    `UPDATE google_calendar_connections
     SET needs_reconnect = TRUE, last_sync_error = $1, updated_at = $2
     WHERE user_id = $3`,
    ['reauth_required', nowIso(), userId],
  );
}

export async function deleteConnection(userId: string): Promise<void> {
  await exec('DELETE FROM google_calendar_connections WHERE user_id = $1', [userId]);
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
  await exec(
    `DELETE FROM google_calendar_links
     WHERE user_id = $1 AND direction = 'import' AND event_date IS NOT NULL AND event_date < $2`,
    [userId, date],
  );
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** `tasks.source` of a task that mirrors a Google event. */
export const GOOGLE_CALENDAR_TASK_SOURCE = 'google_calendar';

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
  await exec(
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
  await exec(
    'UPDATE tasks SET title = $1, due_date = $2, time = $3, updated_at = $4 WHERE id = $5 AND user_id = $6',
    [fields.title, fields.dueDate, fields.time, nowIso(), taskId, userId],
  );
}

/** Deletes the task only if it is still open (the user may have completed it meanwhile). */
export async function deleteOpenTask(userId: string, taskId: string): Promise<boolean> {
  const deleted = await exec(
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
  return exec(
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
