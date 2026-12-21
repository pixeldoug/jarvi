import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import { getIO, hasIO } from '../../utils/ioManager';
import { getUserTimezone } from '../reminderService';
import { recordTaskCreated } from '../taskTelemetry';
import { isPostgreSQL } from '../../database';
import { aiConfigured, extractTasks } from './analysis';
import { pushConfig } from './gmailPush/config';
import { saveAnalysis } from './gmailPush/watchStore';
import { readGrant, refreshAccess } from './connections';
import { providers, type MailConfig } from './providers';
import { fingerprint, open, seal } from './secrets';
import { connection, rows, transaction, withPreview, type Connection } from './store';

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
  return withPreview(id, async signal => {
    const active = async () => Boolean(await connection(user, config.provider, id)) && !signal.aborted;
    if (!await active()) return null;
    const messages = await providers[config.provider].inbox(access, active, signal);
    if (!await active()) return null;
    return suggestionsFromSubjects(config, user, row, messages);
  });
}

// Share the subject task identity between checkpoint capacity and review.
// A replayed message with an existing task must not consume a pending slot.
export async function pendingSubjects<T extends { id: string; subject: string;
  analysis?: { task: string }[]; rejected?: string[] }>(
  config: MailConfig, user: string, row: Connection, messages: T[],
) {
  const pending = new Map<string, T>();
  for (const message of messages) {
    const key = fingerprint(config, 'message', user, row.account_key, message.id);
    pending.set(uuid(key, uuid.URL), message);
  }
  const ids = [...pending.entries()].flatMap(([base, message]) =>
    [base, ...(message.analysis ?? []).map(task => task.task)]);
  const existing = await existingTasks(user, ids);
  for (const [base, message] of pending) {
    if (message.analysis?.length) {
      const undecided = message.analysis.some(task =>
        !existing.has(task.task) && !message.rejected?.includes(task.task));
      if (!undecided && !message.rejected?.length) pending.delete(base);
    } else if (existing.has(base)) pending.delete(base);
  }
  return pending;
}

// Only call with metadata produced by the trusted reader for this grant.
// Keep the same task IDs, ticket lifetime and body permission in both flows.
export async function suggestionsFromSubjects(
  config: MailConfig, user: string, row: Connection, messages: { id: string; subject: string }[], watch?: string,
) {
  const id = row.id;
  const canAnalyze = aiConfigured() && readGrant(config, user, row).bodyAccess;
  const titles = await pendingSubjects(config, user, row, messages
    .map(message => ({ id: message.id, subject: cleanTitle(message.subject) }))
    .filter(message => message.subject));
  const expires = Date.now() + 600_000;
  return Array.from(titles, ([task, { subject: title, id: message }]) => ({
    id: task, title, ticket: seal(config, ['preview', user, id], { task, expires, watch, ...(watch ? { message } : {}) }),
    analysisTicket: canAnalyze ? seal(config, ['analysis', user, id], { task, message, expires, watch }) : undefined,
  }));
}

// Only a ticket issued by this account's preview can identify a message.
// Neither raw message IDs nor arbitrary prompts are accepted from the caller.
export async function analyze(config: MailConfig, user: string, id: string, ticket: string, locale?: string) {
  if (!aiConfigured()) return null;
  let data;
  try {
    data = z.object({ task: z.uuid(), message: z.string().min(1).max(1024), expires: z.number(), watch: z.uuid().optional() })
      .parse(open(config, ['analysis', user, id], ticket));
  } catch {
    return null;
  }
  const row = await connection(user, config.provider, id);
  if (!row || data.expires <= Date.now() || !readGrant(config, user, row).bodyAccess) return null;
  const active = async () => {
    if (!data.watch) return true;
    const policy = pushConfig()?.policy;
    if (!policy) return false;
    const [watch] = await rows<{ checkpoint: string; mailbox: string }>('SELECT checkpoint,mailbox FROM mail_gmail_watches WHERE generation=$1 AND connection_id=$2 ' +
      'AND user_id=$3 AND policy=$4 AND paused IS NULL', [data.watch, id, user, policy]);
    if (!watch) return false;
    const checkpoint = z.object({ items: z.array(z.object({ id: z.string(), until: z.number(), rejected: z.array(z.uuid()).optional() })) })
      .parse(open(config, ['checkpoint', policy, user, id, data.watch, watch.mailbox], watch.checkpoint));
    const item = checkpoint.items.find(item => item.id === data.message && item.until > Date.now());
    return !!item && !item.rejected?.includes(data.task);
  };
  if ((await existingTasks(user, [data.task])).size || !await active()) return null;
  const access = await refreshAccess(config, user, row);
  if (data.expires <= Date.now() || !await active() || !await connection(user, config.provider, id)) return null;
  const message = await providers[config.provider].body(access, data.message);
  const timeZone = await getUserTimezone(user);
  if (!await connection(user, config.provider, id) || data.expires <= Date.now() || !await active()) return null;
  const tasks = await extractTasks(message, timeZone, locale);
  if (!await connection(user, config.provider, id) || !await active()) return null;

  // Share the first slot with the subject flow. Subsequent slots are stable
  // across retries and edits and each requires its own confirmation.
  const ids = tasks.map((_, index) => index ? uuid(String(index), data.task) : data.task);
  const saved = data.watch ? await saveAnalysis(user, id, data.watch, data.message,
    tasks.map((task, index) => ({ task: ids[index], ...task }))) :
    tasks.map((task, index) => ({ task: ids[index], ...task }));
  if (!saved) return null;
  const existing = await existingTasks(user, saved.map(task => task.task));
  const expires = Date.now() + 600_000;
  return saved.flatMap(task => existing.has(task.task) ? [] : [{
    title: task.title, dueDate: task.dueDate, id: task.task,
    ticket: seal(config, ['preview', user, id], {
      task: task.task, expires, ai: true, watch: data.watch,
      ...(data.watch ? { message: data.message } : {}),
    }),
  }]);
}

