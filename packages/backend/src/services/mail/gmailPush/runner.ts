import { z } from 'zod';
import { getIO, hasIO } from '../../../utils/ioManager';
import { gmailChanges, ReadFailure } from '../arrivals';
import { readJson } from '../body';
import { readGrant, refreshAccess } from '../connections';
import { MailAuthorizationRevoked } from '../providers';
import { connection, rows } from '../store';
import { cleanTitle, pendingSubjects } from '../tasks';
import { day, hour, historyId, pushConfig, type PushConfig } from './config';
import {
  claim, decode, encode, lastHint, nextWorkAt, reserve, writeOwned, type Checkpoint, type Watch,
} from './watchStore';

const catchUpDelays = [5_000, 15_000, 45_000];
const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const profile = z.object({ emailAddress: z.email(), historyId });
const watch = z.object({ historyId, expiration: z.string().regex(/^\d{13}$/).transform(Number) });
const history = z.object({
  historyId, nextPageToken: z.string().min(1).max(2048).optional(),
  history: z.array(z.object({ messagesAdded: z.array(z.object({ message: z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/), labelIds: z.array(z.string()).nullish(),
  }) })).optional() })).optional(),
});
const detail = z.object({
  labelIds: z.array(z.string()).nullish(),
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).optional(),
});

function retryAfter(value: string | null, now: number) {
  if (!value) return 0;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isSafeInteger(delay) && delay > 0 ? delay : 0;
}

