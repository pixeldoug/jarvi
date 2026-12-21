import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import { isPostgreSQL } from '../../../database';
import { readGrant, refreshAccess } from '../connections';
import { fingerprint, open, seal } from '../secrets';
import { connection, rows, transaction, type Connection, type MailQuery } from '../store';
import { ReadFailure } from '../arrivals';
import { day, historyId, pushConfig, type PushConfig } from './config';
import { mailConfig } from '../providers';

export interface Watch {
  user_id: string;
  connection_id: string;
  generation: string;
  mailbox: string;
  policy: string;
  checkpoint: string;
  hint: string;
  paused: string | null;
  failures: number;
  lease: string;
  retry_at: number | string;
}

const state = z.object({
  cursor: historyId.nullable(),
  // Stored encrypted with the cursor, including the retry budget across restarts.
  lag: z.object({ hint: historyId, attempts: z.number().int().nonnegative() }).optional(),
  renew: z.number().int(),
  expiration: z.number().int(),
  items: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/),
    subject: z.string().max(200),
    until: z.number().int(),
    rejected: z.array(z.uuid()).max(20).optional(),
    analysis: z.array(z.object({ task: z.uuid(), title: z.string().min(1).max(200),
      dueDate: z.iso.date().nullable() })).max(3).optional(),
  })).max(100),
});
export type Checkpoint = z.infer<typeof state>;

function context(row: Pick<Watch, 'policy' | 'user_id' | 'connection_id' | 'generation' | 'mailbox'>, kind: string) {
  return [kind, row.policy, row.user_id, row.connection_id, row.generation, row.mailbox];
}

export function decode(config: PushConfig, row: Watch) {
  return state.parse(open(config.mail, context(row, 'checkpoint'), row.checkpoint));
}

export function encode(config: PushConfig, row: Watch, data: Checkpoint) {
  return seal(config.mail, context(row, 'checkpoint'), state.parse(data));
}

const mailboxKey = (config: PushConfig, email: string) => fingerprint(config.mail, 'gmail-watch', email.toLowerCase());

export async function enable(user: string, id: string, consent: boolean, now = Date.now()) {
  const config = pushConfig();
  if (!config || consent !== true) return false;
  // Both opt-in and opt-out lock the connection before touching the watch.
  // A stop cannot return while an older opt-in can still create a watch.
  return transaction(async query => {
    const [grant] = await query<Connection>(
      'SELECT id,account_key,sealed FROM mail_connections WHERE user_id=$1 AND provider=$2 AND id=$3' +
      (isPostgreSQL() ? ' FOR UPDATE' : ''), [user, 'gmail', id]);
    if (!grant) return false;
    const { email } = readGrant(config.mail, user, grant);
    if (!email || !z.email().safeParse(email).success) return false;
    const mailbox = mailboxKey(config, email);
    const generation = randomUUID();
    const row = { user_id: user, connection_id: id, generation, mailbox, policy: config.policy };
    const checkpoint = seal(config.mail, context(row, 'checkpoint'), {
      cursor: null, expiration: 0, renew: 0, items: [],
    });
    // Exclusive per Google mailbox within this deployment.
    const saved = await query(
      "INSERT INTO mail_gmail_watches (generation, mailbox, policy, checkpoint, due_at, hint, user_id, connection_id) " +
      "SELECT $1,$2,$3,$4,$5,'',user_id,id FROM mail_connections WHERE id=$6 AND user_id=$7 AND provider='gmail' " +
      "ON CONFLICT DO NOTHING RETURNING generation", [generation, mailbox, config.policy, checkpoint, now, id, user]);
    if (saved.length) return true;
    // A new opt-in may replace a suspended configuration for this owner.
    const replaced = await query(
      "UPDATE mail_gmail_watches SET generation=$1,policy=$2,checkpoint=$3,due_at=$4,hint='',retry_at=0," +
      "failures=0,paused=NULL,lease=NULL,lease_until=0 WHERE connection_id=$5 AND user_id=$6 AND mailbox=$7 " +
      "AND policy<>$8 AND (paused IS NULL OR paused<>'stopping') RETURNING generation",
      [generation, config.policy, checkpoint, now, id, user, mailbox, config.policy]);
    return replaced.length === 1;
  });
}

