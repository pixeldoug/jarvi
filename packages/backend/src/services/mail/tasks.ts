import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import { getIO, hasIO } from '../../utils/ioManager';
import { refreshAccess } from './connections';
import { providers, type MailConfig } from './providers';
import { fingerprint, open, seal } from './secrets';
import { connection, rows } from './store';

// Treat subjects as untrusted plain text. Do not copy a sender, snippet,
// message id or link into the task, a prompt, an analytics event or a log.
export function cleanTitle(subject: string) {
  return subject.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 200).trim();
}

export async function preview(config: MailConfig, user: string, id: string) {
  const row = await connection(user, config.provider, id);
  if (!row) return null;
  const access = await refreshAccess(config, user, row);
  const messages = await providers[config.provider].inbox(access);
  if (!await connection(user, config.provider, id)) return null;
  const titles = new Map<string, string>();
  for (const message of messages) {
    const title = cleanTitle(message.subject);
    if (!title) continue;
    // Stable, scoped, opaque task id makes concurrent confirms idempotent;
    // deleting the task intentionally allows a later re-import.
    const key = fingerprint(config, 'message', user, row.account_key, message.id);
    titles.set(uuid(key, uuid.URL), title);
  }
  if (!titles.size) return [];
  const slots = [...titles.keys()].map((_, i) => '$' + (i + 2));
  const existing = await rows<{ id: string }>(
    'SELECT id FROM tasks WHERE user_id = $1 AND id IN (' + slots.join(',') + ')', [user, ...titles.keys()],
  );
  for (const task of existing) titles.delete(task.id);
  const expires = Date.now() + 600_000;
  return Array.from(titles, ([task, title]) => ({
    title, ticket: seal(config, ['preview', user, id], { task, expires }),
  }));
}

export async function createMailTask(
  config: MailConfig, user: string, id: string, ticket: string, title: string,
) {
  const text = cleanTitle(title);
  if (!text) return null;
  let task: string;
  try {
    const data = z.object({ task: z.uuid(), expires: z.number() }).parse(
      open(config, ['preview', user, id], ticket),
    );
    if (data.expires <= Date.now()) return null;
    task = data.task;
  } catch {
    return null;
  }
  // Authorize and insert in one statement. A stale preview after reconnect or
  // disconnect is not sufficient. No schedule, reminders or calendar export.
  const [saved] = await rows<{ id: string }>(
    'INSERT INTO tasks (id, title, user_id, source) SELECT $1,$2,user_id,provider FROM mail_connections ' +
    'WHERE id = $3 AND user_id = $4 AND provider = $5 ON CONFLICT (id) DO NOTHING RETURNING id',
    [task, text, id, user, config.provider],
  );
  if (saved && hasIO()) getIO().to('user:' + user).emit('task:changed', { source: config.provider });
  return saved ?? null;
}
