import { after, before, beforeEach, it } from 'node:test';
import { once } from 'node:events';
import type { Server } from 'node:http';
import assert from 'node:assert/strict';
import express from 'express';
import { open as openDb } from 'sqlite';
import { Client } from 'pg';
import { getDatabase, getPool, initializeDatabase } from '../../../database';
import { analyze, createMailTask, preview } from '../tasks';
import { callback, complete, refreshAccess, start as startOAuth } from '../connections';
import { seal } from '../secrets';
import { connection, disconnect, rows } from '../store';
import { day, hour, pushConfig, pushPath } from './config';
import { receiver } from './receiver';
import { claim, decode, disable, enable, recover, rejectSuggestion, reserve, review, reviewAll, signal, stopWatch, type Watch } from './watchStore';
import { runOne, startGmailMonitor, wakeGmailMonitor } from './runner';

// Normal invocation always uses SQLite. Only the isolated Docker launcher
// supplies a private Unix socket. Never accept an inherited DATABASE_URL.
const lab = process.env.JARVI_GMAIL_PG_LAB;
const recovering = !!lab && process.env.JARVI_GMAIL_PG_STAGE === 'recover';
async function localDatabase() {
  if (!lab) return 'sqlite::memory:';
  assert.match(lab, /^\/tmp\/jarvi-gmail-pg-[A-Za-z0-9]{6}$/);
  assert.ok(['write', 'recover'].includes(process.env.JARVI_GMAIL_PG_STAGE ?? ''));
  assert.equal(process.env.DATABASE_URL, undefined);
  assert.ok(!Object.keys(process.env).some(key => key.startsWith('PG')));
  const url = 'postgresql://gmail_fixture@localhost:5432/gmail_lab?host=' + encodeURIComponent(lab);
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  assert.equal(client.host, lab);
  await client.connect();
  try {
    const result = await client.query("SELECT current_database() AS name, current_setting('jarvi.lab') AS tag, " +
      "current_user AS owner, inet_server_addr()::text AS address, current_setting('fsync') AS fsync");
    assert.deepEqual(result.rows[0], { name: 'gmail_lab', tag: lab.split('-').pop(), owner: 'gmail_fixture',
      address: '127.0.0.1/32', fsync: 'on' });
  } finally { await client.end(); }
  return url;
}

async function execSql(sql: string) {
  if (lab) await getPool().query(sql);
  else await getDatabase().exec(sql);
}

const originalFetch = global.fetch;
const email = 'ana@example.test';
const user = 'ana';
const id = '11111111-1111-4111-8111-111111111111';
const initial = 90071992547409930n;
let now = 0;
const clock = () => now;
const config = () => pushConfig()!;
const start = () => enable(user, id, true, now);
const run = () => runOne(clock);
const get = async () => (await rows<Watch>('SELECT * FROM mail_gmail_watches WHERE connection_id=$1', [id]))[0];
const checkpoint = async () => decode(config(), await get());
const list = async () => (await review(user, id, now))!.suggestions;
const calls: string[] = [];
const requests: string[] = [];
let server: Server;
let origin: string;
let claims: Record<string, unknown>;
let response: (url: URL) => Response | Promise<Response>;
let invalidGrant = false;
let stopFails = false;
let verified = 0;

function fixture(url: URL): Response {
  const path = url.pathname.split('/me/')[1];
  if (path === 'profile') return Response.json({ emailAddress: email, historyId: String(initial) });
  if (path === 'watch') return Response.json({ historyId: String(initial + 2000n), expiration: String(now + 7 * day) });
  if (path === 'history') {
    const cursor = url.searchParams.get('startHistoryId')!;
    requests.push(cursor);
    assert.equal(url.searchParams.get('historyTypes'), 'messageAdded');
    assert.equal(url.searchParams.get('labelId'), 'INBOX');
    if (cursor === String(initial)) return Response.json({ historyId: String(initial) });
    return Response.json({ historyId: cursor });
  }
  if (path === 'messages/new') {
    assert.equal(url.searchParams.get('format'), 'metadata');
    assert.equal(url.searchParams.get('metadataHeaders'), 'Subject');
    return Response.json({ labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: 'Revisar contrato' }] } });
  }
  throw new Error('Unexpected request');
}

function changes(at: bigint) {
  return Response.json({ historyId: String(at), history: [{ messagesAdded: [
    { message: { id: 'new', labelIds: ['INBOX'] } },
    { message: { id: 'new', labelIds: ['INBOX'] } },
    { message: { id: 'old', labelIds: ['SENT'] } },
  ] }] });
}

async function add(owner: string, key: string, address = email) {
  const account = 'synthetic-' + owner;
  const encrypted = seal(config().mail, ['grant', owner, key, account], { email: address, refresh: 'fixture', bodyAccess: false });
  await rows("INSERT INTO mail_connections(user_id,id,provider,account_key,sealed) VALUES ($1,$2,'gmail',$3,$4)",
    [owner, key, account, encrypted]);
}

before(async () => {
  // node:test isolates test files in separate processes. Always force the
  // private database and discard inherited provider settings before startup.
  for (const name of Object.keys(process.env)) {
    if (/^(MAIL_|GOOGLE_|OPENAI_|POSTHOG_|VITE_|REDIS_|STRIPE_)/.test(name)) delete process.env[name];
  }
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: await localDatabase(),
    MAIL_TOKEN_KEY: 'ab'.repeat(32), FRONTEND_URL: 'https://app.example.test',
    MAIL_GMAIL_CLIENT_ID: 'gmail-fixture', MAIL_GMAIL_CLIENT_SECRET: 'fixture',
    MAIL_GMAIL_REDIRECT_URI: 'https://backend.example.test/api/mail/gmail/callback',
    MAIL_GMAIL_PUSH_PROJECT: 'test-mail', MAIL_GMAIL_PUSH_TOPIC: 'test-events',
    MAIL_GMAIL_PUSH_SUBSCRIPTION: 'test-inbox', MAIL_GMAIL_PUSH_SERVICE_ID: '123456789012345678901',
    MAIL_GMAIL_PUSH_SERVICE_EMAIL: 'synthetic@test-mail.iam.gserviceaccount.com',
  });
  await initializeDatabase();
  if (!recovering) for (const profile of [user, 'bruno']) {
    await rows("INSERT INTO users (id, name, email, password) VALUES ($1,$2,$3,'')", [profile, profile, profile + '@example.test']);
  }
  global.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(init?.redirect, 'error');
    if (url.href === 'https://oauth2.googleapis.com/token') {
      calls.push('token');
      assert.equal((init.body as URLSearchParams).get('refresh_token'), 'fixture');
      if (invalidGrant) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: 'fixture', scope: 'https://www.googleapis.com/auth/gmail.metadata' });
    }
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    const action = url.pathname.split('/me/')[1];
    calls.push(action);
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer fixture');
    if (action === 'watch') {
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), { labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE', topicName: config().topic });
    } else if (action === 'stop') {
      assert.equal(init.method, 'POST');
      return new Response(null, { status: stopFails ? 503 : 204 });
    } else assert.equal(init.method, 'GET');
    return response(url);
  };
  const app = express();
  app.post(pushPath, ...receiver(async (token, audience) => {
    verified++;
    assert.equal(audience, 'https://backend.example.test' + pushPath);
    if (token !== 'simulated.signed.fixture') throw new Error('bad signature');
    return claims;
  }, clock));
  process.env.JWT_SECRET = 'test-only'.repeat(8);
  app.use(express.json());
  app.use('/api/mail', (await import('../../../routes/mailRoutes')).default);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  origin = 'http://127.0.0.1:' + address.port;
});

