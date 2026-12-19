import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import { getIO, hasIO } from '../../utils/ioManager';
import { getUserTimezone } from '../reminderService';
import { aiConfigured, extractTasks } from './analysis';
import { readGrant, refreshAccess } from './connections';
import { providers, type MailConfig } from './providers';
import { fingerprint, open, seal } from './secrets';
import { connection, rows } from './store';

// Treat subjects as untrusted plain text. Do not copy a sender, snippet,
// message id or link into the task, a prompt, an analytics event or a log.
export function cleanTitle(subject: string) {
  return subject.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 200).trim();
}

async function existingTasks(user: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const slots = ids.map((_, i) => '$' + (i + 2));
  const existing = await rows<{ id: string }>(
    'SELECT id FROM tasks WHERE user_id = $1 AND id IN (' + slots.join(',') + ')', [user, ...ids],
  );
  return new Set(existing.map(task => task.id));
}

export async function preview(config: MailConfig, user: string, id: string) {
  const row = await connection(user, config.provider, id);
  if (!row) return null;
  const access = await refreshAccess(config, user, row);
  const messages = await providers[config.provider].inbox(access);
  if (!await connection(user, config.provider, id)) return null;
  const canAnalyze = aiConfigured() && readGrant(config, user, row).bodyAccess;
  const titles = new Map<string, { title: string; message: string }>();
  for (const message of messages) {
    const title = cleanTitle(message.subject);
    if (!title) continue;
    // Stable, scoped, opaque task id makes concurrent confirms idempotent;
    // deleting the task intentionally allows a later re-import.
    const key = fingerprint(config, 'message', user, row.account_key, message.id);
    titles.set(uuid(key, uuid.URL), { title, message: message.id });
  }
  for (const task of await existingTasks(user, [...titles.keys()])) titles.delete(task);
  const expires = Date.now() + 600_000;
  return Array.from(titles, ([task, { title, message }]) => ({
    title, ticket: seal(config, ['preview', user, id], { task, expires }),
    analysisTicket: canAnalyze ? seal(config, ['analysis', user, id], { task, message, expires }) : undefined,
  }));
}

// Only a ticket issued by this account's preview can identify a message.
// Neither raw message IDs nor arbitrary prompts are accepted from the caller.
export async function analyze(config: MailConfig, user: string, id: string, ticket: string, locale?: string) {
  if (!aiConfigured()) return null;
  let data;
  try {
    data = z.object({ task: z.uuid(), message: z.string().min(1).max(1024), expires: z.number() })
      .parse(open(config, ['analysis', user, id], ticket));
  } catch {
    return null;
  }
  const row = await connection(user, config.provider, id);
  if (!row || data.expires <= Date.now() || !readGrant(config, user, row).bodyAccess) return null;
  if ((await existingTasks(user, [data.task])).size) return null;
  const access = await refreshAccess(config, user, row);
  const message = await providers[config.provider].body(access, data.message);
  const timeZone = await getUserTimezone(user);
  if (!await connection(user, config.provider, id) || data.expires <= Date.now()) return null;
  const tasks = await extractTasks(message, timeZone, locale);
  if (!await connection(user, config.provider, id)) return null;

  // Share the first slot with the subject flow. Subsequent slots are stable
  // across retries and edits and each requires its own confirmation.
  const ids = tasks.map((_, index) => index ? uuid(String(index), data.task) : data.task);
  const existing = await existingTasks(user, ids);
  const expires = Date.now() + 600_000;
  return tasks.flatMap((task, index) => existing.has(ids[index]) ? [] : [{
    ...task, ticket: seal(config, ['preview', user, id], { task: ids[index], expires, ai: true }),
  }]);
}

export async function createMailTask(
  config: MailConfig, user: string, id: string, ticket: string, title: string, dueDate: string | null = null,
) {
  const text = cleanTitle(title);
  if (!text) return null;
  let task: string;
  try {
    const data = z.object({ task: z.uuid(), expires: z.number(), ai: z.boolean().optional() }).parse(
      open(config, ['preview', user, id], ticket),
    );
    if (data.expires <= Date.now() || (dueDate !== null && !data.ai)) return null;
    task = data.task;
  } catch {
    return null;
  }
  // Authorize and insert in one statement. A stale preview after reconnect or
  // disconnect is not sufficient. A day only, no time, reminders or calendar export.
  const [saved] = await rows<{ id: string }>(
    'INSERT INTO tasks (id, title, due_date, user_id, source) SELECT $1,$2,$3,user_id,provider FROM mail_connections ' +
    'WHERE id = $4 AND user_id = $5 AND provider = $6 ON CONFLICT (id) DO NOTHING RETURNING id',
    [task, text, dueDate, id, user, config.provider],
  );
  if (saved && hasIO()) getIO().to('user:' + user).emit('task:changed', { source: config.provider });
  return saved ?? null;
}
