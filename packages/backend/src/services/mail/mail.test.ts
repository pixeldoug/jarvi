import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, before, beforeEach, it } from 'node:test';
import express from 'express';
import { getDatabase, initializeDatabase } from '../../database';
import { callback, complete, start, status } from './connections';
import { mailConfig, type ProviderId } from './providers';
import { digest } from './secrets';
import { FREE_LIMITS, getUsage, recordUsage } from '../planService';
import { disconnect } from './store';
import { createMailTask, preview } from './tasks';

const google = 'https://www.googleapis.com/auth/gmail.metadata';
const gmail = () => mailConfig('gmail')!;
const outlook = () => mailConfig('outlook')!;
const localFetch = global.fetch;
let server: Server;
let origin: string;
let sign: (id: string) => string;
let account = 'ana';
let rejectScope = false;
let failRead = false;
const calls: { url: URL; method: string; body?: URLSearchParams; headers: Headers }[] = [];

before(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', JARVI_FORCE_PLAN: 'free',
    JWT_SECRET: 'test-only'.repeat(8), MAIL_TOKEN_KEY: 'ab'.repeat(32),
    FRONTEND_URL: 'http://localhost:3000', GOOGLE_CLIENT_ID_OAUTH: 'calendar-test',
  });
  for (const provider of ['gmail', 'outlook']) {
    const prefix = 'MAIL_' + provider.toUpperCase();
    process.env[prefix + '_CLIENT_ID'] = provider + '-test';
    process.env[prefix + '_CLIENT_SECRET'] = 'fake';
    process.env[prefix + '_REDIRECT_URI'] = 'http://localhost:3001/api/mail/' + provider + '/callback';
  }
  await initializeDatabase();
  const { generateToken } = await import('../../middleware/auth');
  sign = id => generateToken({ id, name: id, email: id + '@example.test' });
  const app = express();
  app.use(express.json());
  app.use('/api/mail', (await import('../../routes/mailRoutes')).default);
  app.use('/api/gmail', (await import('../../routes/gmailRoutes')).default);
  app.use((await import('../../middleware/errorHandler')).errorHandler);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  origin = 'http://127.0.0.1:' + address.port + '/api/mail/';

  // No passthrough to a provider, including on an unexpected request.
  global.fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = init?.body as URLSearchParams | undefined;
    calls.push({ url, method: init?.method ?? '', headers, body });
    assert.equal(init?.redirect, 'error');
    if (url.href === 'https://oauth2.googleapis.com/token' ||
        url.href === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
      assert.equal(init?.method, 'POST');
      const ms = url.host === 'login.microsoftonline.com';
      return Response.json({
        access_token: 'access-private', refresh_token: body?.has('code') ? 'original-private' : 'rotated-private',
        scope: (ms ? 'openid email Mail.ReadBasic' : google) + (rejectScope ? ' Mail.Send' : ''),
      });
    }
    assert.equal(init?.method, 'GET');
    assert.equal(headers.get('Authorization'), 'Bearer access-private');
    if (url.host === 'gmail.googleapis.com') {
      if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: account + '@example.test' });
      if (url.pathname.endsWith('/messages')) {
        assert.equal(url.searchParams.get('labelIds'), 'INBOX');
        assert.equal(url.searchParams.get('maxResults'), '10');
        assert.equal(url.searchParams.get('fields'), 'messages(id)');
        assert.ok(!url.searchParams.has('q'));
        return Response.json({ messages: [{ id: 'msg1' }, { id: 'msg1' }] });
      }
      assert.equal(url.pathname, '/gmail/v1/users/me/messages/msg1');
      assert.equal(url.searchParams.get('format'), 'metadata');
      assert.deepEqual(url.searchParams.getAll('metadataHeaders'), ['Subject']);
      if (failRead) return Response.json({ error: 'secret debug' }, { status: 429 });
      return Response.json({ snippet: 'secret snippet', payload: { headers: [
        { name: 'From', value: 'private sender' }, { name: 'subject', value: 'Revisar\ncontrato\u202e' },
      ] } });
    }
    assert.equal(url.host, 'graph.microsoft.com');
    if (url.pathname === '/oidc/userinfo') return Response.json({ sub: account, email: account + '@example.test' });
    assert.equal(url.pathname, '/v1.0/me/mailFolders/inbox/messages');
    assert.equal(url.searchParams.get('$select'), 'id,subject');
    assert.equal(url.searchParams.get('$top'), '10');
    assert.equal(headers.get('Prefer'), 'IdType="ImmutableId"');
    return Response.json({ value: [
      { id: 'msg1', subject: 'Revisar contrato', bodyPreview: 'private' }, { id: 'msg2', subject: null },
    ], '@odata.nextLink': 'https://unexpected.invalid' });
  };
});

