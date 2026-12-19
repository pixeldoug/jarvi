import { createHash, randomUUID } from 'node:crypto';
import {
  calendarDb, calendarTransaction, claimLink, tombstoneLink, type CalendarLink,
} from './googleCalendar/store';
import { serializeCalendarChange } from './googleCalendar/sync';

// Only the client holds the deleted content, in memory until its undo toast
// closes. The server keeps a single-use digest bound to this user and task.
const UNDO_WINDOW_MS = 30_000;
const digest = (receipt: string) => createHash('sha256').update(receipt).digest('hex');
const columns = [
  'title', 'description', 'completed', 'priority', 'category', 'important', 'time', 'due_date',
  'recurrence_type', 'recurrence_config', 'recurrence_until', 'recurrence_parent_id',
  'recurrence_next_task_id', 'source', 'source_note_id', 'original_whatsapp_content',
  'media_attachments', 'agent_triad_skips', 'sort_order', 'created_at', 'calendar_export',
];

type Binding = Pick<CalendarLink, 'connection_id' | 'direction' | 'event_id' | 'removed_at'>;

export function deleteWithUndo(userId: string, taskId: string) {
  return calendarTransaction(userId, async () => {
    const task = await calendarDb.one<Record<string, unknown>>(
      'DELETE FROM tasks WHERE id = $1 AND user_id = $2 RETURNING *', [taskId, userId],
    );
    if (!task) return null;
    const link = await calendarDb.one<Binding>(
      `SELECT connection_id, direction, event_id, removed_at FROM google_calendar_links
       WHERE user_id = $1 AND task_id = $2`, [userId, taskId],
    );
    const receipt = JSON.stringify({ nonce: randomUUID(), task, link });
    const now = Date.now();
    await calendarDb.exec('DELETE FROM task_undo_receipts WHERE expires_at <= $1', [now]);
    await calendarDb.exec(
      `INSERT INTO task_undo_receipts (user_id, task_id, digest, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, task_id) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at`,
      [userId, taskId, digest(receipt), now + UNDO_WINDOW_MS],
    );
    return receipt;
  });
}

async function restoreBinding(userId: string, taskId: string, link: Binding) {
  if (link.direction === 'import') {
    // A listing may have noticed the deletion before the user undid it.
    if (!link.removed_at) await calendarDb.exec(
      `UPDATE google_calendar_links SET removed_at = NULL
       WHERE user_id = $1 AND task_id = $2 AND connection_id = $3 AND direction = 'import' AND event_id = $4`,
      [userId, taskId, link.connection_id, link.event_id],
    );
    return;
  }
  // Preserve a surviving link exactly, including any uncertain Google write.
  const existing = await calendarDb.one<Binding>(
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
    direction: 'export', fingerprint: null, eventDate: null,
  });
  if (!id) throw new Error('Calendar event already reserved');
  if (link.removed_at) await tombstoneLink(userId, id);
}

export function restoreDeletedTask(userId: string, taskId: string, receipt: string) {
  // Finish any in-flight event deletion first. The SQL transaction never waits for Google.
  return serializeCalendarChange(userId, () => calendarTransaction(userId, async () => {
    const claimed = await calendarDb.exec(
      `DELETE FROM task_undo_receipts
       WHERE user_id = $1 AND task_id = $2 AND digest = $3 AND expires_at > $4`,
      [userId, taskId, digest(receipt), Date.now()],
    );
    if (!claimed) return null;
    const { task, link }: { task: Record<string, unknown>; link: Binding | null } = JSON.parse(receipt);
    const fields = columns.filter(key => Object.prototype.hasOwnProperty.call(task, key));
    const values = [taskId, userId, new Date().toISOString(), ...fields.map(key => task[key])];
    const restored = await calendarDb.one(
      `INSERT INTO tasks (id, user_id, updated_at, ${fields.join(', ')})
       VALUES (${values.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING *`, values,
    );
    if (!restored) throw new Error('Could not restore deleted task');
    if (link) await restoreBinding(userId, taskId, link);
    return restored;
  }));
}