export async function createMailTask(
  config: MailConfig, user: string, id: string, ticket: string, title: string, dueDate: string | null = null,
) {
  const text = cleanTitle(title);
  if (!text) return null;
  let task: string;
  let expires: number;
  let watch: string | undefined;
  let message: string | undefined;
  let ai = false;
  try {
    const data = z.object({ task: z.uuid(), expires: z.number(), ai: z.boolean().optional(),
      watch: z.uuid().optional(), message: z.string().min(1).max(1024).optional() }).parse(
      open(config, ['preview', user, id], ticket),
    );
    if (data.expires <= Date.now() || (dueDate !== null && !data.ai)) return null;
    task = data.task;
    expires = data.expires;
    watch = data.watch;
    message = data.message;
    ai = data.ai === true;
    if (watch && !message) return null;
  } catch {
    return null;
  }
  // Lock the user and connection before checking a watch. A stop locks the
  // same connection first; checking the watch inside the later INSERT would
  // otherwise use a snapshot from before a concurrent stop committed.
  // No provider I/O runs inside this transaction.
  const policy = watch && pushConfig()?.policy;
  if (watch && !policy) return null;
  const saved = await transaction(async query => {
    const lock = isPostgreSQL() ? ' FOR KEY SHARE' : '';
    const [profile] = await query<{ email: string }>('SELECT email FROM users WHERE id=$1' + lock, [user]);
    if (!profile) return null;
    const [grant] = await query<{ id: string }>(
      'SELECT id FROM mail_connections WHERE id=$1 AND user_id=$2 AND provider=$3' + lock,
      [id, user, config.provider]);
    if (!grant || expires <= Date.now()) return null;
    if (watch) {
      if (pushConfig()?.policy !== policy) return null;
      const [active] = await query<{ checkpoint: string; mailbox: string }>('SELECT checkpoint,mailbox FROM mail_gmail_watches WHERE generation=$1 ' +
        'AND connection_id=$2 AND user_id=$3 AND policy=$4 AND paused IS NULL',
      [watch, id, user, policy]);
      if (!active) return null;
      const state = z.object({ items: z.array(z.object({ id: z.string(), until: z.number(), rejected: z.array(z.uuid()).optional(),
        analysis: z.array(z.object({ task: z.uuid() })).optional() })) })
        .parse(open(config, ['checkpoint', policy!, user, id, watch, active.mailbox], active.checkpoint));
      const item = state.items.find(item => item.id === message && item.until > Date.now());
      if (!item || item.rejected?.includes(task)) return null;
      if (ai && !item.analysis?.some(draft => draft.task === task)) return null;
    }
    if (!isPostgreSQL()) {
      // Old SQLite deletes may have left children behind with foreign keys
      // disabled. Clear them only when the task itself no longer exists.
      const existing = await query('SELECT id FROM tasks WHERE id=$1', [task]);
      if (!existing.length) {
        await query('DELETE FROM task_subtasks WHERE task_id=$1 AND user_id=$2', [task, user]);
        await query('DELETE FROM task_reminders WHERE task_id=$1 AND user_id=$2', [task, user]);
        await query('DELETE FROM task_description_versions WHERE task_id=$1 AND user_id=$2', [task, user]);
      }
    }
    const [inserted] = await query<{ id: string }>(
      'INSERT INTO tasks (id,title,due_date,user_id,source) VALUES ($1,$2,$3,$4,$5) ' +
      'ON CONFLICT (id) DO NOTHING RETURNING id', [task, text, dueDate, user, config.provider],
    );
    if (!inserted) return null;
    return { id: inserted.id, email: profile.email };
  });
  if (saved) {
    recordTaskCreated({ userId: user, email: saved.email, source: config.provider, taskId: saved.id,
      hasDueDate: dueDate !== null, hasCategory: false, hasRecurrence: false });
    if (hasIO()) getIO().to('user:' + user).emit('task:changed', { source: config.provider });
  }
  return saved ? { id: saved.id } : null;
}
