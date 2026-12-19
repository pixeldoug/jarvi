import { randomUUID } from 'node:crypto';
import { getDatabase, getPool, isPostgreSQL } from '../../database';
import { computeNotePreview } from '../noteService';
import { atomic, sqlite, type Rows } from '../../database/atomic';

const VERSION_LIMIT = 20;

// An assistant never sees notes shared in either direction. Repeat the check on
// the UPDATE itself: a note may have been shared since the initial read.
const unshared = `NOT EXISTS (
  SELECT 1 FROM note_shares s WHERE s.note_id = n.id
)`;

const privateNote = `n.user_id = $1 AND ${unshared}`;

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
  // Select the page by id first. Sorting the potentially 10 MB bodies of
  // every skipped note on each batch makes later pages expensive on SQLite.
  const order = 'ORDER BY p.pinned_at DESC NULLS LAST, n.updated_at DESC, n.id ASC';
  return rows<NoteRow>(
    `WITH batch AS (
       SELECT n.id, p.pinned_at ${fromNotes} ${order} LIMIT $2 OFFSET $3
     )
     SELECT ${columns}, n.content FROM batch p JOIN notes n ON n.id = p.id ${order}`,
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

// Step selection doesn't need the body or any files stored in it.
export async function privateSummary(userId: string, noteId: string, read: Rows = rows) {
  const [row] = await read<{ summary: string | null }>(
    `SELECT n.summary FROM notes n WHERE ${privateNote} AND n.id = $2`, [userId, noteId],
  );
  return row;
}

export async function isPrivateNote(userId: string, noteId: string) {
  return (await rows(`SELECT 1 FROM notes n WHERE ${privateNote} AND n.id = $2`, [userId, noteId])).length > 0;
}

// A share acquires a foreign-key lock. A plain UPDATE of the content does
// not conflict with that lock in PostgreSQL. Lock first, then check privacy
// in a separate statement so it sees a share committed while we waited.
// SQLite already holds a write lock from BEGIN IMMEDIATE.
export async function lockNote(read: Rows, userId: string, noteId: string) {
  if (isPostgreSQL()) {
    await read('SELECT id FROM notes WHERE user_id = $1 AND id = $2 FOR UPDATE', [userId, noteId]);
  }
}

export async function pinPrivateNote(userId: string, noteId: string, pinned: boolean) {
  return atomic(async (write, read) => {
    await lockNote(read, userId, noteId);
    const [note] = await read(
      `SELECT n.id FROM notes n WHERE ${privateNote} AND n.id = $2`,
      [userId, noteId],
    );
    if (!note) return undefined;
    if (!pinned) {
      await write('DELETE FROM note_pins WHERE user_id = $1 AND note_id = $2', [userId, noteId]);
      return null;
    }
    await write(
      'INSERT INTO note_pins (user_id, note_id, pinned_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [userId, noteId, new Date().toISOString()],
    );
    const [pin] = await read<{ pinned_at: Date | string }>(
      'SELECT pinned_at FROM note_pins WHERE user_id = $1 AND note_id = $2', [userId, noteId],
    );
    return new Date(pin.pinned_at).toISOString();
  });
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
  return atomic(async (write, read) => {
    await lockNote(read, userId, current.id);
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