beforeEach(async () => {
  calls.length = 0;
  account = 'ana';
  rejectScope = failRead = false;
  await getDatabase().exec(
    "DELETE FROM mail_connections; DELETE FROM mail_oauth; DELETE FROM tasks; DELETE FROM plan_usage_items; " +
    "DELETE FROM users; INSERT INTO users(id,name,email,password,google_access_token,google_refresh_token) " +
    "VALUES ('a','Ana','a@example.test','x','legacy-access','legacy-refresh'),('b','B','b@example.test','x',NULL,NULL);",
  );
});

after(async () => {
  global.fetch = localFetch;
  server?.close();
  await getDatabase().close();
});

async function api(path: string, user = 'a', body?: unknown, method = body ? 'POST' : 'GET') {
  return localFetch(origin + path, {
    method, redirect: 'manual', body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: 'Bearer ' + sign(user) } : {}) },
  });
}

async function connect(provider: ProviderId, user = 'a') {
  const config = mailConfig(provider)!;
  const { url, verifier } = await start(config, user);
  const state = new URL(url).searchParams.get('state')!;
  const handoff = await callback(config, state, 'code-private');
  assert.ok(handoff);
  assert.ok(await complete(config, user, handoff, verifier));
  return (await status(user, provider)).accounts.find(item => item.email === account + '@example.test')!.id;
}

it('fails closed with no key, unsafe callback or a shared Calendar client', () => {
  const env = { ...process.env };
  try {
    delete process.env.MAIL_TOKEN_KEY;
    assert.equal(gmail(), null);
    assert.equal(outlook(), null);
    process.env.MAIL_TOKEN_KEY = env.MAIL_TOKEN_KEY;
    process.env.MAIL_GMAIL_CLIENT_ID = 'calendar-test';
    assert.equal(gmail(), null);
    process.env.MAIL_OUTLOOK_REDIRECT_URI = 'http://invalid.test/api/mail/outlook/callback';
    assert.equal(outlook(), null);
  } finally { process.env = env; }
});

it('requires consent, PKCE, same tab, provider and authenticated owner, consumes state and handoff once', async () => {
  assert.equal((await api('gmail/status', '')).status, 401);
  assert.equal((await api('gmail/connect', 'a', {})).status, 400);
  const result = await api('gmail/connect', 'a', { consent: true });
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  const { url, verifier } = await result.json() as Awaited<ReturnType<typeof start>>;
  const params = new URL(url).searchParams;
  assert.equal(params.get('scope'), google);
  assert.equal(params.get('include_granted_scopes'), 'false');
  assert.equal(params.get('code_challenge'), digest(verifier));
  assert.equal(params.get('code_challenge_method'), 'S256');
  const state = params.get('state')!;
  assert.equal(await callback(outlook(), state, 'code'), null);
  const redirected = await api('gmail/callback?code=code-private&state=' + state, '');
  const location = new URL(redirected.headers.get('location')!);
  assert.equal(location.origin, 'http://localhost:3000');
  assert.ok(!location.href.includes('code-private'));
  const handoff = location.searchParams.get('handoff');
  assert.ok(handoff);
  assert.equal(await callback(gmail(), state, 'code'), null);
  const pending = JSON.stringify(await getDatabase().get('SELECT * FROM mail_oauth'));
  for (const secret of [state, verifier, handoff, 'code-private']) assert.ok(!pending.includes(secret));
  for (const [p, user, proof] of [['gmail', 'b', verifier], ['outlook', 'a', verifier], ['gmail', 'a', state]]) {
    assert.equal((await api(p + '/complete', user, { handoff, verifier: proof })).status, 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await api('gmail/complete', 'a', { handoff, verifier })).status, 200);
  assert.equal((await api('gmail/complete', 'a', { handoff, verifier })).status, 400);
  assert.equal(calls[0].body?.get('code_verifier'), verifier);
  assert.equal(calls.length, 2);
  assert.equal((await status('b', 'gmail')).accounts.length, 0);
});