beforeEach(async () => {
  process.env.MAIL_GMAIL_PUSH_ENABLED = 'true';
  process.env.MAIL_GMAIL_PUSH_BUDGET_APPROVED = 'true';
  now = Date.UTC(2032, 1, 1);
  calls.length = requests.length = verified = 0;
  invalidGrant = false;
  stopFails = false;
  response = fixture;
  claims = { email: config().email, sub: config().subject, aud: config().audience, iss: 'https://accounts.google.com',
    iat: now / 1000, exp: now / 1000 + 3600, email_verified: true };
  if (recovering) return;
  await execSql('DELETE FROM mail_connections; DELETE FROM mail_gmail_usage; DELETE FROM tasks');
  await add(user, id);
});
after(async () => {
  global.fetch = originalFetch;
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (lab && process.env.DATABASE_URL?.startsWith('postgresql:')) await getPool().end();
  else if (server) await getDatabase().close();
});

function envelope(cursor = initial + 1n, address = email) {
  const data = '{"emailAddress":"' + address + '","historyId":' + cursor + '}';
  return { subscription: config().subscription, message: {
    data: Buffer.from(data).toString('base64url'), publishTime: new Date(now).toISOString(), messageId: '12345',
  } };
}
async function post(input: unknown, bearer = 'Bearer simulated.signed.fixture') {
  const result = await originalFetch(origin + pushPath, { method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: bearer }, body: JSON.stringify(input) });
  assert.equal(await result.text(), '');
  return result.status;
}

it('off without both gates or with incomplete configuration, even with a manual Gmail grant', async () => {
  const body = envelope();
  for (const key of ['ENABLED', 'BUDGET_APPROVED', 'SUBSCRIPTION', 'SERVICE_ID', 'TOPIC', 'SERVICE_EMAIL']) {
    const name = 'MAIL_GMAIL_PUSH_' + key;
    const old = process.env[name];
    delete process.env[name];
    assert.equal(pushConfig(), null);
    assert.equal(startGmailMonitor(), undefined);
    assert.equal(await start(), false);
    assert.equal(await run(), false);
    assert.equal(await post(body), 404);
    process.env[name] = old;
  }
  assert.equal(verified, 0);
  assert.deepEqual(calls, []);
});

it('checks principal, OIDC claims, size and subscription before accepting an event', async () => {
  assert.equal(await post(envelope(), ''), 401);
  assert.equal(await post(envelope(), 'Bearer bad.signature.fixture'), 401);
  const good = claims;
  for (const bad of [{ aud: 'other' }, { sub: '123' }, { email: 'b@example.test' }, { email_verified: false },
    { iss: 'wrong' }, { exp: now / 1000 }, { iat: now / 1000 + 900 }]) {
    claims = { ...good, ...bad };
    assert.ok([401, 403].includes(await post(envelope())));
  }
  claims = good;
  assert.equal(await post({ ...envelope(), subscription: 'untrusted' }), 403);
  assert.equal(await post({ ...envelope(), message: { ...envelope().message, data: '!!!!' } }), 400);
  assert.equal(await post({ extra: 'x'.repeat(8200) }), 413);
  assert.equal(await post(envelope()), 204);
  assert.equal(await get(), undefined);
  assert.deepEqual(calls, []);
});

it('persists a private cursor and a wake-up, deduplicates 64-bit signals and commits suggestions together', async () => {
  assert.equal(await enable(user, id, false), false);
  assert.equal(await enable('bruno', id, true), false);
  assert.equal(await start(), true);
  await add('bruno', 'second');
  assert.equal(await enable('bruno', 'second', true), false);
  await run();
  assert.deepEqual(calls, ['token', 'profile', 'watch', 'history']);
  assert.equal((await checkpoint()).cursor, String(initial));
  const old = await get();
  assert.equal(await post(envelope(initial + 1n, 'unknown@example.test')), 204);
  assert.equal((await get()).hint, old.hint);
  assert.equal(await post(envelope(initial + 2n)), 204);
  const queued = await get();
  assert.notEqual(queued.hint, old.hint);
  assert.equal(await post(envelope(initial + 2n)), 204);
  assert.equal(await post(envelope()), 204);
  assert.equal((await get()).hint, queued.hint);
  assert.equal((await checkpoint()).cursor, String(initial));
  // A new DB handle sees the same checkpoint and pending work.
  if (lab) {
    const fresh = new Client({ connectionString: process.env.DATABASE_URL });
    await fresh.connect();
    try { assert.deepEqual((await fresh.query('SELECT * FROM mail_gmail_watches')).rows[0], queued); }
    finally { await fresh.end(); }
  } else {
    const fresh = await openDb(getDatabase().config);
    try { assert.deepEqual(await fresh.get('SELECT * FROM mail_gmail_watches'), queued); }
    finally { await fresh.close(); }
  }
  response = url => url.pathname.endsWith('/history') ? changes(initial + 2n) : fixture(url);
  now += 5000;
  await run();
  assert.equal((await checkpoint()).cursor, String(initial + 2n));
  assert.deepEqual((await list()).map(m => m.title), ['Revisar contrato']);
  assert.equal((await list())[0].analysisTicket, undefined);
  assert.equal(calls.filter(p => p === 'messages/new').length, 1);
  assert.doesNotMatch(JSON.stringify(await get()), /900719925474099|example.test|Revisar contrato|fixture/);
  assert.deepEqual(await rows('SELECT * FROM tasks', []), []);
  assert.deepEqual((await review('bruno', id, now))!.suggestions, []);
});

it('watch renewal and expired lease resume from the committed cursor even after a missed event', async () => {
  await start();
  await run();
  now += day;
  await claim(config(), now);
  assert.equal(await run(), false);
  now += 181_000;
  response = url => {
    if (url.pathname.endsWith('/history')) {
      assert.equal(url.searchParams.get('startHistoryId'), String(initial));
      return changes(initial + 7n);
    }
    return fixture(url);
  };
  await Promise.all([run(), run()]);
  assert.equal(calls.filter(p => p === 'watch').length, 2);
  assert.equal((await checkpoint()).cursor, String(initial + 7n));
  assert.equal((await list()).length, 1);
  assert.equal((await checkpoint()).expiration, now + 7 * day);
});

it('retains old checkpoint on partial failure, honors Retry-After and keeps signals received during sync', async () => {
  await start();
  response = url => {
    if (url.pathname.endsWith('/history')) return changes(initial + 1n);
    if (url.pathname.endsWith('/new')) return new Response('', { status: 429, headers: { 'Retry-After': '90' } });
    return fixture(url);
  };
  await run();
  assert.equal((await checkpoint()).cursor, String(initial));
  assert.equal((await list()).length, 0);
  assert.equal(Number((await get()).retry_at), now + 90_000);
  await signal(config(), email, String(initial + 2n), now);
  now += 89_999;
  assert.equal(await run(), false);
  now += 1;
  response = async url => {
    if (url.pathname.endsWith('/history')) {
      await signal(config(), email, String(initial + 3n), now);
      return changes(initial + 2n);
    }
    return fixture(url);
  };
  await run();
  now += 5000;
  assert.equal(await run(), true);
  assert.equal((await list()).length, 1);
  assert.equal(calls.filter(p => p === 'watch').length, 1);
});

it('pauses on history gap or revoked refresh rather than restarting from the new watch', async () => {
  await start();
  response = url => url.pathname.endsWith('/history') ? new Response('', { status: 404 }) : fixture(url);
  await run();
  assert.equal((await get()).paused, 'gap');
  now += day;
  assert.equal(await run(), false);
  await disable(user, id);
  invalidGrant = true;
  await start();
  await run();
  assert.equal((await get()).paused, 'revoked');
});

it('persistent daily and project budgets block calls even after opting in again', async () => {
  for (const bucket of ['account', 'global', 'minute', 'watch']) {
    await start();
    const { mailbox } = await get();
    const key = bucket === 'account' || bucket === 'watch' ? bucket + ':' + mailbox : bucket;
    await rows('INSERT INTO mail_gmail_usage(bucket,boundary,spent) VALUES ($1,$2,10000)',
      [key, now + (bucket === 'minute' ? 60_000 : day)]);
    await run();
    assert.deepEqual(calls, bucket === 'watch' ? ['token', 'profile'] : []);
    await disable(user, id);
    await start();
    await run();
    assert.ok(!calls.includes('watch'));
    assert.ok(Number((await get()).retry_at) > now);
    await disable(user, id);
    await execSql('DELETE FROM mail_gmail_usage');
    calls.length = 0;
  }
});

