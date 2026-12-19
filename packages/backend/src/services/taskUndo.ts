import { createHash, randomUUID } from 'node:crypto';
import {
  calendarDb, calendarTransaction, CalendarConnectionChanged, claimLink, getConnection, tombstoneLink, type CalendarLink,
} from './googleCalendar/store';
import { recheckRestoredEvent } from './googleCalendar/importQueue';
import { serializeCalendarChange } from './googleCalendar/sync';
import { reserveQuota, usagePeriod, type QuotaCheck } from './planService';

// Only the client holds the deleted content, in memory until its undo toast
// closes. The server keeps a single-use digest bound to this user and task.
const UNDO_WINDOW_MS = 30_000;
// Leave time for a claimed request to finish behind an expired Calendar lock.
// This grace applies only to storage cleanup, never to accepting a receipt.
const RECEIPT_CLEANUP_GRACE_MS = 10 * 60_000;
const digest = (receipt: string) => createHash('sha256').update(receipt).digest('hex');
const columns = [
  'title', 'description', 'completed', 'priority', 'category', 'important', 'time', 'due_date',
  'recurrence_type', 'recurrence_config', 'recurrence_until', 'recurrence_parent_id',
  'recurrence_next_task_id', 'source', 'source_note_id', 'original_whatsapp_content',
  'media_attachments', 'agent_triad_skips', 'sort_order', 'created_at', 'calendar_export',
];

type Binding = Pick<CalendarLink, 'connection_id' | 'direction' | 'event_id' | 'removed_at' | 'fingerprint' | 'event_date'>;
interface UndoSnapshot {
  task: Record<string, unknown>;
  link: Binding | null;
  chargedPeriod: string | null;
}

export class UndoQuotaExceeded extends Error {
  constructor(readonly check: QuotaCheck) { super('Task limit reached'); }
}

export function deleteWithUndo(userId: string, taskId: string) {
  return calendarTransaction(userId, async () => {
    const task = await calendarDb.one<Record<string, unknown>>(
      'DELETE FROM tasks WHERE id = $1 AND user_id = $2 RETURNING *', [taskId, userId],
    );
    if (!task) return null;
    const link = await calendarDb.one<Binding>(
      `SELECT connection_id, direction, event_id, removed_at, fingerprint, event_date FROM google_calendar_links
       WHERE user_id = $1 AND task_id = $2`, [userId, taskId],
    );
    // The usage ledger is authoritative. Imports and items created on Pro
    // have no charge to undo, even if the current plan is Grátis.
    const released = await calendarDb.one<{ period: string }>(
      `DELETE FROM plan_usage_items WHERE user_id = $1 AND kind = 'task' AND item_id = $2 RETURNING period`,
      [userId, taskId],
    );
    const receipt = JSON.stringify({ nonce: randomUUID(), task, link, chargedPeriod: released?.period ?? null });
    const now = Date.now();
    await calendarDb.exec('DELETE FROM task_undo_receipts WHERE expires_at <= $1', [now - RECEIPT_CLEANUP_GRACE_MS]);
    await calendarDb.exec(
      `INSERT INTO task_undo_receipts (user_id, task_id, digest, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, task_id) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at`,
      [userId, taskId, digest(receipt), now + UNDO_WINDOW_MS],
    );
    return receipt;
  });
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
  const receivedAt = Date.now();
  const original = digest(receipt);
  const claim = randomUUID();
  // Exchange the valid receipt for a private, one-use claim before any
  // quota or Calendar wait. Simultaneous requests cannot both claim it.
  const claimed = await calendarDb.exec(
    `UPDATE task_undo_receipts SET digest = $1
     WHERE user_id = $2 AND task_id = $3 AND digest = $4 AND expires_at > $5`,
    [claim, userId, taskId, original, receivedAt],
  );
  if (!claimed) return null;

  try {
    const { task, link, chargedPeriod }: UndoSnapshot = JSON.parse(receipt);
    const restore = async () => {
      const hold = chargedPeriod === usagePeriod() ? await reserveQuota(userId, 'task') : null;
      if (hold && !hold.check.allowed) throw new UndoQuotaExceeded(hold.check);
      try {
        return await calendarTransaction(userId, async () => {
          const consumed = await calendarDb.exec(
            'DELETE FROM task_undo_receipts WHERE user_id = $1 AND task_id = $2 AND digest = $3',
            [userId, taskId, claim],
          );
          if (!consumed) return null;
          const fields = columns.filter(key => Object.prototype.hasOwnProperty.call(task, key));
          const values = [taskId, userId, new Date().toISOString(), ...fields.map(key => task[key])];
          const restored = await calendarDb.one(
            `INSERT INTO tasks (id, user_id, updated_at, ${fields.join(', ')})
             VALUES (${values.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING *`, values,
          );
          if (!restored) throw new Error('Could not restore deleted task');
          if (link) await restoreBinding(userId, taskId, link, Boolean(task.completed));
          await hold?.bindInTransaction(taskId, calendarDb);
          return restored;
        });
      } finally {
        await hold?.release();
      }
    };
    return await (link?.direction === 'export' ? serializeCalendarChange(userId, restore) : restore());
  } catch (error) {
    // A failed restore can be retried only within the original deadline.
    await calendarDb.exec(
      'UPDATE task_undo_receipts SET digest = $1 WHERE user_id = $2 AND task_id = $3 AND digest = $4',
      [original, userId, taskId, claim],
    );
    throw error;
  }
}
