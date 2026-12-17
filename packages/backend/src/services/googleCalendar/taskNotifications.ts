import { randomUUID } from 'node:crypto';
import { type Notification, type PoolClient } from 'pg';
import { getPool, isPostgreSQL } from '../../database';
import { getIO, hasIO } from '../../utils/ioManager';
import { GOOGLE_CALENDAR_TASK_SOURCE } from './mapping';

const instanceId = randomUUID();
const topic = 'jarvi_calendar_tasks';

export function notifyLocal(userId: string): void {
  if (hasIO()) getIO().to(`user:${userId}`).emit('task:changed', { source: GOOGLE_CALENDAR_TASK_SOURCE });
}

// PostgreSQL delivers NOTIFY at commit. Fail the batch if publishing fails
// so its cursor cannot advance without the invalidation for other instances.
export async function publishCalendarTasksChanged(client: PoolClient, userId: string): Promise<void> {
  await client.query('SELECT pg_notify($1, $2)', [topic, JSON.stringify({ instanceId, userId })]);
}

function handleMessage(message: Notification): void {
  if (message.channel !== topic || !message.payload) return;
  try {
    const data = JSON.parse(message.payload);
    if (data.instanceId !== instanceId && typeof data.userId === 'string') notifyLocal(data.userId);
  } catch {
    // Ignore malformed messages.
  }
}

// LISTEN is connection-scoped. Keep one pool client until the session ends.
export async function listenForCalendarTasks(recovering = false): Promise<void> {
  if (!isPostgreSQL()) return;
  let client: PoolClient | undefined;
  let closed = false;
  const reconnect = () => {
    if (closed) return;
    closed = true;
    client?.removeListener('notification', handleMessage);
    client?.release(true);
    console.warn('[googleCalendar] reopening task notification listener');
    setTimeout(() => void listenForCalendarTasks(true), 10_000).unref();
  };
  try {
    client = await getPool().connect();
    client.once('error', reconnect);
    client.once('end', reconnect);
    client.on('notification', handleMessage);
    await client.query('LISTEN jarvi_calendar_tasks');
    // PostgreSQL does not replay notifications missed during a connection
    // break. The authenticated sockets on this instance may still be online.
    // Subscribe first, then let each client refetch its own tasks once.
    if (recovering && !closed && hasIO()) {
      getIO().local.emit('task:changed', { source: GOOGLE_CALENDAR_TASK_SOURCE });
    }
  } catch {
    reconnect();
  }
}