it('rejects expired, denied and over-scoped grants without replacing an account', async () => {
  const id = await connect('outlook');
  const { url } = await start(outlook(), 'a');
  const params = new URL(url).searchParams;
  assert.equal(params.get('scope'), 'https://graph.microsoft.com/Mail.ReadBasic offline_access openid email');
  const state = params.get('state')!;
  await getDatabase().run('UPDATE mail_oauth SET expires_at=0');
  assert.equal(await callback(outlook(), state, 'code'), null);
  const fresh = new URL((await start(outlook(), 'a')).url).searchParams.get('state')!;
  const denied = await api('outlook/callback?error=private&state=' + fresh, '');
  assert.ok(!denied.headers.get('location')!.includes('private'));
  assert.equal(await callback(outlook(), fresh, 'code'), null);
  rejectScope = true;
  await assert.rejects(connect('outlook'), /scope/);
  await assert.rejects(connect('gmail'), /scope/);
  assert.equal((await status('a', 'outlook')).accounts[0].id, id);
  await assert.rejects(preview(outlook(), 'a', id), /scope/);
});

for (const provider of ['gmail', 'outlook'] as const) {
  it(provider + ': reads subjects only on request, rotates secrets, creates one confirmed task and enforces ownership', async () => {
    const id = await connect(provider);
    const config = mailConfig(provider)!;
    const path = provider + '/accounts/' + id;
    const stored = JSON.stringify(await getDatabase().get('SELECT * FROM mail_connections'));
    assert.doesNotMatch(stored, /private|example\.test/);
    assert.equal((await api(path + '/preview', 'b', {})).status, 404);
    assert.equal(calls.length, 2);
    const result = await api(path + '/preview', 'a', {});
    const { suggestions } = await result.json() as { suggestions: NonNullable<Awaited<ReturnType<typeof preview>>> };
    assert.equal(suggestions.length, 1);
    const [suggestion] = suggestions;
    assert.equal(suggestion.title, 'Revisar contrato');
    assert.doesNotMatch(JSON.stringify(suggestions), /private|secret|msg1/);
    assert.deepEqual(await getDatabase().all('SELECT * FROM tasks'), []);
    assert.deepEqual(await getDatabase().all('SELECT * FROM pending_tasks'), []);
    assert.equal((await api(path + '/tasks', 'a', suggestion)).status, 400);
    const body = { ...suggestion, title: 'Validar proposta', confirmed: true };
    assert.equal((await api(path + '/tasks', 'b', body)).status, 409);
    assert.equal((await api(path + '/tasks', 'a', { ...body, ticket: 'invalid' })).status, 409);
    const saves = await Promise.all([1, 2].map(() => api(path + '/tasks', 'a', body)));
    assert.deepEqual(saves.map(r => r.status).sort(), [201, 409]);
    assert.deepEqual(await getDatabase().all('SELECT user_id, source, title, description, due_date FROM tasks'),
      [{ user_id: 'a', source: provider, title: 'Validar proposta', description: null, due_date: null }]);
    assert.deepEqual(await preview(config, 'a', id), []);
    assert.equal(calls.filter(c => c.body).at(-1)?.body?.get('refresh_token'), 'rotated-private');
    assert.equal((await api(path, 'b', undefined, 'DELETE')).status, 404);
    assert.equal((await api(path, 'a', undefined, 'DELETE')).status, 200);
    assert.equal(await preview(config, 'a', id), null);
    assert.equal((await getDatabase().all('SELECT * FROM tasks')).length, 1);
  });
}

it('isolates accounts and providers, stale disconnects and previews, including legacy Gmail and Calendar', async () => {
  const db = getDatabase();
  await db.run("INSERT INTO google_calendar_connections (user_id, access_token, refresh_token, connected_at, updated_at) VALUES ('a','cal-a','cal-r','now','now')");
  const first = await connect('gmail');
  const old = (await preview(gmail(), 'a', first))![0];
  const second = await connect('gmail');
  assert.notEqual(first, second);
  assert.ok(!await disconnect('a', 'gmail', first));
  assert.equal(await createMailTask(gmail(), 'a', first, old.ticket, 'old'), null);
  assert.equal(await createMailTask(gmail(), 'a', second, old.ticket, 'old'), null);
  const ms = await connect('outlook');
  account = 'other';
  const third = await connect('gmail');
  for (const [config, id] of [[gmail(), second], [gmail(), third], [outlook(), ms]] as const) {
    const [item] = (await preview(config, 'a', id))!;
    assert.ok(await createMailTask(config, 'a', id, item.ticket, item.title));
  }
  assert.equal((await db.all('SELECT * FROM tasks')).length, 3);
  await db.run('UPDATE mail_connections SET sealed = (SELECT sealed FROM mail_connections WHERE id = ?) WHERE id = ?', [third, second]);
  await assert.rejects(preview(gmail(), 'a', second));
  assert.ok(await disconnect('a', 'gmail', second));
  assert.equal((await status('a', 'gmail')).accounts[0].id, third);
  assert.equal((await status('a', 'outlook')).accounts[0].id, ms);
  assert.equal((await db.get("SELECT google_refresh_token FROM users WHERE id = 'a'")).google_refresh_token, 'legacy-refresh');
  assert.equal((await db.get("SELECT refresh_token FROM google_calendar_connections WHERE user_id = 'a'")).refresh_token, 'cal-r');
});

