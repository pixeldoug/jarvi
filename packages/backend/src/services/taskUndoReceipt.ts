import { createHash } from 'node:crypto';
import { isPostgreSQL } from '../database';
import { calendarDb, RECEIPT_CLEANUP_GRACE_MS } from './googleCalendar/store';

export const receiptDigest = (receipt: string) => createHash('sha256').update(receipt).digest('hex');

interface Admission {
  userId: string;
  taskId: string;
  digest: string;
  arrived: number;
}

// Only covers the gap before the first write on this process. The database
// reservation takes over across processes and survives a worker restart.
const admitting = new Set<Admission>();
const match = `user_id = $1 AND task_id = $2 AND digest = $3 AND expires_at > $4
  AND EXISTS (SELECT 1 FROM users WHERE id = task_undo_receipts.user_id)`;

export async function reserveUndoReceipt(userId: string, taskId: string, receipt: string) {
  const arrived = Date.now();
  const digest = receiptDigest(receipt);
  const admission = { userId, taskId, digest, arrived };
  admitting.add(admission);
  try {
    const reserved = await calendarDb.exec(
      `UPDATE task_undo_receipts SET restore_until = expires_at + ${RECEIPT_CLEANUP_GRACE_MS}
       WHERE ${match}`, [userId, taskId, digest, arrived],
    );
    return reserved ? admission : null;
  } finally {
    admitting.delete(admission);
  }
}

// Only a successful restore consumes the receipt, in the transaction that
// restores the task. A valid JWT alone cannot resurrect a deleted account.
export function consumeUndoReceipt({ userId, taskId, digest, arrived }: Admission) {
  return calendarDb.exec(
    `DELETE FROM task_undo_receipts WHERE ${match} AND restore_until > $5`,
    [userId, taskId, digest, arrived, Date.now()],
  );
}

export async function undoAllowsCleanup(userId: string, taskId: string): Promise<boolean> {
  const now = Date.now();
  // Take this snapshot before awaiting SQL. A request can finish its first
  // write while the read is in flight. Invalid and late requests never count.
  const pending = [...admitting].filter(a => a.userId === userId && a.taskId === taskId);
  const row = await calendarDb.one<{ digest: string; expires_at: number | string }>(
    `SELECT digest, expires_at FROM task_undo_receipts
     WHERE user_id = $1 AND task_id = $2 AND COALESCE(restore_until, expires_at) <= $3
     ${isPostgreSQL() ? 'FOR UPDATE' : ''}`,
    [userId, taskId, now],
  );
  if (!row) return false;
  const expiry = Number(row.expires_at);
  if (now >= expiry + RECEIPT_CLEANUP_GRACE_MS) return true;
  return !pending.some(a => a.digest === row.digest && a.arrived < expiry);
}
