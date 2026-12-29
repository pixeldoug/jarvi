import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { getCalendarApi, googleErrorStatus, isAuthRevoked, isRateLimited, type CalendarApi } from './api';
import { checkImport, type ImportLease } from './importQueue';
import { calendarDb as db, calendarTransaction } from './store';

export const CALENDAR_NOTIFICATION_PATH = '/api/google-calendar/notifications';

export function notificationAddress(): string | null {
  try {
    const callback = new URL(process.env.GOOGLE_CALENDAR_REDIRECT_URI ?? '');
    if (callback.protocol !== 'https:' || callback.username || callback.password ||
        callback.hostname === 'localhost' || callback.hostname === '127.0.0.1' || callback.hostname === '[::1]') return null;
    return new URL(CALENDAR_NOTIFICATION_PATH, callback.origin).href;
  } catch {
    return null;
  }
}

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

interface Channel {
  channel_id: string;
  resource_id: string | null;
}

const channels = (userId: string, id: string) => db.many<Channel>(
  'SELECT channel_id, resource_id FROM google_calendar_channels WHERE user_id = $1 AND connection_id = $2',
  [userId, id],
);

// Revoking our local mapping is sufficient to reject late deliveries. Google
// will expire a channel even when stop fails (e.g. access already withdrawn).
async function stop(api: CalendarApi, channel: Channel, reason: 'cleanup' | 'renewal' = 'cleanup'): Promise<void> {
  if (!channel.resource_id) return;
  try {
    await api.stopChannel(channel.channel_id, channel.resource_id);
  } catch (error) {
    // A renewal is followed immediately by events.list on this grant.
    // Let the sync record its shared cooldown before any more Google calls.
    if (reason === 'renewal' && isRateLimited(error)) throw error;
    console.warn('[googleCalendar] channel stop failed', googleErrorStatus(error));
  }
}

// Capture under the same grant lock as activation and invalidation. Only
// construct the client here. All network calls wait for a successful commit.
export function channelRetirement(userId: string) {
  let old: Channel[] = [];
  let api: CalendarApi | null = null;
  return {
    async capture(connectedAt: string, id: string) {
      old = await channels(userId, id);
      if (old.length) api = await getCalendarApi(userId, connectedAt, id).catch(() => null);
    },
    async stopAfterCommit() {
      const client = api;
      if (client) await Promise.all(old.map(channel => stop(client, channel)));
    },
  };
}

export async function ensureWatch(api: CalendarApi, lease: ImportLease): Promise<void> {
  const address = notificationAddress();
  const now = Date.now();
  if (!address || Number(lease.watch_due) > now) return;
  const old = await channels(lease.user_id, lease.connection_id);
  await checkImport(lease, 'request');
  const id = randomUUID();
  const token = randomBytes(32).toString('hex');
  // Reserve first. Google's initial sync message can race the watch response.
  const reserved = await db.exec(
    `INSERT INTO google_calendar_channels (channel_id, user_id, connection_id, token_hash, expires_at)
     SELECT $1, user_id, connection_id, $2, $3 FROM google_calendar_imports WHERE user_id = $4 AND lease_id = $5 AND connection_id = $6`,
    [id, digest(token), now + 60_000, lease.user_id, lease.lease_id, lease.connection_id],
  );
  if (!reserved) return;
  let watch;
  try {
    watch = await api.watchEvents({ id, token, address });
  } catch (error) {
    await db.exec('DELETE FROM google_calendar_channels WHERE channel_id = $1', [id]);
    if (isAuthRevoked(error)) throw error;
    // Keep the old watch and polling alive. Do not leak Google request data.
    await db.exec(
      'UPDATE google_calendar_imports SET watch_due = $1 WHERE user_id = $2 AND lease_id = $3 AND connection_id = $4',
      [now + 5 * 60_000, lease.user_id, lease.lease_id, lease.connection_id],
    );
    if (isRateLimited(error)) throw error;
    console.warn('[googleCalendar] watch failed, falling back to polling', googleErrorStatus(error));
    return;
  }
  const { resourceId, expiresAt } = watch;
  let active: number;
  try {
    active = await calendarTransaction(lease.user_id, () => db.exec(
      `UPDATE google_calendar_channels SET resource_id = $1, expires_at = $2
       WHERE channel_id = $3 AND EXISTS (
         SELECT 1 FROM google_calendar_imports WHERE user_id = $4 AND lease_id = $5 AND connection_id = $6)`,
      [resourceId, expiresAt, id, lease.user_id, lease.lease_id, lease.connection_id],
    ));
  } catch (error) {
    await stop(api, { channel_id: id, resource_id: resourceId });
    throw error;
  }
  if (!active) {
    await stop(api, { channel_id: id, resource_id: resourceId });
    return;
  }
  // Spread renewals even when a whole deployment registered at once.
  const margin = Math.floor(Math.min(24 * 60 * 60_000, (expiresAt - now) / 5) * (0.5 + Math.random() / 2));
  await db.exec(
    'UPDATE google_calendar_imports SET watch_due = $1 WHERE user_id = $2 AND lease_id = $3 AND connection_id = $4',
    [expiresAt - margin, lease.user_id, lease.lease_id, lease.connection_id],
  );
  for (const previous of old) {
    await db.exec('DELETE FROM google_calendar_channels WHERE channel_id = $1', [previous.channel_id]);
    // A cooldown may have started during watch registration. The retired
    // channel is already rejected locally and can expire on Google's side.
    await checkImport(lease, 'request');
    await stop(api, previous, 'renewal');
  }
}