it('disconnect or grant replacement invalidates in-flight work, late deliveries and stored data', async () => {
  await start();
  response = async url => {
    if (url.pathname.endsWith('/history')) {
      await disconnect(user, 'gmail', id);
      return changes(initial + 3n);
    }
    return fixture(url);
  };
  await run();
  assert.equal(await get(), undefined);
  assert.equal(await post(envelope()), 204);
  assert.ok(!calls.includes('messages/new'));
  await add(user, id);
  await start();
  await rows('UPDATE mail_connections SET id=$1 WHERE id=$2', ['replacement', id]);
  assert.deepEqual(await rows('SELECT * FROM mail_gmail_watches', []), []);
});

it('temporary storage failures cannot be acknowledged before a durable write', async () => {
  await start();
  await execSql(lab
    ? "ALTER TABLE mail_gmail_watches ADD CONSTRAINT fail_write CHECK (hint = '')"
    : "CREATE TRIGGER fail_write BEFORE UPDATE OF hint ON mail_gmail_watches BEGIN SELECT RAISE(ABORT, 'simulated'); END");
  try { assert.equal(await post(envelope()), 503); }
  finally { await execSql(lab ? 'ALTER TABLE mail_gmail_watches DROP CONSTRAINT fail_write' : 'DROP TRIGGER fail_write'); }
  assert.equal((await get()).hint, '');
  assert.equal(await post(envelope()), 204);
  assert.notEqual((await get()).hint, '');
});

it('requires a current watch at task confirmation and preserves manual access after local opt-out', async () => {
  response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
  await start();
  await run();
  const [first] = await list();
  assert.ok(first);
  await disable(user, id);
  assert.equal(await createMailTask(config().mail, user, id, first.ticket, first.title), null);
  assert.equal((await rows('SELECT * FROM mail_connections', [])).length, 1);
  await start();
  await run();
  const [second] = await list();
  assert.equal(await createMailTask(config().mail, user, id, first.ticket, first.title), null);
  assert.ok(await createMailTask(config().mail, user, id, second.ticket, second.title));
  assert.deepEqual(await list(), []);
  await disable(user, id);
  assert.equal((await rows('SELECT * FROM tasks', [])).length, 1);
});

it('persists the baseline before watch registration and resumes after a failed registration', async () => {
  await start();
  response = url => url.pathname.endsWith('/watch') ? new Response('', { status: 503 }) : fixture(url);
  await run();
  assert.equal((await checkpoint()).cursor, String(initial));
  assert.deepEqual(calls, ['token', 'profile', 'watch']);
  now += 30_000;
  response = fixture;
  await run();
  assert.equal(calls.filter(item => item === 'profile').length, 1);
  assert.deepEqual(requests, [String(initial)]);
  assert.equal((await checkpoint()).renew, now + day);
});

it('a late delivery cannot bypass consent or start a disabled scheduler', async () => {
  await start();
  process.env.MAIL_GMAIL_PUSH_ENABLED = 'false';
  assert.equal(await run(), false);
  assert.equal(startGmailMonitor(), undefined);
  await disable(user, id);
  process.env.MAIL_GMAIL_PUSH_ENABLED = 'true';
  assert.equal(await post(envelope()), 204);
  assert.equal(await run(), false);
  assert.deepEqual(calls, []);
});

it('an opt-out waits for an unrelated SQLite transaction and survives its rollback', async t => {
  if (lab) return t.skip('SQLite isolation check');
  await start();
  const db = getDatabase();
  await db.exec('BEGIN IMMEDIATE');
  let finished = false;
  const stopping = disable(user, id).finally(() => { finished = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(finished, false);
    await db.exec('ROLLBACK');
    await stopping;
    assert.equal(await get(), undefined);
  } finally {
    await db.exec('ROLLBACK').catch(() => {});
    await stopping;
  }
});

it('authenticated opt-in drives the scheduler and exposes only suggestions to the consenting profile', async () => {
  const { generateToken } = await import('../../../middleware/auth');
  const route = origin + '/api/mail/gmail/accounts/' + id + '/watch';
  const call = (owner: string, method: string, body?: object) => originalFetch(route, {
    method, redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...(owner ? {
      Authorization: 'Bearer ' + generateToken({ id: owner, name: owner, email: owner + '@example.test' }),
    } : {}) },
    body: body && JSON.stringify(body),
  });
  assert.equal((await call('', 'POST', { consent: true })).status, 401);
  assert.equal((await call(user, 'POST', {})).status, 400);
  assert.equal((await call('bruno', 'POST', { consent: true })).status, 409);
  assert.equal((await call(user, 'POST', { consent: true, bodyAccess: true })).status, 400);
  assert.equal((await call(user, 'POST', { consent: true })).status, 202);
  assert.deepEqual(calls, []);
  now = Date.now();
  response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
  const stop = startGmailMonitor();
  assert.ok(stop);
  try {
    for (let i = 0; i < 100 && !(await list()).length; i++) await new Promise(resolve => setTimeout(resolve, 20));
    const result = await call(user, 'GET');
    assert.equal(result.status, 200);
    const json = await result.text();
    assert.match(json, /Revisar contrato/);
    assert.doesNotMatch(json, /example.test|fixture|900719925474099|historyId|analysisTicket/);
    assert.doesNotMatch(await (await call('bruno', 'GET')).text(), /Revisar contrato/);
    const inbox = (owner: string) => originalFetch(origin + '/api/mail/gmail/suggestions', {
      headers: { Authorization: 'Bearer ' + generateToken({ id: owner, name: owner, email: owner + '@example.test' }) },
    });
    assert.match(await (await inbox(user)).text(), /Revisar contrato/);
    assert.doesNotMatch(await (await inbox('bruno')).text(), /Revisar contrato/);
    assert.equal((await call(user, 'DELETE')).status, 204);
    assert.equal(await get(), undefined);
    assert.equal(calls.filter(p => p === 'watch').length, 1);
  } finally { stop(); }
});

it('persists a per-profile rejection, blocks stale confirmation, and keeps it after another sync', async () => {
  await start();
  response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
  await run();
  const [suggestion] = await list();
  assert.equal((await reviewAll(user, now)).length, 1);
  assert.deepEqual(await reviewAll('bruno', now), []);
  assert.equal(await rejectSuggestion('bruno', id, suggestion.ticket), false);
  assert.equal(await rejectSuggestion(user, id, suggestion.ticket), true);
  assert.deepEqual(await list(), []);
  assert.equal(await createMailTask(config().mail, user, id, suggestion.ticket, suggestion.title), null);
  assert.ok((await checkpoint()).items[0].rejected?.includes(suggestion.id));
  assert.doesNotMatch((await get()).checkpoint, /Revisar contrato/);
  now += hour;
  await run();
  assert.deepEqual(await list(), []);
});

it('preserves a rejection committed while a history read is in flight', async () => {
  await start();
  response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
  await run();
  const [suggestion] = await list();
  let enteredNow!: () => void;
  let releaseNow!: () => void;
  const entered = new Promise<void>(resolve => { enteredNow = resolve; });
  const release = new Promise<void>(resolve => { releaseNow = resolve; });
  response = async url => {
    if (url.pathname.endsWith('/history')) {
      enteredNow();
      await release;
    }
    return fixture(url);
  };
  now += hour;
  const pending = run();
  try {
    await entered;
    assert.equal(await rejectSuggestion(user, id, suggestion.ticket), true);
  } finally { releaseNow(); }
  assert.equal(await pending, true);
  assert.deepEqual(await list(), []);
  assert.ok((await checkpoint()).items[0].rejected?.includes(suggestion.id));
});

