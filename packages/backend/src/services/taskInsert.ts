/**
 * Task insert shared by the surfaces that create tasks outside the web form:
 * the MCP `create_task` tool and Notas ("Próximos passos" → tasks). One path
 * for the row, the `task_created` telemetry and the socket event, so they
 * can't drift between surfaces.
 *
 * Callers validate and normalize the fields first (capitalized title,
 * category resolved against the user's categories, YYYY-MM-DD due date, ...):
 * this only writes them.
 */

import { v4 as uuidv4 } from 'uuid';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { atomic } from '../database/atomic';
import { getIO, hasIO } from '../utils/ioManager';
import { recordTaskCreated } from './taskTelemetry';
import { requestCalendarExport } from './googleCalendar/sync';

/** `tasks.source` (and the telemetry `source`) of the inserted row. */
export type InsertedTaskSource = 'mcp' | 'notes';

export interface InsertTaskFields {
  title: string;
  description: string | null;
  priority: string | null;
  category: string | null;
  /** YYYY-MM-DD */
  dueDate: string | null;
  /** HH:MM */
  time: string | null;
}

/** Used for next steps only: the note, links and tasks commit together. */
export interface NoteTaskTransaction {
  write: (sql: string, args: unknown[]) => Promise<number>;
  afterCommit: (action: () => void) => void;
}

export interface InsertTaskOptions {
  transaction?: NoteTaskTransaction;
  source: InsertedTaskSource;
  /** For unconfirmed MCP creates. Notes already claim each next step by id. */
  checkPendingDuplicate?: boolean;
  /** Notas: the note the task came from (`tasks.source_note_id`). */
  sourceNoteId?: string | null;
  /** Used to exclude evaluation accounts; read from `users` when omitted. */
  email?: string;
  /**
   * `false` when inserting a batch: the caller emits `task:created` once,
   * after the last row, instead of one event per task.
   */
  notify?: boolean;
  /**
   * Notas: the id reserved for the task before inserting it (a next step's
   * link is claimed first, so "Criar tarefas" stays idempotent). New uuid
   * when omitted.
   */
  id?: string;
}

/** Tells the user's open web tabs to refetch their tasks. */
export function emitTaskEvent(
  userId: string,
  event: 'task:created' | 'task:changed',
  source: InsertedTaskSource,
): void {
  // Google Calendar: tasks written by MCP or Notas reach the calendar too.
  requestCalendarExport(userId);
  if (!hasIO()) return;
  getIO().to(`user:${userId}`).emit(event, { source });
}

async function readUserEmail(userId: string): Promise<string> {
  if (isPostgreSQL()) {
    const result = await getPool().query('SELECT email FROM users WHERE id = $1', [userId]);
    return (result.rows[0]?.email as string | undefined) ?? '';
  }
  const row = await getDatabase().get<{ email: string }>('SELECT email FROM users WHERE id = ?', [userId]);
  return row?.email ?? '';
}

export class PendingTaskDuplicate extends Error {}

const insertSql = `INSERT INTO tasks
  (id, user_id, title, description, priority, category, due_date, time, source, source_note_id, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;

// SQLite LOWER only handles ASCII. Compare the candidate titles in the same
// Unicode form on both databases, without discarding accents.
function comparableTitle(title: string) {
  return title.trim().normalize('NFC').toLowerCase();
}

async function insertUnlessPending(userId: string, fields: InsertTaskFields, values: (string | null)[]) {
  await atomic(async (write, rows) => {
    // SQLite already holds a write lock. In PostgreSQL a separate statement
    // must acquire the lock so the query sees any competing insert's commit.
    if (isPostgreSQL()) {
      await rows('SELECT pg_advisory_xact_lock(hashtext($1))', [`mcp:create:${userId}`]);
    }
    const pending = await rows<{ title: string }>(
      `SELECT title FROM tasks
        WHERE user_id = $1 AND completed = FALSE
          AND COALESCE(category, '') = COALESCE($2, '')
          AND DATE(due_date) IS NOT DISTINCT FROM DATE($3)
          AND CASE WHEN LOWER(TRIM(time)) IN ('null', 'undefined') THEN ''
                   ELSE COALESCE(TRIM(time), '') END = COALESCE($4, '')`,
      [userId, fields.category, fields.dueDate, fields.time],
    );
    const title = comparableTitle(fields.title);
    if (pending.some((task) => comparableTitle(task.title) === title)) throw new PendingTaskDuplicate();
    if (await write(insertSql, values) !== 1) throw new Error('Task was not saved');
  });
}

/** Inserts the task and returns its id. */
export async function insertTask(
  userId: string,
  fields: InsertTaskFields,
  options: InsertTaskOptions,
): Promise<string> {
  const taskId = options.id ?? uuidv4();
  const now = new Date().toISOString();
  const { title, description, priority, category, dueDate, time } = fields;
  const sourceNoteId = options.sourceNoteId ?? null;

  const values = [taskId, userId, title, description, priority, category, dueDate, time, options.source, sourceNoteId, now, now];
  const tx = options.transaction;
  if (tx) {
    if (options.source !== 'notes' || options.email === undefined || options.checkPendingDuplicate) {
      throw new Error('Expected a note batch with a known account');
    }
    if (await tx.write(insertSql, values) !== 1) throw new Error('Missing task after note step insert');
  } else if (options.checkPendingDuplicate) {
    await insertUnlessPending(userId, fields, values);
  } else if (isPostgreSQL()) {
    await getPool().query(insertSql, values);
  } else {
    await getDatabase().run(insertSql, values);
  }

  const email = options.email ?? (await readUserEmail(userId));
  const publish = () => {
    recordTaskCreated({
      userId,
      email,
      source: options.source,
      taskId,
      priority,
      hasDueDate: Boolean(dueDate),
      hasCategory: Boolean(category),
      hasRecurrence: false,
    });
    if (options.notify !== false) emitTaskEvent(userId, 'task:created', options.source);
  };
  if (tx) tx.afterCommit(publish);
  else publish();
  return taskId;
}
