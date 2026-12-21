// Offline protocol fixtures. Loaded only by mail-instance.cjs after its
// environment and outbound socket guards. No passthrough to native fetch.
'use strict';
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { z } = require('zod');
const { mailConfig, providers } = require('../src/services/mail/providers');
const { status, start, callback, complete } = require('../src/services/mail/connections');
const { disconnect } = require('../src/services/mail/store');
const { preview, analyze, createMailTask } = require('../src/services/mail/tasks');
const { dueDate } = require('../src/services/mail/analysis');

const messages = require('./mail-fixtures.cjs');
const received = '2032-03-18T01:20:00Z'; // March 17 in São Paulo
const context = new AsyncLocalStorage();

function simulatedModel(session, init) {
  const request = JSON.parse(init.body);
  const { text, receivedDate } = JSON.parse(request.messages[1].content);
  assert.ok(session.permitBody && session.message && text === session.message[1] && receivedDate === '2032-03-17');
  assert.ok(request.store === false && !request.tools);
  const english = request.messages[0].content.endsWith('in English.');
  const tasks = session.message[2].map(([pt, en, date]) => ({ title: english ? en : pt, dueDate: date }));
  session.excerpt = text;
  session.receivedDate = receivedDate;
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ tasks }) } }] });
}

async function dispatch(input, init) {
  const session = context.getStore();
  if (!session || init?.redirect !== 'error') throw new Error('Offline only');
  const { provider, email, user } = session;
  const gmail = provider === 'gmail';
  const adapter = providers[provider];
  const url = new URL(input);
  if (init.method === 'POST' && url.href === 'https://api.openai.com/v1/chat/completions') {
    return simulatedModel(session, init);
  }
  const prefix = 'fixture-' + user + '-' + provider + '-';
  if (init.method === 'POST' && url.href === adapter.token) {
    const form = init.body;
    const code = form.get('code') || form.get('refresh_token');
    assert.ok(code === prefix + 'basic' || code === prefix + 'body');
    const scope = adapter.scopes(code === prefix + 'body').join(' ');
    return Response.json({ scope, access_token: code, refresh_token: code });
  }
  assert.equal(init.method, 'GET');
  const token = new Headers(init.headers).get('authorization');
  const bodyAccess = token === 'Bearer ' + prefix + 'body';
  assert.ok(bodyAccess || token === 'Bearer ' + prefix + 'basic');
  const base = gmail ? 'https://gmail.googleapis.com/gmail/v1/users/me' : 'https://graph.microsoft.com/v1.0/me';
  const endpoint = url.origin + url.pathname;
  if (gmail && endpoint === base + '/profile') return Response.json({ emailAddress: email });
  if (!gmail && endpoint === 'https://graph.microsoft.com/oidc/userinfo') return Response.json({ sub: email, email });
  const inbox = messages[provider];
  if (endpoint === base + (gmail ? '/messages' : '/mailFolders/inbox/messages')) {
    assert.ok(!session.permitBody);
    return Response.json(gmail
      ? { messages: inbox.map((_, i) => ({ id: String(i) })) }
      : { value: inbox.map(([subject], i) => ({ id: String(i), subject })) });
  }
  const index = inbox.findIndex((_, i) => endpoint === base + '/messages/' + i);
  assert.ok(index >= 0);
  const [subject, text] = inbox[index];
  if (gmail && url.searchParams.get('format') === 'metadata') {
    return Response.json({ payload: { headers: [{ name: 'Subject', value: subject }] } });
  }
  assert.ok(bodyAccess && session.permitBody);
  session.message = inbox[index];
  return Response.json(gmail
    ? { internalDate: String(Date.parse(received)), payload: {
        mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') },
      } }
    : { receivedDateTime: received, body: { contentType: 'text', content: text } });
}

