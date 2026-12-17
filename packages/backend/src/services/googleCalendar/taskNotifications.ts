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

// Opt-out and disconnect persist a coalesced invalidation with the cleanup.
// Keep the origin even if a different replica eventually publishes the message.
export async function queueCalendarTasksChanged(client: PoolClient, userId: string): Promise<void> {
  await client.query(
    `INSERT INTO google_calendar_task_notifications (user_id, payload) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET payload = EXCLUDED.payload`,
    [userId, JSON.stringify({ instanceId, userId })],
  );
}

export async function flushCalendarTaskNotifications(
  client: Pick<PoolClient, 'query'>, userId?: string,
): Promise<void> {
  // One statement: failure of NOTIFY or its commit rolls back the deletion.
  await client.query(
    `WITH pending AS (
       SELECT user_id FROM google_calendar_task_notifications
       WHERE ($2::text IS NULL OR user_id = $2)
       ORDER BY user_id LIMIT 100 FOR UPDATE SKIP LOCKED
     ), delivered AS (
       DELETE FROM google_calendar_task_notifications WHERE user_id IN (SELECT user_id FROM pending)
       RETURNING payload
     )
     SELECT pg_notify($1, payload) FROM delivered`,
    [topic, userId ?? null],
  );
}

export async function retryCalendarTaskNotifications(): Promise<void> {
  if (!isPostgreSQL()) return;
  try {
    await flushCalendarTaskNotifications(getPool());
  } catch {
    console.warn('[googleCalendar] failed to retry task notifications');
  } finally {
    setTimeout(() => void retryCalendarTaskNotifications(), 10_000).unref();
  }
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
export async function listenForCalendarTasks(): Promise<void> {
  if (!isPostgreSQL()) return;
  let client: PoolClient | undefined;
  let closed = false;
  const reconnect = () => {
    if (closed) return;
    closed = true;
    client?.removeListener('notification', handleMessage);
    client?.release(true);
    console.warn('[googleCalendar] reopening task notification listener');
    setTimeout(() => void listenForCalendarTasks(), 10_000).unref();
  };
  try {
    client = await getPool().connect();
    client.once('error', reconnect);
    client.once('end', reconnect);
    client.on('notification', handleMessage);
    await client.query('LISTEN jarvi_calendar_tasks');
    // Sockets can connect before the first LISTEN, or stay online through a reconnect.
    if (!closed && hasIO()) {
      getIO().local.emit('task:changed', { source: GOOGLE_CALENDAR_TASK_SOURCE });
    }
  } catch {
    reconnect();
  }
}