it('requires message consent before body analysis and persists only derived suggestions', async () => {
  const grant = (await connection(user, 'gmail', id))!;
  await rows('UPDATE mail_connections SET sealed=$1 WHERE id=$2', [seal(config().mail,
    ['grant', user, id, grant.account_key], { email, refresh: 'fixture', bodyAccess: true }), id]);
  process.env.MAIL_AI_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'synthetic-only';
  const normal = global.fetch;
  let bodyReads = 0;
  let aiReads = 0;
  global.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture',
      scope: 'https://www.googleapis.com/auth/gmail.readonly' });
    if (url.hostname === 'api.openai.com') {
      aiReads++;
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ tasks: [
        { title: 'Revisar contrato sintético', dueDate: '2032-02-05' },
        { title: 'Enviar proposta sintética', dueDate: null },
      ] }) } }] });
    }
    if (url.pathname.endsWith('/messages/new') && url.searchParams.get('format') === 'full') {
      bodyReads++;
      return Response.json({ internalDate: String(now), payload: { mimeType: 'text/plain',
        body: { data: Buffer.from('Revise o contrato até 5 de fevereiro e envie a proposta.').toString('base64url') } } });
    }
    return normal(input, init);
  };
  try {
    await start();
    response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
    await run();
    const [subject] = await list();
    assert.ok(subject.analysisTicket);
    assert.equal(bodyReads, 0);
    assert.equal(aiReads, 0);
    const route = origin + '/api/mail/gmail/accounts/' + id + '/analyze';
    const { generateToken } = await import('../../../middleware/auth');
    const token = generateToken({ id: user, name: user, email });
    const missing = await originalFetch(route, { method: 'POST', headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: subject.analysisTicket }) });
    assert.equal(missing.status, 400);
    assert.equal(bodyReads, 0);
    const extracted = await analyze(config().mail, user, id, subject.analysisTicket!);
    assert.equal(extracted?.length, 2);
    assert.equal(bodyReads, 1);
    assert.equal(aiReads, 1);
    assert.equal((await checkpoint()).items[0].analysis?.length, 2);
    assert.doesNotMatch((await get()).checkpoint, /Revise o contrato|Enviar proposta/);
    assert.deepEqual((await list()).map(item => item.title),
      ['Revisar contrato sintético', 'Enviar proposta sintética']);
    const [first, second] = await list();
    assert.ok(await createMailTask(config().mail, user, id, first.ticket, first.title,
      'dueDate' in first && typeof first.dueDate === 'string' ? first.dueDate : null));
    now += hour;
    await run();
    assert.deepEqual((await list()).map(item => item.title), ['Enviar proposta sintética']);
    assert.equal(await rejectSuggestion(user, id, second.ticket), true);
    assert.deepEqual(await list(), []);
    now += hour;
    await run();
    assert.deepEqual(await list(), []);
  } finally {
    global.fetch = normal;
    delete process.env.MAIL_AI_ENABLED;
    delete process.env.OPENAI_API_KEY;
  }
});

it('requires a deliberate new baseline after an expired history, then resumes', async () => {
  await start();
  response = url => url.pathname.endsWith('/history') ? new Response(null, { status: 404 }) : fixture(url);
  await run();
  const prior = await get();
  assert.equal(prior.paused, 'gap');
  assert.equal(await recover(user, id, false, now), false);
  assert.equal(await recover('bruno', id, true, now), false);
  assert.equal(await recover(user, id, true, now), true);
  assert.notEqual((await get()).generation, prior.generation);
  assert.equal((await checkpoint()).cursor, null);
  response = fixture;
  await run();
  assert.equal((await get()).paused, null);
  assert.equal((await checkpoint()).cursor, String(initial));
});

it('fences a remote stop and reports Google failure while removing the local watch', async () => {
  await start();
  await run();
  stopFails = true;
  const stopped = await stopWatch(user, id);
  assert.deepEqual(stopped, { hadWatch: true, remoteStopped: false });
  assert.equal(await get(), undefined);
  assert.ok(await connection(user, 'gmail', id));
  assert.ok(calls.includes('stop'));
  stopFails = false;
  await start();
  const disconnecting = await stopWatch(user, id, true);
  assert.deepEqual(disconnecting, { hadWatch: true, remoteStopped: true });
  assert.equal((await get()).paused, 'stopping');
  assert.equal(await enable(user, id, true, now), false);
  await disconnect(user, 'gmail', id);
  assert.equal(await get(), undefined);
});

it('returns an explicit partial-stop result through authenticated stop and disconnect routes', async () => {
  const { generateToken } = await import('../../../middleware/auth');
  const token = generateToken({ id: user, name: user, email });
  const path = origin + '/api/mail/gmail/accounts/' + id;
  const remove = (suffix: string) => originalFetch(path + suffix, {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + token }, redirect: 'error',
  });
  await start();
  stopFails = true;
  const partial = await remove('/watch');
  assert.equal(partial.status, 202);
  assert.deepEqual(await partial.json(), { remoteStopped: false });
  assert.equal(await get(), undefined);
  assert.ok(await connection(user, 'gmail', id));
  stopFails = false;
  await start();
  const disconnected = await remove('');
  assert.equal(disconnected.status, 200);
  assert.deepEqual(await disconnected.json(), { success: true, remoteStopped: true });
  assert.equal(await connection(user, 'gmail', id), undefined);
});

it('honors stop immediately after the status quota runs out, even with push disabled', async () => {
  const { generateToken } = await import('../../../middleware/auth');
  const route = origin + '/api/mail/gmail/accounts/' + id + '/watch';
  const token = generateToken({ id: user, name: user, email });
  const call = async (method: string) => {
    const res = await originalFetch(route, { method, headers: { Authorization: 'Bearer ' + token } });
    await res.body?.cancel();
    return res.status;
  };
  await start();
  // The limiter is shared by the test router, so some slots may already be used.
  for (let i = 0; i < 8; i++) if (await call('GET') === 429) break;
  assert.equal(await call('GET'), 429);
  process.env.MAIL_GMAIL_PUSH_ENABLED = 'false';
  assert.equal(await call('DELETE'), 204);
  assert.equal(await call('DELETE'), 204);
  process.env.MAIL_GMAIL_PUSH_ENABLED = 'true';
  assert.equal(await post(envelope()), 204);
  assert.equal(await get(), undefined);
  assert.equal(await run(), false);
  assert.deepEqual(calls, ['token', 'stop']);
});

it('serializes manual and background refreshes and uses the rotated token', async () => {
  await start();
  const mock = global.fetch;
  const tokens: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  global.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/token') {
      tokens.push((init?.body as URLSearchParams).get('refresh_token')!);
      if (tokens.length === 1) {
        entered();
        await gate;
      }
      return Response.json({ access_token: 'fixture', refresh_token: 'rotated', scope: 'https://www.googleapis.com/auth/gmail.metadata' });
    }
    if (url.pathname.endsWith('/messages')) return Response.json({ messages: [] });
    return mock(input, init);
  };
  try {
    const manual = preview(config().mail, user, id);
    await Promise.race([started, manual.then(() => assert.fail('missing refresh'))]);
    const automatic = run();
    try {
      for (let i = 0; i < 100 && !(await get()).lease; i++) await new Promise(resolve => setTimeout(resolve, 5));
      assert.ok((await get()).lease);
      await new Promise(resolve => setTimeout(resolve, 50));
    } finally { release(); }
    const result = await Promise.allSettled([manual, automatic]);
    assert.deepEqual(tokens, ['fixture', 'rotated']);
    assert.deepEqual(result, [{ status: 'fulfilled', value: [] }, { status: 'fulfilled', value: true }]);
    assert.equal((await get()).failures, 0);
    assert.equal((await checkpoint()).cursor, String(initial));
    assert.deepEqual(await rows("SELECT spent FROM mail_gmail_usage WHERE bucket='global'", []), [{ spent: 4 }]);
  } finally { release(); global.fetch = mock; }
});