export async function disable(user: string, id: string) {
  // Always allow local opt-out, even when the deployment is disabled.
  await transaction(async query => {
    await query('SELECT id FROM mail_connections WHERE user_id=$1 AND provider=$2 AND id=$3' +
      (isPostgreSQL() ? ' FOR UPDATE' : ''), [user, 'gmail', id]);
    await query('DELETE FROM mail_gmail_watches WHERE user_id=$1 AND connection_id=$2', [user, id]);
  });
}

// Fence new work before calling users.stop. An already-started Gmail request
// has a ten-second timeout; wait it out before stopping the remote watch.
// Keep the paused row until a disconnect removes its connection, so another
// opt-in cannot race between the remote stop and local deletion.
async function beginStop(user: string, id: string) {
  return transaction(async query => {
    const [grant] = await query('SELECT id FROM mail_connections WHERE user_id=$1 AND provider=$2 AND id=$3' +
      (isPostgreSQL() ? ' FOR UPDATE' : ''), [user, 'gmail', id]);
    if (!grant) return null;
    const [watch] = await query<{ lease_until: number | string }>(
      'UPDATE mail_gmail_watches SET paused=$1 WHERE user_id=$2 AND connection_id=$3 RETURNING lease_until',
      ['stopping', user, id]);
    return watch ? Number(watch.lease_until) > Date.now() : null;
  });
}

export async function stopWatch(user: string, id: string, disconnecting = false) {
  const leased = await beginStop(user, id);
  if (leased === null) return { hadWatch: false, remoteStopped: true };
  if (leased) await delay(11_000);
  let remoteStopped = false;
  try {
    const config = mailConfig('gmail');
    const grant = await connection(user, 'gmail', id);
    if (config && grant) {
      const access = await refreshAccess(config, user, grant);
      const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/stop', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: 'Bearer ' + access },
      });
      remoteStopped = response.ok;
      await response.body?.cancel();
    }
  } catch {
    // Local stop remains authoritative even if Google is unavailable.
  }
  if (!disconnecting) await disable(user, id);
  return { hadWatch: true, remoteStopped };
}

export async function review(user: string, id: string, now = Date.now()) {
  const config = pushConfig();
  const [row] = await rows<Watch>('SELECT * FROM mail_gmail_watches WHERE user_id=$1 AND connection_id=$2',
    [user, id]);
  if (!row) return { enabled: false, suggestions: [] };
  if (!config) return { enabled: true, paused: 'configuration', suggestions: [] };
  // Never open a checkpoint sealed for a different delivery configuration.
  if (row.policy !== config.policy) return { enabled: true, paused: 'configuration', suggestions: [] };
  const grant = await connection(user, 'gmail', id);
  if (!grant) return null;
  const data = decode(config, row);
  const rejected = new Set(data.items.flatMap(item => item.rejected ?? []));
  const liveItems = data.items.filter(item => item.until > now);
  const { suggestionsFromSubjects } = await import('../tasks');
  const subjects = row.paused ? [] : (await suggestionsFromSubjects(
    config.mail, user, grant, liveItems.filter(item => !item.analysis?.length), row.generation,
  )).filter(item => !rejected.has(item.id));
  const derived = liveItems.flatMap(item => (item.analysis ?? []).filter(task => !rejected.has(task.task))
    .map(task => ({ id: task.task, title: task.title, dueDate: task.dueDate, analysisTicket: undefined, ticket: seal(config.mail,
      ['preview', user, id], { task: task.task, expires: Date.now() + 600_000,
        ai: true, watch: row.generation, message: item.id }) })));
  const existing = derived.length ? await rows<{ id: string }>('SELECT id FROM tasks WHERE user_id=$1 AND id IN (' +
    derived.map((_, index) => '$' + (index + 2)).join(',') + ')', [user, ...derived.map(task => task.id)]) : [];
  const confirmed = new Set(existing.map(task => task.id));
  const suggestions = row.paused ? [] : [...subjects, ...derived.filter(task => !confirmed.has(task.id))];
  if (!(await rows('SELECT 1 FROM mail_gmail_watches WHERE generation=$1', [row.generation])).length) return null;
  return { enabled: true, paused: row.paused, expiresAt: data.expiration || null,
    retryAt: Number(row.retry_at) > now ? Number(row.retry_at) : null, suggestions };
}