// Treat the webhook solely as a wake-up. The owner comes from our stored
// channel, never from a header, query parameter or body provided by the caller.
export async function receiveCalendarNotification(req: Request, res: Response): Promise<void> {
  const id = req.get('X-Goog-Channel-ID');
  const token = req.get('X-Goog-Channel-Token');
  const resource = req.get('X-Goog-Resource-ID');
  const state = req.get('X-Goog-Resource-State');
  const message = req.get('X-Goog-Message-Number');
  if (!id || !token || !resource || !message || !/^\d{1,20}$/.test(message) ||
      !state || !['sync', 'exists', 'not_exists'].includes(state)) {
    res.sendStatus(400);
    return;
  }
  try {
    // The import following registration covers the initial sync message.
    const hash = digest(token);
    const channel = state !== 'sync' && await db.one<{ user_id: string; connection_id: string }>(
      `SELECT user_id, connection_id FROM google_calendar_channels
       WHERE channel_id = $1 AND token_hash = $2 AND resource_id = $3 AND expires_at > $4`,
      [id, hash, resource, Date.now()],
    );
    if (channel) {
      // The grant lock serializes deliveries across replicas. Recheck the
      // channel after acquiring it, and commit its high-water mark and the
      // wake-up together. Each wake-up reads all changes since the cursor.
      await calendarTransaction(channel.user_id, async () => {
        const current = await db.one<{ last_message: string | null }>(
          `SELECT last_message FROM google_calendar_channels WHERE channel_id = $1 AND user_id = $2
             AND token_hash = $3 AND resource_id = $4 AND expires_at > $5`,
          [id, channel.user_id, hash, resource, Date.now()],
        );
        const number = BigInt(message);
        if (!current || (current.last_message !== null && number <= BigInt(current.last_message))) return;
        const accepted = await db.exec(
          'UPDATE google_calendar_channels SET last_message = $1 WHERE channel_id = $2 AND user_id = $3',
          [number.toString(), id, channel.user_id],
        );
        if (!accepted) return;
        const queued = await db.exec(
          `UPDATE google_calendar_imports SET revision = revision + 1, due_at = COALESCE(due_at, $1)
           WHERE user_id = $2 AND connection_id = $3`,
          [Date.now() + 1000, channel.user_id, channel.connection_id],
        );
        if (!queued) throw new Error('Missing calendar import queue');
      });
    }
    res.sendStatus(204);
  } catch {
    res.sendStatus(503);
  }
}