const begin = z.union([
  z.strictObject({ consent: z.literal(true) }),
  z.strictObject({ consent: z.literal(true), accountId: z.uuid(), bodyAccess: z.literal(true) }),
]);
const decision = z.strictObject({ state: z.string().max(256), verifier: z.string().length(43), approved: z.boolean() });
const analysis = z.strictObject({ ticket: z.string().min(1).max(2048), simulateAI: z.literal(true) });
const confirmation = z.strictObject({
  ticket: z.string().max(512), title: z.string().trim().min(1).max(200),
  dueDate: dueDate.optional(), confirmed: z.literal(true),
});

module.exports = function simulation(db, taskWrite, automatic = false) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.DATABASE_URL, 'sqlite::memory:');
  global.fetch = dispatch;
  // Nonfunctional labels used only by the existing configuration checks. The
  // temporary encryption key dies with SQLite. No provider URL goes to the UI.
  process.env.FRONTEND_URL = 'http://localhost:3000';
  process.env.MAIL_TOKEN_KEY = randomBytes(32).toString('hex');
  process.env.MAIL_AI_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'offline-fixture';
  for (const provider of ['gmail', 'outlook']) {
    const prefix = 'MAIL_' + provider.toUpperCase();
    process.env[prefix + '_CLIENT_ID'] = provider + '-fixture';
    process.env[prefix + '_CLIENT_SECRET'] = 'offline-fixture';
    process.env[prefix + '_REDIRECT_URI'] = 'http://localhost:3001/api/mail/' + provider + '/callback';
  }

  // Serialize timers, stream snapshots, resets and user writes on one SQLite handle.
  let tail = Promise.resolve();
  function serial(work) {
    const next = tail.then(work);
    tail = next.catch(() => {});
    return next;
  }
  const arrivals = automatic ? require('./mail-arrivals.cjs')(serial) : null;
  const pending = new Map();
  const fail = code => ({ code, data: { error: 'simulation' } });
  const ok = (data = { success: true }) => ({ code: 200, data });

  async function handle(user, path, input, locale) {
    if (taskWrite && path.startsWith('/api/tasks/')) return taskWrite(db, user, path, input);
    if (path === '/api/instance/reset') {
      if (!z.strictObject({ confirmed: z.literal(true) }).safeParse(input).success) return fail(400);
      await db.exec('BEGIN');
      try {
        for (const table of ['mail_oauth', 'mail_connections', 'tasks']) {
          await db.run('DELETE FROM ' + table + ' WHERE user_id = ?', [user.id]);
        }
        await db.exec('COMMIT');
      } catch (error) {
        await db.exec('ROLLBACK');
        throw error;
      }
      arrivals?.invalidate(user.id);
      for (const name of ['gmail', 'outlook']) pending.delete(user.id + name);
      return ok();
    }
    const review = automatic && /^\/api\/pending-tasks\/([a-f0-9-]{36})\/(confirm|reject|analyze)$/.exec(path);
    if (review) {
      const [, taskId, action] = review;
      const item = await arrivals.find(user.id, taskId);
      if (!item) return fail(404);
      const { feed } = item;
      const config = mailConfig(feed.provider);
      if (action === 'reject') {
        if (!z.strictObject({ rejected: z.literal(true) }).safeParse(input).success) return fail(400);
        arrivals.remove(item);
        return ok();
      }
      if (action === 'confirm') {
        if (!z.strictObject({ confirmed: z.literal(true) }).safeParse(input).success) return fail(400);
        const saved = await createMailTask(config, user.id, feed.id, item.ticket, item.title, item.dueDate ?? null);
        if (!saved) return fail(409);
        arrivals.remove(item);
        return ok(saved);
      }
      if (!z.strictObject({ consent: z.literal(true), simulateAI: z.literal(true) }).safeParse(input).success) return fail(400);
      if (!item.analysisTicket) return fail(403);
      const session = { user: user.id, email: user.name.toLowerCase() + '@' + feed.provider + '.example.test',
        provider: feed.provider, permitBody: true };
      return context.run(session, async () => {
        const suggestions = await analyze(config, user.id, feed.id, item.analysisTicket, locale);
        if (!suggestions) return fail(409);
        arrivals.remember(feed.id, suggestions);
        arrivals.analyzed(item, suggestions);
        return ok({ count: suggestions.length });
      });
    }
    const match = /^\/api\/mail\/(gmail|outlook)\/(connect|decision|accounts\/([a-f0-9-]{36})\/(preview|analyze|tasks|disconnect|arrivals))$/.exec(path);
    if (!match) return fail(404);
    const [, provider, step, id, action] = match;
    const config = mailConfig(provider);
    const email = user.name.toLowerCase() + '@' + provider + '.example.test';
    const key = user.id + provider;
    const session = { user: user.id, email, provider, permitBody: false };
    return context.run(session, async () => {
      if (step === 'connect') {
        const request = begin.safeParse(input);
        if (!request.success) return fail(400);
        const target = request.data.accountId;
        const accounts = (await status(user.id, provider)).accounts;
        if (target ? !accounts.some(a => a.id === target && !a.bodyAccess) : accounts.length) return fail(409);
        const { url, verifier } = await start(config, user.id, target);
        const params = new URL(url).searchParams;
        const state = params.get('state');
        pending.set(key, { state, full: Boolean(target) });
        return ok({ email, state, verifier, scope: params.get('scope'), full: Boolean(target) });
      }
      if (step === 'decision') {
        const request = decision.safeParse(input);
        if (!request.success) return fail(400);
        const { approved, state, verifier } = request.data;
        const flow = pending.get(key);
        if (!flow || flow.state !== state) return fail(409);
        pending.delete(key);
        const code = 'fixture-' + user.id + '-' + provider + '-' + (flow.full ? 'body' : 'basic');
        const handoff = await callback(config, state, approved ? code : null);
        if (!approved) return ok();
        if (!handoff || !await complete(config, user.id, handoff, verifier)) return fail(409);
        arrivals?.invalidate(user.id, provider);
        return ok();
      }
      if (action === 'arrivals') {
        if (!arrivals) return fail(404);
        const result = await arrivals.set(user.id, provider, id, input);
        return result === 200 ? ok() : fail(result);
      }
      if (action === 'preview' && arrivals) return fail(404);
      if (action === 'preview' && z.strictObject({}).safeParse(input).success) {
        const suggestions = await preview(config, user.id, id);
        return suggestions ? ok({ suggestions }) : fail(404);
      }
      if (action === 'analyze') {
        const request = analysis.safeParse(input);
        if (!request.success) return fail(400);
        if (arrivals && !arrivals.authorized(id, request.data.ticket)) return fail(409);
        session.permitBody = true;
        const suggestions = await analyze(config, user.id, id, request.data.ticket, locale);
        if (suggestions) arrivals?.remember(id, suggestions);
        return suggestions ? ok({ suggestions, excerpt: session.excerpt, receivedDate: session.receivedDate }) : fail(409);
      }
      if (action === 'tasks') {
        const request = confirmation.safeParse(input);
        if (!request.success) return fail(400);
        const { ticket, title, dueDate } = request.data;
        if (arrivals && !arrivals.authorized(id, ticket)) return fail(409);
        const saved = await createMailTask(config, user.id, id, ticket, title, dueDate);
        return saved ? ok(saved) : fail(409);
      }
      if (action === 'disconnect' && z.strictObject({ confirmed: z.literal(true) }).safeParse(input).success) {
        if (!await disconnect(user.id, provider, id)) return fail(404);
        arrivals?.invalidate(user.id, provider);
        pending.delete(key);
        return ok();
      }
      return fail(400);
    });
  }

  const simulate = (user, path, input, locale) => serial(() => handle(user, path, input, locale));
  simulate.arrivals = arrivals;
  simulate.pending = user => serial(() => arrivals?.pending(user.id) ?? []);
  return simulate;
};