// Persist only derived titles and dates, never the message body. A concurrent
// analysis or stop is resolved under the same connection/watch locks.
export async function saveAnalysis(user: string, id: string, generation: string, message: string,
  drafts: { task: string; title: string; dueDate: string | null }[]) {
  const config = pushConfig();
  if (!config) return null;
  const validated = state.shape.items.element.shape.analysis.unwrap().parse(drafts);
  return transaction(async query => {
    const [grant] = await query<Connection>('SELECT id,account_key,sealed FROM mail_connections WHERE user_id=$1 AND provider=$2 AND id=$3' +
      (isPostgreSQL() ? ' FOR UPDATE' : ''), [user, 'gmail', id]);
    if (!grant) return null;
    const [row] = await query<Watch>('SELECT * FROM mail_gmail_watches WHERE user_id=$1 AND connection_id=$2 ' +
      'AND generation=$3 AND policy=$4 AND paused IS NULL' + (isPostgreSQL() ? ' FOR UPDATE' : ''),
      [user, id, generation, config.policy]);
    if (!row) return null;
    const data = decode(config, row);
    const item = data.items.find(item => item.id === message && item.until > Date.now());
    const base = uuid(fingerprint(config.mail, 'message', user, grant.account_key, message), uuid.URL);
    if (!item || item.rejected?.includes(base)) return null;
    if (item.analysis) return item.analysis;
    item.analysis = validated;
    await query('UPDATE mail_gmail_watches SET checkpoint=$1 WHERE generation=$2', [encode(config, row, data), generation]);
    return validated;
  });
}

export async function reviewAll(user: string, now = Date.now()) {
  if (!pushConfig()) return [];
  const watches = await rows<{ connection_id: string }>(
    'SELECT connection_id FROM mail_gmail_watches WHERE user_id=$1 AND paused IS NULL ORDER BY connection_id', [user]);
  const result = [];
  for (const watch of watches) {
    const state = await review(user, watch.connection_id, now);
    for (const suggestion of state?.suggestions ?? []) result.push({ accountId: watch.connection_id, ...suggestion });
  }
  return result;
}

export async function rejectSuggestion(user: string, id: string, ticket: string, now = Date.now()) {
  const config = pushConfig();
  if (!config) return false;
  let claim: { task: string; expires: number; watch: string; message: string };
  try {
    claim = z.object({ task: z.uuid(), expires: z.number(), watch: z.uuid(),
      message: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/) })
      .parse(open(config.mail, ['preview', user, id], ticket));
  } catch { return false; }
  if (claim.expires <= now) return false;
  return transaction(async query => {
    const [grant] = await query('SELECT id FROM mail_connections WHERE user_id=$1 AND provider=$2 AND id=$3' +
      (isPostgreSQL() ? ' FOR UPDATE' : ''), [user, 'gmail', id]);
    if (!grant) return false;
    const [row] = await query<Watch>('SELECT * FROM mail_gmail_watches WHERE user_id=$1 AND connection_id=$2 ' +
      'AND generation=$3 AND policy=$4 AND paused IS NULL' + (isPostgreSQL() ? ' FOR UPDATE' : ''),
      [user, id, claim.watch, config.policy]);
    if (!row || claim.expires <= Date.now()) return false;
    const data = decode(config, row);
    const item = data.items.find(item => item.id === claim.message && item.until > Date.now());
    if (!item) return false;
    if (!item.rejected?.includes(claim.task)) item.rejected = [...(item.rejected ?? []), claim.task];
    await query('UPDATE mail_gmail_watches SET checkpoint=$1 WHERE generation=$2', [encode(config, row, data), row.generation]);
    return true;
  });
}

