import { randomUUID } from 'node:crypto';
import { open } from 'sqlite';
import { getDatabase, getPool, isPostgreSQL } from '../../database';
import { computeNotePreview } from '../noteService';

const VERSION_LIMIT = 20;

// An assistant never sees notes shared in either direction. Repeat the check on
// the UPDATE itself: a note may have been shared since the initial read.
const unshared = `NOT EXISTS (
  SELECT 1 FROM note_shares s WHERE s.note_id = n.id
)`;

const privateNote = `n.user_id = $1 AND ${unshared}`;

// In this module parameters always occur once, in order.
const sqlite = (sql: string) => sql.replace(/\$\d+/g, '?');

async function rows<T>(sql: string, args: unknown[]): Promise<T[]> {
  if (isPostgreSQL()) return (await getPool().query(sql, args)).rows as T[];
  return getDatabase().all<T[]>(sqlite(sql), args);
}

interface NoteRow {
  id: string;
  title: string;
  content: string;
  category: string | null;
  note_date: string | null;
  version: string;
  pinned_at: string | Date | null;
}

const columns = `n.id, n.title, n.category, n.note_date, CAST(n.updated_at AS TEXT) AS version, p.pinned_at`;
const fromNotes = `FROM notes n LEFT JOIN note_pins p ON p.note_id = n.id AND p.user_id = n.user_id
  WHERE ${privateNote}`;

// Read a bounded batch. Cached app previews can include a summary or raw
// data from a malformed legacy document, so never expose them through MCP.
export async function noteBatch(userId: string, offset: number, limit: number) {
  return rows<NoteRow>(
    `SELECT ${columns}, n.content ${fromNotes}
       ORDER BY CASE WHEN p.pinned_at IS NULL THEN 1 ELSE 0 END, p.pinned_at DESC,
                n.updated_at DESC, n.id ASC
       LIMIT $2 OFFSET $3`,
    [userId, limit, offset],
  );
}

export async function privateDocument(userId: string, noteId: string) {
  const [row] = await rows<NoteRow & { summary: string | null; summary_brief: string | null }>(
    `SELECT ${columns}, n.content, n.summary, n.summary_brief ${fromNotes} AND n.id = $2`,
    [userId, noteId],
  );
  return row;
}

export async function isPrivateNote(userId: string, noteId: string) {
  return (await rows(`SELECT 1 FROM notes n WHERE ${privateNote} AND n.id = $2`, [userId, noteId])).length > 0;
}

export async function versions(userId: string, noteId: string) {
  return rows<{ version_id: string; title: string; created_at: string }>(
    `SELECT v.id AS version_id, v.title, v.created_at
       FROM note_mcp_versions v JOIN notes n ON n.id = v.note_id AND n.user_id = v.user_id
      WHERE ${privateNote} AND n.id = $2 ORDER BY v.created_at DESC, v.id DESC`,
    [userId, noteId],
  );
}

export async function versionById(userId: string, noteId: string, versionId: string) {
  const [row] = await rows<{ title: string; content: string; created_at: string }>(
    `SELECT v.title, v.content, v.created_at
       FROM note_mcp_versions v JOIN notes n ON n.id = v.note_id AND n.user_id = v.user_id
      WHERE ${privateNote} AND n.id = $2 AND v.id = $3`,
    [userId, noteId, versionId],
  );
  return row;
}

type Write = (sql: string, params: unknown[]) => Promise<number>;

// A dedicated connection keeps unrelated SQLite writes out of this transaction.
// SQLite's shared in-memory database reports SQLITE_LOCKED instead of waiting
// when two writers use BEGIN IMMEDIATE, so serialize these short transactions.
let sqliteQueue = Promise.resolve();

async function atomic<T>(work: (write: Write) => Promise<T>): Promise<T> {
  if (isPostgreSQL()) {
    const db = await getPool().connect();
    try {
      await db.query('BEGIN');
      const result = await work(async (sql, args) => (await db.query(sql, args)).rowCount ?? 0);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }
  const pending = sqliteQueue.then(async () => {
    const db = await open(getDatabase().config);
    try {
      await db.exec('BEGIN IMMEDIATE');
      const result = await work(async (sql, args) => (await db.run(sqlite(sql), args)).changes ?? 0);
      await db.exec('COMMIT');
      return result;
    } catch (error) {
      await db.exec('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      await db.close();
    }
  });
  sqliteQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

// Compare, edit, snapshot and prune as one operation. A stale edit cannot
// introduce a version, and a failed snapshot cannot leave the note changed.
export async function saveVersionedNote(
  userId: string,
  current: Awaited<ReturnType<typeof privateDocument>>,
  previousText: string,
  title: string,
  content: string,
  updatedAt: string,
) {
  const versionId = randomUUID();
  const preview = computeNotePreview(content, current.summary, current.summary_brief);
  return atomic(async (write) => {
    // Keep the exact stored timestamp for the comparison, including any PG
    // microseconds or legacy SQLite space-separated timestamps.
    const changed = await write(
      `UPDATE notes AS n SET title = $1, content = $2, preview = $3, updated_at = $4
        WHERE n.user_id = $5 AND ${unshared} AND n.id = $6 AND n.updated_at = $7`,
      [title, content, preview, updatedAt, userId, current.id, current.version],
    );
    if (!changed) return null;
    await write(
      `INSERT INTO note_mcp_versions (id, note_id, user_id, title, content, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [versionId, current.id, userId, current.title, previousText, updatedAt],
    );
    await write(
      `DELETE FROM note_mcp_versions WHERE note_id = $1 AND id NOT IN (
         SELECT id FROM note_mcp_versions WHERE note_id = $2 ORDER BY created_at DESC, id DESC LIMIT ${VERSION_LIMIT}
       )`,
      [current.id, current.id],
    );
    return { id: current.id, title, updated_at: updatedAt, previous_version_id: versionId };
  });
}

// A previously shared note can still carry links to another user's tasks.
// Do not reveal historical link ids or wording unless the task is accessible.
export async function ownedTaskIds(userId: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const placeholders = ids.map((_, index) => '$' + (index + 2)).join(', ');
  const owned = await rows<{ id: string }>(
    `SELECT id FROM tasks WHERE user_id = $1 AND id IN (${placeholders})`,
    [userId, ...ids],
  );
  return new Set(owned.map((row) => row.id));
}