it('recovers an abandoned refresh lock and fences a replaced owner', async () => {
  const grant = (await connection(user, 'gmail', id))!;
  await rows('INSERT INTO mail_refresh_locks(connection_id,owner,expires_at) VALUES ($1,$2,0)', [id, 'abandoned']);
  await refreshAccess(config().mail, user, grant);
  assert.deepEqual(await rows('SELECT * FROM mail_refresh_locks', []), []);
  const updated = (await connection(user, 'gmail', id))!;
  const mock = global.fetch;
  try {
    global.fetch = async (...args) => {
      await rows("UPDATE mail_refresh_locks SET owner='replacement' WHERE connection_id=$1", [id]);
      return mock(...args);
    };
    await assert.rejects(refreshAccess(config().mail, user, updated), /changed/);
    assert.deepEqual(await connection(user, 'gmail', id), updated);
    assert.deepEqual(await rows('SELECT owner FROM mail_refresh_locks', []), [{ owner: 'replacement' }]);
    await disconnect(user, 'gmail', id);
    assert.deepEqual(await rows('SELECT * FROM mail_refresh_locks', []), []);
  } finally { global.fetch = mock; }
});

it('stopping a monitor waiting for refresh prevents both the token call and the debit', async () => {
  await start();
  await rows("INSERT INTO mail_refresh_locks(connection_id,owner,expires_at) VALUES ($1,'other',$2)", [id, Date.now() + 30_000]);
  const pending = run();
  try {
    for (let i = 0; i < 100 && !(await get()).lease; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok((await get()).lease);
    await disable(user, id);
  } finally {
    await rows('DELETE FROM mail_refresh_locks WHERE connection_id=$1', [id]);
  }
  assert.equal(await pending, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(await rows('SELECT * FROM mail_gmail_usage', []), []);
  assert.deepEqual(await rows('SELECT * FROM mail_refresh_locks', []), []);
});

it('exposes a suspended watch after a policy change and replaces it only on fresh consent', async () => {
  await start();
  response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
  await run();
  const [suggestion] = await list();
  const old = await get();
  const topic = process.env.MAIL_GMAIL_PUSH_TOPIC!;
  try {
    process.env.MAIL_GMAIL_PUSH_TOPIC = 'replacement-events';
    assert.deepEqual(await review(user, id, now), { enabled: true, paused: 'configuration', suggestions: [] });
    assert.deepEqual(await review('bruno', id, now), { enabled: false, suggestions: [] });
    assert.equal(await run(), false);
    assert.equal(await enable(user, id, false, now), false);
    assert.equal(await enable('bruno', id, true, now), false);
    assert.equal((await get()).generation, old.generation);
    assert.equal(await start(), true);
    const current = await get();
    assert.notEqual(current.generation, old.generation);
    assert.equal(current.policy, config().policy);
    assert.equal((await checkpoint()).cursor, null);
    assert.deepEqual(await list(), []);
    assert.equal(await createMailTask(config().mail, user, id, suggestion.ticket, 'stale'), null);
    assert.equal(await start(), false);
  } finally { process.env.MAIL_GMAIL_PUSH_TOPIC = topic; }
  assert.equal(await run(), false);
  await disable(user, id);
  assert.equal(await get(), undefined);
});

it('skips unlabelled message details without dropping the rest of the Inbox round', async () => {
  await start();
  response = url => {
    if (url.pathname.endsWith('/history')) return Response.json({
      historyId: String(initial + 1n), history: [{ messagesAdded: [
        { message: { id: 'archived' } }, { message: { id: 'unlabelled' } }, { message: { id: 'new' } },
      ] }],
    });
    if (url.pathname.endsWith('/archived')) return Response.json({ payload: {} });
    if (url.pathname.endsWith('/unlabelled')) return Response.json({ labelIds: null });
    return fixture(url);
  };
  await run();
  assert.equal((await get()).failures, 0);
  assert.equal((await checkpoint()).cursor, String(initial + 1n));
  assert.deepEqual((await list()).map(item => item.title), ['Revisar contrato']);
});

it('retries a hint ahead of visible history with bounded backoff and never advances from a hint', async () => {
  await start();
  await run();
  const ahead = String(initial + 2n);
  await signal(config(), email, ahead, now);
  now += 5000;
  for (const delay of [5000, 15000, 45000, hour]) {
    assert.equal(await run(), true);
    assert.equal((await checkpoint()).cursor, String(initial));
    assert.equal((await get()).failures, 0);
    const [scheduled] = await rows<{ due_at: string | number }>('SELECT due_at FROM mail_gmail_watches', []);
    assert.equal(Number(scheduled.due_at), now + delay);
    assert.equal(await signal(config(), email, ahead, now), undefined);
    now += delay - 1;
    assert.equal(await run(), false);
    now++;
  }
  await signal(config(), email, String(initial + 3n), now);
  assert.equal(await run(), true);
  now += 5000;
  response = url => url.pathname.endsWith('/history') ? changes(initial + 3n) : fixture(url);
  assert.equal(await run(), true);
  assert.equal((await checkpoint()).cursor, String(initial + 3n));
  assert.equal((await list()).length, 1);
  now += 60_000;
  assert.equal(await run(), false);
});

it('rearms the monitor for a signal received while history is in flight', async () => {
  now = Date.now();
  await start();
  let reads = 0;
  response = async url => {
    if (!url.pathname.endsWith('/history')) return fixture(url);
    if (++reads === 1) {
      await signal(config(), email, String(initial + 2n), Date.now());
      wakeGmailMonitor();
      return Response.json({ historyId: String(initial + 1n) });
    }
    return changes(initial + 2n);
  };
  const started = Date.now();
  const stop = startGmailMonitor();
  assert.ok(stop);
  try {
    while (Date.now() - started < 8500 && (await checkpoint()).cursor !== String(initial + 2n)) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(reads, 2);
    assert.ok(Date.now() - started >= 5000);
    assert.equal((await checkpoint()).cursor, String(initial + 2n));
    assert.equal((await list()).length, 1);
  } finally { stop(); }
});

function inboxRound(ids: string[], cursor: bigint, latency = 0) {
  response = url => {
    if (url.pathname.endsWith('/history')) return Response.json({
      historyId: String(cursor), history: [{ messagesAdded: ids.map(id => ({ message: { id } })) }],
    });
    if (!url.pathname.includes('/messages/')) return fixture(url);
    now += latency;
    return Response.json({ labelIds: ['INBOX'], payload: { headers: [
      { name: 'Subject', value: 'Assunto ' + url.pathname.split('/').pop() },
    ] } });
  };
}

it('renews ownership during a slow 100-message round and commits only once', async () => {
  await start();
  const begin = now;
  inboxRound(Array.from({ length: 100 }, (_, i) => 'slow' + i), initial + 1n, 2000);
  assert.equal(await run(), true);
  assert.equal(now - begin, 200_000);
  assert.equal((await checkpoint()).cursor, String(initial + 1n));
  assert.equal((await list()).length, 100);
  assert.equal(await run(), false);
  assert.equal(calls.filter(name => name.startsWith('messages/')).length, 100);
});

it('does not report success when another worker owns the final checkpoint', async () => {
  await start();
  let next: Watch | undefined;
  response = async url => {
    if (url.pathname.endsWith('/history')) {
      now += 180_001;
      next = await claim(config(), now);
      return Response.json({ historyId: String(initial + 1n) });
    }
    return fixture(url);
  };
  assert.equal(await run(), false);
  assert.ok(next);
  assert.equal((await get()).lease, next.lease);
  assert.equal((await checkpoint()).cursor, String(initial));
});

it('reclaims confirmed slots before capacity checks, including a replayed message', async () => {
  await start();
  inboxRound(Array.from({ length: 100 }, (_, i) => 'item' + i), initial + 1n);
  await run();
  const [first] = await list();
  assert.ok(await createMailTask(config().mail, user, id, first.ticket, first.title));
  assert.equal((await list()).length, 99);
  await signal(config(), email, String(initial + 2n), now);
  now += 5000;
  inboxRound(['item0', 'extra'], initial + 2n);
  await run();
  assert.equal((await get()).paused, null);
  const saved = await checkpoint();
  assert.equal(saved.cursor, String(initial + 2n));
  assert.equal(saved.items.length, 100);
  assert.ok(saved.items.some(item => item.id === 'extra'));
  assert.ok(!saved.items.some(item => item.id === 'item0'));
  assert.equal((await list()).length, 100);
});

it('restarts a reservation crossing midnight and refuses a newly full minute', async () => {
  now += day - 1;
  await start();
  const row = await claim(config(), now);
  const boundary = now + 1;
  let ticks = 0;
  await reserve(row, () => ++ticks === 1 ? now : boundary, true);
  const buckets = await rows<{ bucket: string; boundary: string | number; spent: number }>(
    'SELECT * FROM mail_gmail_usage ORDER BY bucket', []);
  assert.equal(buckets.length, 4);
  for (const entry of buckets) {
    assert.equal(Number(entry.boundary), boundary + (entry.bucket === 'minute' ? 60_000 : day));
    assert.equal(entry.spent, 1);
  }
  await execSql('DELETE FROM mail_gmail_usage');
  await rows("INSERT INTO mail_gmail_usage(bucket,boundary,spent) VALUES ('minute',$1,150)", [boundary + 60_000]);
  ticks = 0;
  await assert.rejects(reserve(row, () => ++ticks === 1 ? now : boundary, true), { retryMs: 60_000 });
  assert.deepEqual(await rows('SELECT bucket,spent FROM mail_gmail_usage', []), [{ bucket: 'minute', spent: 150 }]);
});

it('rolls back all counters if the lease expires while acquiring a bucket', async () => {
  await start();
  const row = await claim(config(), now);
  let ticks = 0;
  await assert.rejects(reserve(row, () => ++ticks === 1 ? now : now + 180_000, true), { kind: 'revoked' });
  assert.deepEqual(await rows('SELECT * FROM mail_gmail_usage', []), []);
  assert.ok(await claim(config(), now + 180_000));
});

it('rejects stale or throttled attempts without spending the other allowances', async () => {
  await start();
  const row = await claim(config(), now);
  const counters = () => rows('SELECT bucket,spent FROM mail_gmail_usage ORDER BY bucket', []);
  await rows("INSERT INTO mail_gmail_usage(bucket,boundary,spent) VALUES ('minute',$1,150)", [now + 60_000]);
  await assert.rejects(reserve(row, clock, true), { retryMs: 60_000 });
  assert.deepEqual(await counters(), [{ bucket: 'minute', spent: 150 }]);
  await disable(user, id);
  await assert.rejects(reserve(row, () => now + 60_000, true), { kind: 'revoked' });
  assert.deepEqual(await counters(), [{ bucket: 'minute', spent: 150 }]);
});

it('persists retries and pauses after eight transient failures, charging admitted requests', async () => {
  await start();
  response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
  await run();
  assert.equal((await list()).length, 1);
  await signal(config(), email, String(initial + 2n), now);
  now += 5000;
  response = url => url.pathname.endsWith('/history') ? new Response('', { status: 503 }) : fixture(url);
  for (let i = 0; i < 8; i++) {
    assert.equal(await run(), true);
    const row = await get();
    const retry = now + Math.min(hour, 30_000 * 2 ** i);
    assert.equal(row.failures, i + 1);
    assert.equal(Number(row.retry_at), retry);
    assert.equal(row.paused, i < 7 ? null : 'failed');
    assert.equal((await checkpoint()).cursor, String(initial + 1n));
    assert.equal((await checkpoint()).items.length, i < 7 ? 1 : 0);
    now = retry - 1;
    assert.equal(await run(), false);
    now++;
  }
  assert.equal(await run(), false);
  assert.equal(calls.length, 5 + 8 * 2);
  assert.deepEqual(await rows("SELECT spent FROM mail_gmail_usage WHERE bucket='global'", []), [{ spent: calls.length }]);
});

if (lab && !recovering) {
  async function waitForLock(pattern: string, finished = () => false) {
    for (let i = 0; i < 150; i++) {
      if (finished()) return;
      const waiting = await rows("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() " +
        "AND wait_event_type='Lock' AND query LIKE $1", [pattern]);
      if (waiting.length) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('Expected lock wait for ' + pattern);
  }

  it('Postgres leaves a monitor stopped when opt-in was already waiting', async () => {
    const blocker = await getPool().connect();
    let opting: Promise<boolean> | undefined;
    let stopping: Promise<void> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM mail_connections WHERE id=$1 FOR UPDATE', [id]);
      opting = start();
      await waitForLock('%SELECT id,account_key,sealed FROM mail_connections%');
      stopping = disable(user, id);
      await waitForLock('%SELECT id FROM mail_connections%');
      await blocker.query('COMMIT');
      assert.equal(await opting, true);
      await stopping;
      assert.equal(await get(), undefined);
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      blocker.release();
      await Promise.allSettled([opting, stopping]);
    }
  });

  it('Postgres rejects a confirmation waiting behind a committed watch stop', async () => {
    assert.equal(await start(), true);
    response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
    assert.equal(await run(), true);
    const [suggestion] = await list();
    const ticket = suggestion.ticket;
    const blocker = await getPool().connect();
    let creating: ReturnType<typeof createMailTask> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM mail_connections WHERE id=$1 FOR UPDATE', [id]);
      await blocker.query('DELETE FROM mail_gmail_watches WHERE connection_id=$1', [id]);
      creating = createMailTask(config().mail, user, id, ticket, 'Synthetic task');
      await waitForLock('%SELECT id FROM mail_connections%');
      await blocker.query('COMMIT');
      assert.equal(await creating, null);
      assert.deepEqual(await rows('SELECT id FROM tasks WHERE user_id=$1', [user]), []);
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      blocker.release();
      if (creating) await Promise.allSettled([creating]);
    }
  });

  it('Postgres rejects a rotated refresh after its owner changes during a row lock wait', async () => {
    const blocker = await getPool().connect();
    const grant = await connection(user, 'gmail', id);
    assert.ok(grant);
    let refreshing: Promise<string> | undefined;
    try {
      refreshing = refreshAccess(config().mail, user, grant, async () => {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM mail_connections WHERE id=$1 FOR UPDATE', [id]);
      });
      await waitForLock('%SELECT sealed FROM mail_connections%');
      await blocker.query("UPDATE mail_refresh_locks SET owner='replacement',expires_at=$1 WHERE connection_id=$2",
        [Date.now() + 30_000, id]);
      await blocker.query('COMMIT');
      await assert.rejects(refreshing, /Mail connection changed/);
      assert.equal((await connection(user, 'gmail', id))?.sealed, grant.sealed);
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      blocker.release();
      if (refreshing) await Promise.allSettled([refreshing]);
    }
  });

  it('Postgres does not keep a mail task confirmed during account deletion', async () => {
    const blocker = await getPool().connect();
    const ticket = seal(config().mail, ['preview', user, id], {
      task: '44444444-4444-4444-8444-444444444444', expires: Date.now() + 600_000,
    });
    let creating: ReturnType<typeof createMailTask> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user]);
      creating = createMailTask(config().mail, user, id, ticket, 'Synthetic task');
      await waitForLock('%SELECT email FROM users%');
      await blocker.query('DELETE FROM tasks WHERE user_id=$1', [user]);
      await blocker.query('DELETE FROM mail_connections WHERE user_id=$1', [user]);
      await blocker.query('DELETE FROM users WHERE id=$1', [user]);
      await blocker.query('COMMIT');
      assert.equal(await creating, null);
      assert.deepEqual(await rows('SELECT id FROM tasks WHERE user_id=$1', [user]), []);
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      blocker.release();
      if (creating) await Promise.allSettled([creating]);
      await rows("INSERT INTO users(id,name,email,password) VALUES ($1,$2,$3,'') ON CONFLICT(id) DO NOTHING",
        [user, user, user + '@example.test']);
    }
  });

  it('Postgres serializes the final OAuth write and disconnect of the same Gmail account', async () => {
    const mail = config().mail;
    const mock = global.fetch;
    const authorize = async () => {
      const { url, verifier } = await startOAuth(mail, user);
      const handoff = await callback(mail, new URL(url).searchParams.get('state')!, 'fixture-code');
      assert.ok(handoff);
      return complete(mail, user, handoff, verifier);
    };
    global.fetch = async (input, init) => {
      if (String(input) === 'https://oauth2.googleapis.com/token') {
        assert.equal((init?.body as URLSearchParams).get('code'), 'fixture-code');
        return Response.json({ access_token: 'fixture', refresh_token: 'fixture',
          scope: 'https://www.googleapis.com/auth/gmail.metadata' });
      }
      return mock(input, init);
    };
    const blocker = await getPool().connect();
    let saving: Promise<boolean> | undefined;
    let removing: Promise<boolean> | undefined;
    try {
      // First authorize normally so the reauthorization targets exactly the same account key.
      assert.ok(await disconnect(user, 'gmail', id));
      assert.ok(await authorize());
      const [original] = await rows<{ id: string }>('SELECT id FROM mail_connections', []);
      // Pause after SELECT read the marker and before the uniqueness check.
      await execSql(`CREATE FUNCTION hold_mail_insert() RETURNS trigger AS $$
        BEGIN PERFORM pg_advisory_xact_lock(42871); RETURN NEW; END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER hold_mail_insert BEFORE INSERT ON mail_connections
          FOR EACH ROW EXECUTE FUNCTION hold_mail_insert();`);
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(42871)');
      saving = authorize();
      await waitForLock('%INSERT INTO mail_connections%');
      let finished = false;
      removing = disconnect(user, 'gmail', original.id).finally(() => { finished = true; });
      await waitForLock('DELETE FROM mail_oauth%', () => finished);
      await blocker.query('ROLLBACK');
      const [saved, removed] = await Promise.all([saving, removing]);
      const accounts = await rows<{ id: string }>('SELECT id FROM mail_connections', []);
      assert.ok(!removed || accounts.length === 0, 'a successful disconnect must not leave a replacement grant');
      assert.equal(saved, true);
      assert.equal(removed, false); // Completion locked the marker first. A stale ID cannot erase its replacement.
      assert.equal(accounts.length, 1);
      assert.notEqual(accounts[0].id, original.id);
      assert.deepEqual(await rows('SELECT * FROM mail_oauth', []), []);

      // Reverse the order. Hold an uncommitted cancellation across the
      // final INSERT. Its snapshot still sees the old marker, but the
      // locking read must observe that it was removed before proceeding.
      await execSql('DROP TRIGGER hold_mail_insert ON mail_connections');
      response = async url => {
        if (url.pathname.endsWith('/profile')) {
          await blocker.query('BEGIN');
          const cancelled = await blocker.query('DELETE FROM mail_oauth WHERE user_id=$1', [user]);
          assert.equal(cancelled.rowCount, 1);
          await blocker.query('DELETE FROM mail_connections WHERE id=$1', [accounts[0].id]);
        }
        return fixture(url);
      };
      saving = authorize();
      await waitForLock('%INSERT INTO mail_connections%');
      await blocker.query('COMMIT');
      assert.equal(await saving, false);
      assert.deepEqual(await rows('SELECT * FROM mail_connections', []), []);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await Promise.allSettled([saving, removing]);
      await execSql('DROP TRIGGER IF EXISTS hold_mail_insert ON mail_connections; DROP FUNCTION IF EXISTS hold_mail_insert()');
      global.fetch = mock;
    }
  });

  for (const failed of [false, true]) {
    it('Postgres refuses a blocked final ' + (failed ? 'failure' : 'checkpoint') + ' after lease expiry', async () => {
      await start();
      const blocker = await getPool().connect();
      const begin = now;
      let pending: Promise<boolean> | undefined;
      try {
        response = async url => {
          if (!url.pathname.endsWith('/history')) return fixture(url);
          await blocker.query('BEGIN');
          await blocker.query('SELECT 1 FROM mail_gmail_watches FOR UPDATE');
          if (failed) return new Response('', { status: 503 });
          return Response.json({ historyId: String(initial + 1n) });
        };
        pending = run();
        await waitForLock('%mail_gmail_watches%');
        now = begin + 180_001;
        await blocker.query('ROLLBACK');
        assert.equal(await pending, false);
        assert.equal((await checkpoint()).cursor, String(initial));
        assert.equal((await get()).failures, 0);
        assert.ok(await claim(config(), now));
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        await pending;
      }
    });
  }

  it('Postgres rechecks the window and lease after a real counter lock wait', async () => {
    now += 59_999;
    await start();
    const row = await claim(config(), now);
    const boundary = now + 1;
    await rows("INSERT INTO mail_gmail_usage(bucket,boundary,spent) VALUES ('minute',$1,149)", [boundary]);
    const contend = async (advance: number) => {
      const blocker = await getPool().connect();
      let attempt: Promise<PromiseSettledResult<void>[]> | undefined;
      let waiting = false;
      try {
        await blocker.query('BEGIN');
        await blocker.query("SELECT 1 FROM mail_gmail_usage WHERE bucket='minute' FOR UPDATE");
        attempt = Promise.allSettled([reserve(row, clock, true)]);
        for (let i = 0; i < 100; i++) {
          await blocker.query('SELECT pg_stat_clear_snapshot()');
          const { rows: blocked } = await blocker.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() " +
            "AND wait_event_type='Lock' AND query LIKE 'INSERT INTO mail_gmail_usage%'");
          if (blocked.length) { waiting = true; break; }
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        now += advance;
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
      }
      const [result] = await attempt;
      assert.ok(waiting);
      return result;
    };
    assert.equal((await contend(1)).status, 'fulfilled');
    const counters = () => rows('SELECT * FROM mail_gmail_usage ORDER BY bucket,boundary', []);
    const first = await counters();
    assert.deepEqual(await rows("SELECT spent FROM mail_gmail_usage WHERE bucket='minute' ORDER BY boundary", []),
      [{ spent: 149 }, { spent: 1 }]);
    const expired = await contend(180_000);
    assert.equal(expired.status, 'rejected');
    assert.equal(expired.reason.kind, 'revoked');
    assert.deepEqual(await counters(), first);
    assert.ok(await claim(config(), now));
    assert.deepEqual(calls, []);
  });

  it('Postgres charges only the winning mailbox when two profiles compete for one global slot', async () => {
    await add('bruno', 'second', 'bruno@example.test');
    await start();
    assert.ok(await enable('bruno', 'second', true, now));
    const watches = [await claim(config(), now), await claim(config(), now)];
    assert.notEqual(watches[0].mailbox, watches[1].mailbox);
    await rows("INSERT INTO mail_gmail_usage(bucket,boundary,spent) VALUES ('global',$1,2879)", [now + day]);
    const attempts = await Promise.allSettled(watches.map(row => reserve(row, clock)));
    const winner = attempts.findIndex(result => result.status === 'fulfilled');
    assert.notEqual(winner, -1);
    const other = attempts[1 - winner];
    assert.equal(other.status, 'rejected');
    assert.equal(other.reason.retryMs, day);
    assert.deepEqual(await rows('SELECT bucket,spent FROM mail_gmail_usage ORDER BY bucket', []), [
      { bucket: 'account:' + watches[winner].mailbox, spent: 1 },
      { bucket: 'global', spent: 2880 },
      { bucket: 'minute', spent: 1 },
    ]);
  });

  it('Postgres grants only one lease under simultaneous row contention and fences an expired worker', async () => {
    await start();
    const lock = await getPool().connect();
    const contenders = 5;
    let pending: Promise<Watch[]> | undefined;
    let waiting = 0;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT connection_id FROM mail_gmail_watches FOR UPDATE');
      pending = Promise.all(Array.from({ length: contenders }, () => claim(config(), now)));
      // Prove that independent backends actually overlap at the row lock.
      for (let i = 0; i < 100; i++) {
        await lock.query('SELECT pg_stat_clear_snapshot()');
        const result = await lock.query("SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() " +
          "AND wait_event_type='Lock' AND query LIKE 'UPDATE mail_gmail_watches SET lease=%'");
        waiting = result.rows[0].n;
        if (waiting === contenders) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    const won = (await pending).filter(Boolean);
    assert.equal(waiting, contenders);
    assert.equal(won.length, 1);
    assert.equal(await claim(config(), now + 179_999), undefined);
    const replacement = await claim(config(), now + 180_000);
    assert.notEqual(replacement.lease, won[0].lease);
    await assert.rejects(reserve(won[0], () => now + 180_000), { kind: 'revoked' });
    assert.equal((await get()).lease, replacement.lease);
  });

  it('Postgres enforces exact shared limits under contention, across opt-out and at the next UTC boundary', async () => {
    for (const [kind, max, window] of [
      ['account', 288, day], ['global', 2880, day], ['minute', 150, 60_000], ['watch', 4, day],
    ] as const) {
      await execSql('DELETE FROM mail_gmail_usage');
      await start();
      const row = await claim(config(), now);
      const key = kind === 'account' || kind === 'watch' ? kind + ':' + row.mailbox : kind;
      await rows('INSERT INTO mail_gmail_usage(bucket,boundary,spent) VALUES ($1,$2,$3)', [key, now + window, max - 1]);
      const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => reserve(row, clock, kind === 'watch')));
      assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
      for (const attempt of attempts) {
        if (attempt.status === 'rejected') {
          assert.equal(attempt.reason.kind, 'transient');
          assert.equal(attempt.reason.retryMs, window);
        }
      }
      const used = await rows<{ spent: number }>('SELECT spent FROM mail_gmail_usage WHERE bucket=$1', [key]);
      assert.equal(used[0].spent, max);
      await disable(user, id);
      await start();
      const late = await claim(config(), now + window - 1);
      await assert.rejects(reserve(late, () => now + window - 1, kind === 'watch'), { retryMs: 1 });
      await reserve(late, () => now + window, kind === 'watch');
      await disable(user, id);
    }
    assert.deepEqual(calls, []);
  });

  it('Postgres rolls back a rejected final batch without losing the cursor or duplicating work on retry', async () => {
    await start();
    await run();
    const old = await checkpoint();
    await signal(config(), email, String(initial + 1n), now);
    now += 5000;
    response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
    await execSql("CREATE FUNCTION fail_commit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END; $$ LANGUAGE plpgsql; " +
      "CREATE TRIGGER fail_commit BEFORE UPDATE OF checkpoint ON mail_gmail_watches FOR EACH ROW " +
      "WHEN (NEW.failures=0 AND NEW.lease IS NULL) EXECUTE FUNCTION fail_commit()");
    try { await run(); }
    finally { await execSql('DROP TRIGGER fail_commit ON mail_gmail_watches; DROP FUNCTION fail_commit()'); }
    assert.deepEqual(await checkpoint(), old);
    assert.equal((await get()).failures, 1);
    assert.deepEqual(await list(), []);
    now += 30_000;
    await run();
    assert.equal((await checkpoint()).cursor, String(initial + 1n));
    assert.equal((await list()).length, 1);
    assert.equal(calls.filter(action => action === 'messages/new').length, 2);
    const [item] = await list();
    const saved = await Promise.all(Array.from({ length: 5 }, () =>
      createMailTask(config().mail, user, id, item.ticket, item.title)));
    assert.equal(saved.filter(Boolean).length, 1);
    assert.equal((await rows('SELECT id FROM tasks', [])).length, 1);
  });

  it('Postgres keeps the cursor at the last complete page when pagination exceeds 20 pages', async () => {
    await start();
    let pages = 0;
    response = url => {
      if (!url.pathname.endsWith('/history')) return fixture(url);
      pages++;
      return Response.json({ historyId: String(initial + BigInt(pages)), nextPageToken: 'next' });
    };
    await run();
    assert.equal(pages, 20);
    assert.equal((await get()).paused, 'capacity');
    assert.equal((await checkpoint()).cursor, String(initial));
    assert.equal((await checkpoint()).items.length, 0);
  });

  it('Postgres stores 100 unique subjects, expires them in 24 hours and pauses on an oversized round', async () => {
    await start();
    let size = 100;
    response = url => {
      if (url.pathname.endsWith('/history')) return Response.json({
        historyId: String(initial + 1n),
        history: [{ messagesAdded: Array.from({ length: size }, (_, i) => ({ message: { id: 'id' + i } })) }],
      });
      if (url.pathname.includes('/messages/')) return Response.json({
        labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: 'Teste ' + url.pathname.split('/').pop() }] },
      });
      return fixture(url);
    };
    await run();
    assert.equal((await list()).length, 100);
    now += day - 1;
    assert.equal((await list()).length, 100);
    now++;
    assert.deepEqual(await list(), []);
    size = 101;
    await run();
    assert.equal((await get()).paused, 'capacity');
    assert.equal((await checkpoint()).items.length, 0);
    assert.equal((await checkpoint()).cursor, String(initial + 1n));
    assert.equal(calls.filter(action => action.startsWith('messages/')).length, 100);
  });

  it('Postgres writes a pending signal, encrypted checkpoint, confirmed task, budget and live lease', async () => {
    response = url => url.pathname.endsWith('/history') ? changes(initial + 1n) : fixture(url);
    await start();
    await run();
    const [item] = await list();
    assert.ok(item);
    assert.ok(await createMailTask(config().mail, user, id, item.ticket, 'Tarefa de teste'));
    assert.equal(await post(envelope(initial + 2n)), 204);
    now += 5000;
    assert.ok(await claim(config(), now));
    assert.equal((await checkpoint()).cursor, String(initial + 1n));
    assert.equal((await rows<{ spent: number }>("SELECT spent FROM mail_gmail_usage WHERE bucket='global'", []))[0].spent, 5);
  });
}