export async function recover(user: string, id: string, acknowledgeGap: boolean, now = Date.now()) {
  const config = pushConfig();
  if (!config) return false;
  return transaction(async query => {
    const [grant] = await query('SELECT id FROM mail_connections WHERE user_id=$1 AND provider=$2 AND id=$3' +
      (isPostgreSQL() ? ' FOR UPDATE' : ''), [user, 'gmail', id]);
    if (!grant) return false;
    const [row] = await query<Watch>('SELECT * FROM mail_gmail_watches WHERE user_id=$1 AND connection_id=$2' +
      (isPostgreSQL() ? ' FOR UPDATE' : ''), [user, id]);
    if (!row || row.policy !== config.policy || !['gap', 'failed', 'capacity'].includes(row.paused ?? '') ||
        (['gap', 'capacity'].includes(row.paused ?? '') && !acknowledgeGap)) return false;
    const fresh = { ...row, generation: randomUUID() };
    const old = decode(config, row);
    const data = row.paused === 'gap' || row.paused === 'capacity' ? { cursor: null, expiration: 0, renew: 0, items: [] } :
      { ...old, expiration: 0, renew: 0, lag: undefined };
    const [saved] = await query('UPDATE mail_gmail_watches SET generation=$1,checkpoint=$2,paused=NULL,' +
      "failures=0,retry_at=0,due_at=$3,hint='',lease=NULL,lease_until=0 WHERE generation=$4 RETURNING generation",
      [fresh.generation, encode(config, fresh, data), now, row.generation]);
    return Boolean(saved);
  });
}

export function lastHint(config: PushConfig, row: Watch) {
  return row.hint ? historyId.parse(open(config.mail, context(row, 'hint'), row.hint)) : '0';
}

export async function signal(config: PushConfig, email: string, cursor: string, now: number) {
  const mailbox = mailboxKey(config, email);
  for (let attempt = 0; attempt < 3; attempt++) {
    const [row] = await rows<Watch>(
      'SELECT * FROM mail_gmail_watches WHERE mailbox=$1 AND policy=$2 AND paused IS NULL', [mailbox, config.policy]);
    if (!row) return;
    const last = lastHint(config, row);
    const current = decode(config, row).cursor ?? '0';
    if (BigInt(cursor) <= BigInt(last) || BigInt(cursor) <= BigInt(current)) return;
    // Only mark work due. A hint can never advance the committed cursor.
    const due = now + 1_000;
    const touched = await rows('UPDATE mail_gmail_watches SET hint=$1, due_at=CASE WHEN due_at>$2 THEN $3 ELSE due_at END ' +
      'WHERE generation=$4 AND hint=$5 AND paused IS NULL RETURNING generation',
    [seal(config.mail, context(row, 'hint'), cursor), due, due, row.generation, row.hint]);
    if (touched.length) return true;
  }
  throw new Error('Concurrent signal');
}

const leaseMs = 180_000;

// Claim with a single conditional write on both database engines. Only the
// lease holder can persist results. A crashed worker loses its lease.
export async function claim(config: PushConfig, now: number) {
  const [row] = await rows<Watch>('UPDATE mail_gmail_watches SET lease=$1, lease_until=$2 ' +
    'WHERE generation=(SELECT generation FROM mail_gmail_watches WHERE policy=$3 AND paused IS NULL ' +
    'AND due_at<=$4 AND retry_at<=$5 AND lease_until<=$6 ORDER BY due_at, generation LIMIT 1) ' +
    'AND lease_until<=$7 AND paused IS NULL AND retry_at<=$8 AND due_at<=$9 RETURNING *',
  [randomUUID(), now + leaseMs, config.policy, now, now, now, now, now, now]);
  return row;
}

// A notification can be due before the previous round's cooldown ends.
// Only look ahead as far as the next periodic sweep.
export async function nextWorkAt(config: PushConfig, before: number) {
  const greatest = isPostgreSQL() ? 'GREATEST' : 'MAX';
  const [row] = await rows<{ at_ms: string | number | null }>(
    'SELECT MIN(' + greatest + '(due_at,retry_at,lease_until)) AS at_ms FROM mail_gmail_watches ' +
    'WHERE policy=$1 AND paused IS NULL AND due_at<=$2', [config.policy, before]);
  return row.at_ms === null ? undefined : Number(row.at_ms);
}

