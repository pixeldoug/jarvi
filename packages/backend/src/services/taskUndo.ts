import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { deflateRaw, inflateRaw } from 'node:zlib';
import { JSON_BODY_LIMIT } from '../config/requestLimits';
import { isPostgreSQL } from '../database';
import {
  calendarDb, calendarTransaction, CalendarConnectionChanged, claimLink, getConnection, RECEIPT_CLEANUP_GRACE_MS,
  tombstoneLink, type CalendarLink,
} from './googleCalendar/store';
import { recheckRestoredEvent } from './googleCalendar/importQueue';
import { serializeCalendarChange } from './googleCalendar/sync';
import { isProUser, restoreTaskUsage, usagePeriod, type QuotaCheck } from './planService';
import { restoreTaskReminders, type UndoReminder } from './reminderService';

// Only the client holds the deleted content, in memory until its undo toast
// closes. The server keeps a single-use digest bound to this user and task.
const UNDO_WINDOW_MS = 30_000;
const digest = (receipt: string) => createHash('sha256').update(receipt).digest('hex');
const pack = promisify(deflateRaw);
const unpack = promisify(inflateRaw);
const packedPrefix = 'deflate:';
const receiptBudget = JSON_BODY_LIMIT - Buffer.byteLength(JSON.stringify({ receipt: '' }));

export class UndoReceiptTooLarge extends Error {}

async function encodeReceipt(snapshot: string): Promise<string> {
  // A JSON string inside { receipt } escapes quotes and backslashes again.
  // Ordinary receipts keep the old format. Avoid a second huge serialization
  // unless even the compressed representation would be too large.
  if (Buffer.byteLength(snapshot) * 2 <= receiptBudget) return snapshot;
  const packed = packedPrefix + (await pack(snapshot)).toString('base64url');
  if (packed.length <= receiptBudget) return packed;
  if (Buffer.byteLength(JSON.stringify({ receipt: snapshot })) <= JSON_BODY_LIMIT) return snapshot;
  // Abort the transaction instead of deleting a task that cannot be restored.
  throw new UndoReceiptTooLarge();
}

const columns = [
  'title', 'description', 'completed', 'priority', 'category', 'important', 'time', 'due_date',
  'recurrence_type', 'recurrence_config', 'recurrence_until', 'recurrence_parent_id',
  'recurrence_next_task_id', 'source', 'source_note_id', 'original_whatsapp_content',
  'media_attachments', 'agent_triad_skips', 'sort_order', 'created_at', 'calendar_export',
];

// PostgreSQL reads TIMESTAMP without time zone as a local Date. Capture the
// stored wall clock (including microseconds) before JSON can convert it to UTC.
const receiptFields = columns.map(key =>
  ['due_date', 'recurrence_until', 'created_at'].includes(key) ? `CAST(${key} AS TEXT) AS ${key}` : key,
).join(', ');

type Binding = Pick<CalendarLink, 'connection_id' | 'direction' | 'event_id' | 'removed_at' | 'fingerprint' | 'event_date'>;
interface UndoSnapshot {
  task: Record<string, unknown>;
  link: Binding | null;
  chargedPeriod: string | null;
  // Receipts created by older servers contain only the parent task.
  children?: Awaited<ReturnType<typeof takeChildren>>;
}

async function takeChildren(userId: string, taskId: string) {
  // Remove and snapshot before the parent DELETE, independently of whether
  // this connection enforces cascading foreign keys.
  const args = [taskId, userId];
  const subtasks = await calendarDb.many<{
    id: string; title: string; completed: boolean | number; created_at: string; updated_at: string;
  }>(`DELETE FROM task_subtasks WHERE task_id = $1 AND user_id = $2
      RETURNING id, title, completed, CAST(created_at AS TEXT) AS created_at, CAST(updated_at AS TEXT) AS updated_at`, args);
  const versions = await calendarDb.many<{
    id: string; description: string; source: string; created_at: string;
  }>(`DELETE FROM task_description_versions WHERE task_id = $1 AND user_id = $2
      RETURNING id, description, source, CAST(created_at AS TEXT) AS created_at`, args);
  const reminders = await calendarDb.many<UndoReminder>(
    `DELETE FROM task_reminders WHERE task_id = $1 AND user_id = $2
     RETURNING channel, schedule_type, config, timezone, CAST(trigger_at AS TEXT) AS trigger_at, status, attempt_count`, args,
  );
  return { subtasks, versions, reminders: reminders.filter(r => r.status === 'pending' || r.status === 'scheduled') };
}