if (recovering) {
  it('Postgres recovery after immediate shutdown and migrations retains state and resumes exactly once', async () => {
    const watch = await get();
    assert.ok(watch.hint && watch.lease);
    assert.equal(await post(envelope(initial + 2n)), 204);
    assert.equal((await get()).hint, watch.hint);
    const saved = await checkpoint();
    assert.equal(saved.cursor, String(initial + 1n));
    assert.equal(saved.items[0].subject, 'Revisar contrato');
    assert.equal(saved.expiration, now + 7 * day);
    assert.equal(saved.renew, now + day);
    assert.deepEqual(await rows('SELECT bucket,spent FROM mail_gmail_usage ORDER BY bucket', []), [
      { bucket: 'account:' + watch.mailbox, spent: 5 },
      { bucket: 'global', spent: 5 },
      { bucket: 'minute', spent: 5 },
      { bucket: 'watch:' + watch.mailbox, spent: 1 },
    ]);
    assert.deepEqual(await rows('SELECT title FROM tasks', []), [{ title: 'Tarefa de teste' }]);
    assert.deepEqual(await list(), []);
    now += 5000;
    assert.equal(await run(), false);
    assert.deepEqual(calls, []);
    now += 180_001;
    response = url => {
      if (url.pathname.endsWith('/history')) {
        assert.equal(url.searchParams.get('startHistoryId'), String(initial + 1n));
        return changes(initial + 2n);
      }
      return fixture(url);
    };
    assert.equal(await run(), true);
    assert.deepEqual(calls, ['token', 'history', 'messages/new']);
    assert.equal((await checkpoint()).cursor, String(initial + 2n));
    assert.equal((await checkpoint()).items.length, 0); // Already confirmed before the restart.
    assert.equal(await run(), false);
    assert.equal((await rows('SELECT id FROM tasks', [])).length, 1);
    assert.deepEqual(await list(), []);
    assert.equal(await disconnect(user, 'gmail', id), true);
    assert.equal(await get(), undefined);
    assert.equal((await rows('SELECT id FROM tasks', [])).length, 1);
  });
}
