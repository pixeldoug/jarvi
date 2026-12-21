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
      `DELETE FROM tasks WHERE id = $1 AND user_id = $2 RETURNING ${receiptFields}`, [taskId, userId],
    );
    if (!task) return null;
    // SQLite connections may not enforce ON DELETE CASCADE. Reusing the task
    // ID on undo must not reactivate an orphaned, already queued reminder.
    if (!isPostgreSQL()) {
      await calendarDb.exec('DELETE FROM task_reminders WHERE task_id = $1 AND user_id = $2', [taskId, userId]);
    }
    // The usage ledger is authoritative. Imports and items created on Pro
    // have no charge to undo, even if the current plan is Grátis.
    const released = await calendarDb.one<{ period: string }>(
      `DELETE FROM plan_usage_items WHERE user_id = $1 AND kind = 'task' AND item_id = $2 RETURNING period`,
      [userId, taskId],
    );
    const receipt = await encodeReceipt(JSON.stringify({ nonce: randomUUID(), task, link, chargedPeriod: released?.period ?? null }));
    const now = Date.now();
    await calendarDb.exec('DELETE FROM task_undo_receipts WHERE expires_at <= $1', [now - RECEIPT_CLEANUP_GRACE_MS]);
    await calendarDb.exec(
      `INSERT INTO task_undo_receipts (user_id, task_id, digest, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, task_id) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at`,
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
  const params = [userId, taskId, digest(receipt), Date.now()];
  // A valid JWT can outlive a deleted account. Recheck the owner at
  // consumption too, including for orphan receipts in older SQLite databases.
  const match = `user_id = $1 AND task_id = $2 AND digest = $3 AND expires_at > $4
    AND EXISTS (SELECT 1 FROM users WHERE id = task_undo_receipts.user_id)`;
  if (!await calendarDb.one(`SELECT 1 FROM task_undo_receipts WHERE ${match}`, params)) return null;

  // Only decompress a receipt authenticated by the stored single-use digest.
  const snapshot = receipt.startsWith(packedPrefix)
    ? (await unpack(Buffer.from(receipt.slice(packedPrefix.length), 'base64url'))).toString('utf8')
    : receipt;
  const { task, link, chargedPeriod }: UndoSnapshot = JSON.parse(snapshot);
  // Plan lookup can contact Stripe. Keep it outside both the Calendar lock
  // and the transaction, and recheck the month after any lock wait.
  const reclaim = chargedPeriod === usagePeriod() && !await isProUser(userId);
  const restore = () => calendarTransaction(userId, async () => {
    // Use the arrival time again, including for a request queued behind a DELETE.
    const consumed = await calendarDb.exec(`DELETE FROM task_undo_receipts WHERE ${match}`, params);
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
    return restored;
  });
  return link?.direction === 'export' ? serializeCalendarChange(userId, restore) : restore();
}