async function restoreChildren(userId: string, taskId: string, { task, children }: UndoSnapshot) {
  if (!children) return;
  for (const row of children.subtasks) {
    await calendarDb.exec(
      `INSERT INTO task_subtasks (id, task_id, user_id, title, completed, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [row.id, taskId, userId, row.title, row.completed, row.created_at, row.updated_at],
    );
  }
  for (const row of children.versions) {
    await calendarDb.exec(
      `INSERT INTO task_description_versions (id, task_id, user_id, description, source, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [row.id, taskId, userId, row.description, row.source, row.created_at],
    );
  }
  if (!task.completed) await restoreTaskReminders(calendarDb, userId, taskId, children.reminders);
}

export class UndoQuotaExceeded extends Error {
  constructor(readonly check: QuotaCheck) { super('Task limit reached'); }
}

export async function deleteWithUndo(userId: string, taskId: string) {
  const remove = (writeLocked: boolean) => calendarTransaction(userId, async () => {
    const link = await calendarDb.one<Binding>(
      `SELECT connection_id, direction, event_id, removed_at, fingerprint, event_date FROM google_calendar_links
       WHERE user_id = $1 AND task_id = $2`, [userId, taskId],
    );
    // The transaction excludes new link claims. For an existing export, leave
    // it before waiting for the same lock as Google's final check + DELETE.
    if (link?.direction === 'export' && !writeLocked) return undefined;
    const task = await calendarDb.one<Record<string, unknown>>(
      `SELECT ${receiptFields} FROM tasks WHERE id = $1 AND user_id = $2 ${isPostgreSQL() ? 'FOR UPDATE' : ''}`,
      [taskId, userId],
    );
    if (!task) return null;
    const children = await takeChildren(userId, taskId);
    await calendarDb.exec('DELETE FROM tasks WHERE id = $1 AND user_id = $2', [taskId, userId]);
    // The usage ledger is authoritative. Imports and items created on Pro
    // have no charge to undo, even if the current plan is Grátis.
    const released = await calendarDb.one<{ period: string }>(
      `DELETE FROM plan_usage_items WHERE user_id = $1 AND kind = 'task' AND item_id = $2 RETURNING period`,
      [userId, taskId],
    );
    const receipt = await encodeReceipt(JSON.stringify({
      nonce: randomUUID(), task, link, children, chargedPeriod: released?.period ?? null,
    }));
    const now = Date.now();
    await calendarDb.exec('DELETE FROM task_undo_receipts WHERE expires_at <= $1', [now - RECEIPT_CLEANUP_GRACE_MS]);
    await calendarDb.exec(
      `INSERT INTO task_undo_receipts (user_id, task_id, digest, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, task_id) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at,
         restore_until = NULL`,
      [userId, taskId, digest(receipt), now + UNDO_WINDOW_MS],
    );
    return receipt;
  });
  const receipt = await remove(false);
  return receipt === undefined ? serializeCalendarChange(userId, () => remove(true)) : receipt;
}

async function restoreBinding(userId: string, taskId: string, link: Binding, completed: boolean) {
  if (link.direction === 'import') {
    if (link.removed_at) return;
    const connection = await getConnection(userId, link.connection_id);
    if (!connection?.importEvents || connection.needsReconnect) {
      // Completed tasks remain as history. Never recreate an open mirror
      // after an intervening disconnect or opt-out.
      if (completed) return;
      throw new CalendarConnectionChanged();
    }
    const restored = await calendarDb.exec(
      `UPDATE google_calendar_links SET removed_at = NULL, fingerprint = $1, event_date = $2
       WHERE user_id = $3 AND task_id = $4 AND connection_id = $5 AND direction = 'import' AND event_id = $6`,
      [link.fingerprint, link.event_date, userId, taskId, link.connection_id, link.event_id],
    );
    if (!restored) throw new CalendarConnectionChanged();
    await recheckRestoredEvent(connection, link.event_id);
    return;
  }
  // Preserve a surviving link exactly, including any uncertain Google write.
  const existing = await calendarDb.one<Pick<Binding, 'connection_id' | 'event_id'>>(
    `SELECT connection_id, event_id FROM google_calendar_links
     WHERE user_id = $1 AND task_id = $2 AND direction = 'export'`, [userId, taskId],
  );
  if (existing) {
    if (existing.connection_id !== link.connection_id || existing.event_id !== link.event_id) {
      throw new Error('Calendar ownership changed during task restore');
    }
    return;
  }
  // The original account may have finished its DELETE, even if a different
  // destination is active now. Reserve the same pair before the task is visible.
  const id = await claimLink({
    userId, taskId, connectionId: link.connection_id, eventId: link.event_id,
    direction: 'export', fingerprint: null, eventDate: null, exportState: 'removed',
  });
  if (!id) throw new Error('Calendar event already reserved');
  if (link.removed_at) await tombstoneLink(userId, id);
}

export async function restoreDeletedTask(userId: string, taskId: string, receipt: string) {
  // Validate before parsing or waiting. Keep the original digest intact until
  // commit so a crashed worker cannot invalidate a still-usable receipt.
  const arrived = Date.now();
  const params = [userId, taskId, digest(receipt), arrived];
  // A valid JWT can outlive a deleted account. Recheck the owner at
  // consumption too, including for orphan receipts in older SQLite databases.
  const match = `user_id = $1 AND task_id = $2 AND digest = $3 AND expires_at > $4
    AND EXISTS (SELECT 1 FROM users WHERE id = task_undo_receipts.user_id)`;
  // Reserve before decompression, plan lookup or waiting for a Calendar writer.
  // A crashed request can be retried only within the original 30s. The hold
  // itself ends when the receipt and its link become eligible for pruning.
  if (!await calendarDb.exec(
    `UPDATE task_undo_receipts SET restore_until = expires_at + ${RECEIPT_CLEANUP_GRACE_MS}
     WHERE ${match}`, params,
  )) return null;

  // Only decompress a receipt authenticated by the stored single-use digest.
  const snapshot = receipt.startsWith(packedPrefix)
    ? (await unpack(Buffer.from(receipt.slice(packedPrefix.length), 'base64url'))).toString('utf8')
    : receipt;
  const decoded: UndoSnapshot = JSON.parse(snapshot);
  const { task, link, chargedPeriod } = decoded;
  // Plan lookup can contact Stripe. Keep it outside both the Calendar lock
  // and the transaction, and recheck the month after any lock wait.
  const reclaim = chargedPeriod === usagePeriod() && !await isProUser(userId);
  const restore = () => calendarTransaction(userId, async () => {
    const consumed = await calendarDb.exec(
      `DELETE FROM task_undo_receipts WHERE ${match} AND restore_until > $5`, [...params, Date.now()],
    );
    if (!consumed) return null;
    if (task.source_note_id) {
      // Lock the note first, then the grant itself. A concurrent deletion
      // either wins before this read or unlinks the task after our commit.
      const lock = isPostgreSQL() ? 'FOR KEY SHARE' : '';
      const note = await calendarDb.one<{ user_id: string }>(
        `SELECT user_id FROM notes WHERE id = $1 ${lock}`, [task.source_note_id],
      );
      const accessible = note && (note.user_id === userId || await calendarDb.one(
        `SELECT 1 FROM note_shares WHERE note_id = $1 AND shared_with_user_id = $2
           AND permission IN ('read', 'write') ${lock}`,
        [task.source_note_id, userId],
      ));
      if (!accessible) task.source_note_id = null;
    }
    const fields = columns.filter(key => Object.prototype.hasOwnProperty.call(task, key));
    const values = [taskId, userId, new Date().toISOString(), ...fields.map(key => task[key])];
    const restored = await calendarDb.one(
      `INSERT INTO tasks (id, user_id, updated_at, ${fields.join(', ')})
       VALUES (${values.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING *`, values,
    );
    if (!restored) throw new Error('Could not restore deleted task');
    if (link) await restoreBinding(userId, taskId, link, Boolean(task.completed));
    if (reclaim && chargedPeriod === usagePeriod()) {
      const check = await restoreTaskUsage(calendarDb, userId, taskId, chargedPeriod);
      if (!check.allowed) throw new UndoQuotaExceeded(check);
    }
    await restoreChildren(userId, taskId, decoded);
    return restored;
  });
  return link?.direction === 'export' ? serializeCalendarChange(userId, restore) : restore();
}