it('redacts provider failures, permits retry and discards a refresh racing disconnect', async () => {
  const id = await connect('gmail');
  failRead = true;
  const response = await api('gmail/accounts/' + id + '/preview', 'a', {});
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /secret|private|token/i);
  failRead = false;
  assert.equal((await preview(gmail(), 'a', id))!.length, 1);
  const fake = global.fetch;
  try {
    global.fetch = async (...args) => {
      await disconnect('a', 'gmail', id);
      return fake(...args);
    };
    await assert.rejects(preview(gmail(), 'a', id), /changed/);
    assert.deepEqual((await status('a', 'gmail')).accounts, []);
  } finally { global.fetch = fake; }
});

it('does not issue old grants or use the legacy mailbox for a preview', async () => {
  const db = getDatabase();
  await db.run("UPDATE users SET gmail_connected_at = CURRENT_TIMESTAMP WHERE id = 'a'");
  for (const path of ['connect', 'callback?code=private&state=secret', 'complete']) {
    const response = await api('../gmail/' + path, 'a', path === 'complete' ? { handoff: 'fake' } : undefined);
    assert.equal(response.status, 410);
    assert.doesNotMatch(await response.text(), /private|secret/);
  }
  assert.deepEqual(await status('a', 'gmail'), { legacy: true, configured: true, accounts: [] });
  assert.equal(await preview(gmail(), 'a', 'legacy'), null);
  assert.deepEqual(calls, []);
  const id = await connect('gmail');
  assert.equal((await api('../gmail/disconnect', 'a', undefined, 'DELETE')).status, 200);
  const updated = await status('a', 'gmail');
  assert.equal(updated.legacy, false);
  assert.equal(updated.accounts[0].id, id);
  assert.equal(calls.length, 2);
});

it('expires the handoff before exchange and hides malformed requests', async () => {
  const { url, verifier } = await start(gmail(), 'a');
  const state = new URL(url).searchParams.get('state')!;
  const handoff = await callback(gmail(), state, 'code-private');
  await getDatabase().run('UPDATE mail_oauth SET expires_at = 0');
  assert.equal(await complete(gmail(), 'a', handoff!, verifier), false);
  const broken = await localFetch(origin + 'gmail/complete?code=private', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'private',
  });
  assert.equal(broken.status, 400);
  assert.doesNotMatch(await broken.text(), /private|stack|detail/);
  assert.deepEqual(calls, []);
});

it('requires a current ticket and respects the same monthly limit as manual tasks', async t => {
  const id = await connect('outlook');
  const [item] = (await preview(outlook(), 'a', id))!;
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 601_000);
  assert.equal(await createMailTask(outlook(), 'a', id, item.ticket, item.title), null);
  clock.mock.restore();
  await recordUsage('a', 'task', Array.from({ length: FREE_LIMITS.task }, (_, i) => 'task-' + i));
  const full = await api('outlook/accounts/' + id + '/tasks', 'a', { confirmed: true, ...item });
  assert.equal(full.status, 403);
  assert.equal((await getUsage('a')).task, FREE_LIMITS.task);
  assert.deepEqual(await getDatabase().all('SELECT * FROM tasks'), []);
});

it('does not resurrect a disconnected account when a previous OAuth completion is still in flight', async () => {
  const id = await connect('gmail');
  const { url, verifier } = await start(gmail(), 'a');
  const state = new URL(url).searchParams.get('state')!;
  const handoff = await callback(gmail(), state, 'code');
  const fake = global.fetch;
  try {
    global.fetch = async (...args) => {
      if (String(args[0]).includes('/profile')) assert.ok(await disconnect('a', 'gmail', id));
      return fake(...args);
    };
    assert.equal(await complete(gmail(), 'a', handoff!, verifier), false);
    assert.deepEqual((await status('a', 'gmail')).accounts, []);
  } finally { global.fetch = fake; }
});