async function sync(config: PushConfig, row: Watch, data: Checkpoint, clock: () => number) {
  const grant = await connection(row.user_id, 'gmail', row.connection_id);
  if (!grant) throw new ReadFailure('revoked');
  const email = readGrant(config.mail, row.user_id, grant).email;
  const access = await refreshAccess(config.mail, row.user_id, grant, () => reserve(row, clock));

  // Fixed Gmail origin and fixed operations. Neither a continuation URL nor
  // a message body, attachment, mutation or AI call can be requested here.
  async function request(path: string) {
    const registering = path === 'watch';
    await reserve(row, clock, registering);
    const response = await fetch(base + path, {
      method: registering ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: 'Bearer ' + access, ...(registering ? { 'Content-Type': 'application/json' } : {}) },
      ...(registering ? { body: JSON.stringify({
        topicName: config.topic, labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE',
      }) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 && path.startsWith('messages/')) return null;
      if (response.status === 404 && path.startsWith('history?')) throw new ReadFailure('gap');
      if (response.status === 401) throw new ReadFailure('revoked');
      throw new ReadFailure('transient', retryAfter(response.headers.get('retry-after'), clock()));
    }
    return readJson(response, 512 * 1024);
  }

  // Persist the initial baseline BEFORE requesting watch. A crash, duplicate
  // immediate notification or renewal cannot move the old cursor forward.
  async function saveProgress() {
    const saved = await writeOwned(row, clock, async (query, now) => {
      const [live] = await query<{ checkpoint: string }>('SELECT checkpoint FROM mail_gmail_watches WHERE generation=$1', [row.generation]);
      if (!live) return [];
      const decisions = new Map(decode(config, { ...row, checkpoint: live.checkpoint }).items.map(item => [item.id, item]));
      const merged = { ...data, items: data.items.map(item => ({ ...item,
        rejected: decisions.get(item.id)?.rejected ?? item.rejected,
        analysis: decisions.get(item.id)?.analysis ?? item.analysis })) };
      return query('UPDATE mail_gmail_watches SET checkpoint=$1 WHERE generation=$2 AND lease=$3 AND lease_until>$4 RETURNING generation',
        [encode(config, row, merged), row.generation, row.lease, now]);
    });
    if (!saved) throw new ReadFailure('revoked');
  }
  if (!data.cursor) {
    const initial = profile.parse(await request('profile?fields=emailAddress,historyId'));
    if (!email || initial.emailAddress.toLowerCase() !== email.toLowerCase()) throw new ReadFailure('revoked');
    data.cursor = initial.historyId;
    await saveProgress();
  }
  if (data.renew <= clock()) {
    const result = watch.parse(await request('watch'));
    const now = clock();
    if (result.expiration < now + 60_000 || result.expiration > now + 8 * day) throw new ReadFailure('transient');
    data.expiration = result.expiration;
    data.renew = now + Math.min(day, Math.floor((result.expiration - now) * 0.8));
    await saveProgress();
  }
  const reader = gmailChanges(async (startHistoryId, pageToken) => {
    const params = new URLSearchParams({
      startHistoryId, historyTypes: 'messageAdded', labelId: 'INBOX', maxResults: '50',
      fields: 'historyId,nextPageToken,history(messagesAdded(message(id,labelIds)))',
      ...(pageToken ? { pageToken } : {}),
    });
    return history.parse(await request('history?' + params));
  }, async id => {
    const value = await request('messages/' + id + '?format=metadata&metadataHeaders=Subject&fields=labelIds,payload/headers(name,value)');
    if (!value) return null;
    const message = detail.parse(value);
    const subject = message.payload?.headers?.find(h => h.name.toLowerCase() === 'subject')?.value ?? '';
    return { inbox: message.labelIds?.includes('INBOX') === true, subject: cleanTitle(subject) };
  });
  // request() above reserves each actual operation against shared DB quotas.
  const batch = await reader(data.cursor, () => {});
  const now = clock();
  const pending = new Map(data.items.filter(item => item.until > now).map(item => [item.id, item]));
  for (const item of batch.messages) {
    if (item.subject && !pending.has(item.id)) pending.set(item.id, { ...item, until: now + day });
  }
  const unconfirmed = await pendingSubjects(config.mail, row.user_id, grant, [...pending.values()]);
  if (unconfirmed.size > 100) throw new ReadFailure('capacity');
  // A valid notification can precede visibility in history.list. Retry a
  // bounded number of times per distinct hint, without trusting it as a cursor.
  const hint = lastHint(config, row);
  const behind = BigInt(hint) > BigInt(batch.cursor);
  const attempts = data.lag?.hint === hint ? data.lag.attempts : 0;
  const delay = behind ? catchUpDelays[attempts] ?? hour : hour;
  const lag = behind ? { hint, attempts: Math.min(attempts + 1, catchUpDelays.length) } : undefined;
  const next = { ...data, cursor: batch.cursor, items: [...unconfirmed.values()], lag };
  // If a different hint arrived during the read, leave a second run due.
  return writeOwned(row, clock, async (query, finished) => {
    const [live] = await query<{ checkpoint: string }>('SELECT checkpoint FROM mail_gmail_watches WHERE generation=$1', [row.generation]);
    if (!live) return [];
    const decisions = new Map(decode(config, { ...row, checkpoint: live.checkpoint }).items.map(item => [item.id, item]));
    const merged = { ...next, items: next.items.map(item => ({ ...item,
      rejected: decisions.get(item.id)?.rejected ?? item.rejected,
      analysis: decisions.get(item.id)?.analysis ?? item.analysis })) };
    return query('UPDATE mail_gmail_watches SET checkpoint=$1, due_at=CASE WHEN hint=$2 THEN CAST($3 AS BIGINT) ELSE CAST($4 AS BIGINT) END, ' +
      'failures=0,retry_at=$5,lease=NULL,lease_until=0 WHERE generation=$6 AND lease=$7 AND lease_until>$8 RETURNING generation',
      [encode(config, row, merged), row.hint, Math.min(finished + delay, data.renew), finished + 5_000,
        finished + 5_000, row.generation, row.lease, finished]);
  });
}

export async function runOne(clock = Date.now) {
  const config = pushConfig();
  if (!config) return false;
  const row = await claim(config, clock());
  if (!row) return false;
  let data: Checkpoint | undefined;
  try {
    data = decode(config, row);
    const synced = await sync(config, row, data, clock);
    if (synced && hasIO()) getIO().to('user:' + row.user_id).emit('mail:suggestions-changed', {});
    return synced;
  } catch (err) {
    const failure = err instanceof ReadFailure ? err : null;
    const paused = err instanceof MailAuthorizationRevoked ? 'revoked' :
      failure && failure.kind !== 'transient' ? failure.kind : row.failures >= 7 ? 'failed' : null;
    const delay = Math.max(failure?.retryMs ?? 0, Math.min(hour, 30_000 * 2 ** Math.min(7, row.failures)));
    return writeOwned(row, clock, async (query, now) => {
      // Drop expired items on transient failures and all subjects on a pause.
      const [live] = await query<{ checkpoint: string }>('SELECT checkpoint FROM mail_gmail_watches WHERE generation=$1', [row.generation]);
      const current = live && decode(config, { ...row, checkpoint: live.checkpoint });
      const filtered = current && encode(config, row, { ...current,
        items: paused ? [] : current.items.filter(item => item.until > now) });
      return query('UPDATE mail_gmail_watches SET paused=$1, failures=failures+1, retry_at=$2, lease=NULL, lease_until=0, ' +
        'checkpoint=COALESCE($3,checkpoint) WHERE generation=$4 AND lease=$5 AND lease_until>$6 RETURNING generation',
      [paused, now + delay, filtered ?? null, row.generation, row.lease, now]);
    });
  }
}

// Events wake the local process. A slow sweep recovers lost wake-ups,
// process restarts and events handled on a different replica.
let wake: (() => void) | undefined;
export function wakeGmailMonitor() { wake?.(); }

export function startGmailMonitor() {
  if (!pushConfig() || wake) return;
  let running = false;
  let cleanup = 0;
  let notified = false;
  let timer: NodeJS.Timeout | undefined;
  let scheduled = Infinity;

  function schedule(at: number) {
    if (wake !== notify || at >= scheduled) return;
    if (timer) clearTimeout(timer);
    scheduled = at;
    timer = setTimeout(() => {
      timer = undefined;
      scheduled = Infinity;
      void sweep(true);
    }, Math.max(1, at - Date.now()));
    timer.unref();
  }

  function notify() {
    if (running) notified = true;
    else schedule(Date.now() + 1_250);
  }

  async function sweep(triggered = false) {
    const config = pushConfig();
    if (!config || wake !== notify) return;
    if (running) {
      if (triggered) notified = true;
      return;
    }
    running = true;
    notified = false;
    try {
      if (Date.now() >= cleanup) {
        await rows('DELETE FROM mail_gmail_usage WHERE boundary<=$1', [Date.now()]);
        cleanup = Date.now() + hour;
      }
      let processed = 0;
      while (wake === notify && processed < 4 && await runOne()) processed++;
      // A fast wake-up can precede retry_at. Re-arm for the earliest
      // eligible mailbox without adding a second query to idle sweeps.
      if (triggered || processed || notified) {
        const horizon = Date.now() + 60_000;
        const next = await nextWorkAt(config, horizon);
        if (next !== undefined && next < horizon) schedule(Math.max(next, Date.now() + 1_250));
      }
    } catch {
      console.warn('[mail] Gmail monitor temporarily unavailable');
    } finally {
      running = false;
      if (notified && wake === notify) notify();
    }
  }

  wake = notify;
  const fallback = setInterval(() => void sweep(), 60_000);
  fallback.unref();
  void sweep(true); // Include a pending cooldown inherited after restart.
  return () => {
    if (wake === notify) wake = undefined;
    clearInterval(fallback);
    if (timer) clearTimeout(timer);
  };
}