type Query = MailQuery;
class WindowChanged extends Error {}

// BEGIN IMMEDIATE already serializes SQLite writers. On Postgres take the
// row lock before reading the clock so time spent waiting counts as well.
async function lockedUntil(query: Query, row: Watch) {
  const [live] = await query('SELECT lease_until FROM mail_gmail_watches WHERE generation=$1 AND lease=$2 AND paused IS NULL' +
    (isPostgreSQL() ? ' FOR UPDATE' : ''), [row.generation, row.lease]) as { lease_until: number | string }[];
  return Number(live?.lease_until ?? 0);
}

class LeaseExpired extends Error {}

// Keep only the conditional database write inside this transaction, never I/O
// to Gmail. Failing the second check rolls the entire update back.
export async function writeOwned(
  row: Watch, clock: () => number, write: (query: Query, now: number) => Promise<unknown[]>,
) {
  try {
    return await transaction(async query => {
      const until = await lockedUntil(query, row);
      const now = clock();
      if (until <= now || pushConfig()?.policy !== row.policy) return false;
      const result = await write(query, now);
      if (clock() >= until) throw new LeaseExpired();
      return result.length === 1;
    });
  } catch (error) {
    if (error instanceof LeaseExpired) return false;
    throw error;
  }
}

// Reserve all buckets or none. Never keep a transaction open across provider
// I/O. Once admitted, even a failed provider request counts toward the cap.
async function reserveAll(query: Query, row: Watch, clock: () => number, watch: boolean) {
  const until = await lockedUntil(query, row);
  const now = clock();
  if (until <= now) throw new ReadFailure('revoked');
  function validate() {
    const at = clock();
    if (at >= until) throw new ReadFailure('revoked');
    // Every daily boundary is also a minute boundary. Retry the entire
    // transaction if any counter wait took us into another window.
    if (Math.floor(at / 60_000) !== Math.floor(now / 60_000)) throw new WindowChanged();
    return at;
  }

  async function spend(key: string, limit: number, window: number) {
    const boundary = now - now % window + window;
    const charged = await query('INSERT INTO mail_gmail_usage (bucket,boundary,spent) VALUES ($1,$2,1) ' +
      'ON CONFLICT(bucket,boundary) DO UPDATE SET spent=mail_gmail_usage.spent+1 ' +
      'WHERE mail_gmail_usage.spent<$3 RETURNING spent', [key, boundary, limit]);
    // Even a rejected upsert may have waited on another replica.
    const at = validate();
    if (!charged.length) throw new ReadFailure('transient', boundary - at);
  }

  // Always acquire shared counters in the same order on every replica.
  if (watch) await spend('watch:' + row.mailbox, 4, day);
  await spend('account:' + row.mailbox, 288, day);
  await spend('global', 2_880, day);
  await spend('minute', 150, 60_000);

  // Renew only a live lease, after waiting for the counters. An abandoned
  // watch still becomes available within three minutes of its last request.
  const at = validate();
  if (pushConfig()?.policy !== row.policy) throw new ReadFailure('revoked');
  if (until - at <= leaseMs / 2) {
    const extended = await query(
      'UPDATE mail_gmail_watches SET lease_until=$1 WHERE generation=$2 AND lease=$3 AND lease_until>$4 RETURNING generation',
      [at + leaseMs, row.generation, row.lease, at],
    );
    if (!extended.length) throw new ReadFailure('revoked');
    validate();
  }
}

export async function reserve(row: Watch, clock: () => number, watch = false) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (pushConfig()?.policy !== row.policy) throw new ReadFailure('revoked');
    try {
      return await transaction(query => reserveAll(query, row, clock, watch));
    } catch (error) {
      if (!(error instanceof WindowChanged)) throw error;
    }
  }
  throw new ReadFailure('transient');
}
