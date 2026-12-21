// Dedicated single-provider server. Never mount in the production app or
// enable on a passwordless preview. No .env, SDK bootstrap or proxy.
'use strict';
const { createServer } = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { z } = require('zod');
const { assets, headers, prepareDatabase } = require('./mail-runtime.cjs');
const full = require('./mail-full.cjs');
const { isolate, install } = require('./mail-oauth-transport.cjs');

const users = [
  { id: 'mail-a', name: 'Ana', email: 'ana@example.test' },
  { id: 'mail-b', name: 'Bruno', email: 'bruno@example.test' },
];
const nonce = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const startInput = z.union([
  z.strictObject({ consent: z.literal(true) }),
  z.strictObject({ consent: z.literal(true), accountId: z.uuid(), bodyAccess: z.literal(true) }),
]);
const decision = z.strictObject({ confirmed: z.literal(true) });
const policy = headers['Content-Security-Policy']
  .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
  .replace("img-src 'self'", "img-src 'self' data: blob:; media-src 'self'; font-src 'self' data:");

function checkEnvironment() {
  const allowed = ['PATH', 'NODE_ENV', 'DATABASE_URL', '__CF_USER_TEXT_ENCODING'];
  if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL !== 'sqlite::memory:' ||
      Object.keys(process.env).some(key => !allowed.includes(key))) throw new Error('Use launcher');
}

function handler(db, files, options, sessions, config, within) {
  const { status, start, callback, complete } = require('../src/services/mail/connections');
  const { disconnect } = require('../src/services/mail/store');
  const { preview, analyze, createMailTask } = require('../src/services/mail/tasks');
  const { dueDate } = require('../src/services/mail/analysis');
  const { digest } = require('../src/services/mail/secrets');
  const { provider, body } = options;
  const base = '/api/mail/' + provider;
  const origin = config.frontend;
  const authority = new URL(origin).host;
  const app = provider === 'gmail' ? 'gmail' : 'outlook-mail';
  const result = (data, code = 200) => ({ code, data });
  const fail = code => result({ error: 'unavailable' }, code);
  const analysis = z.strictObject({ ticket: z.string().min(1).max(2048), simulateAI: z.literal(true) });
  const confirmation = z.strictObject({
    ticket: z.string().max(512), title: z.string().trim().min(1).max(200),
    dueDate: dueDate.optional(), confirmed: z.literal(true),
  });

  async function handle(user, path, input, locale) {
    if (path === base + '/connect') {
      const parsed = startInput.safeParse(input);
      if (!parsed.success) return fail(400);
      const target = parsed.data.accountId;
      const accounts = (await status(user.id, provider)).accounts;
      if (target ? !body || !accounts.some(row => row.id === target && !row.bodyAccess) : accounts.length) {
        return fail(409);
      }
      return result(await start(config, user.id, target));
    }
    if (path === base + '/complete') {
      const { handoff, verifier } = z.strictObject({ handoff: nonce, verifier: nonce }).parse(input);
      const accepted = await within('complete', () => complete(config, user.id, handoff, verifier));
      return accepted ? result({ success: true }) : fail(409);
    }
    const match = /^\/accounts\/([a-f0-9-]{36})\/(preview|analyze|tasks|disconnect)$/.exec(path.slice(base.length));
    if (!match || !path.startsWith(base + '/')) return fail(404);
    const [, id, action] = match;
    if (action === 'disconnect') {
      decision.parse(input);
      return await disconnect(user.id, provider, id) ? result({ success: true }) : fail(404);
    }
    if (action === 'preview') {
      z.strictObject({}).parse(input);
      const suggestions = await within(action, () => preview(config, user.id, id));
      return suggestions ? result({ suggestions }) : fail(404);
    }
    if (action === 'analyze') {
      if (!body) return fail(403);
      const { ticket } = analysis.parse(input);
      const suggestions = await within(action, () => analyze(config, user.id, id, ticket, locale));
      return suggestions ? result({ suggestions }) : fail(409);
    }
    const item = confirmation.parse(input);
    const task = await createMailTask(config, user.id, id, item.ticket, item.title, item.dueDate);
    return task ? result(task) : fail(409);
  }

  async function finish(url) {
    const params = url.searchParams;
    const destination = '/apps?app=' + app + '#';
    try {
      const state = params.get('state');
      if (params.getAll('state').length !== 1 || !state || state.length > 256 ||
          !/^(?:[a-zA-Z0-9_-]{43}|v1\.[a-zA-Z0-9_-]+)$/.test(state)) return destination + 'denied';
      const code = params.get('code');
      const valid = !params.has('error') && params.getAll('code').length === 1 && code && code.length <= 8192;
      const handoff = await callback(config, state, valid ? code : null);
      if (handoff) return destination + 'handoff=' + handoff;
    } catch { /* Never reflect a provider error, code or URL. */ }
    return destination + 'denied';
  }

  const requests = new Map();
  return async (req, res) => {
    const reply = (code, type, data, extra) => {
      res.writeHead(code, { ...headers, 'Content-Security-Policy': policy, 'Content-Type': type, ...extra });
      res.end(data);
    };
    const json = (code, data = { error: 'unavailable' }) => reply(code, 'application/json', JSON.stringify(data));
    try {
      if (req.headers.host !== authority || !req.url.startsWith('/') || req.url.startsWith('//')) return json(403);
      const url = new URL(req.url, origin);
      if (url.origin !== origin || url.hash) return json(400);
      const path = url.pathname;
      const site = req.headers['sec-fetch-site'];
      if (req.method === 'GET' && path === base + '/callback') {
        if (req.headers['sec-fetch-mode'] && req.headers['sec-fetch-mode'] !== 'navigate') return json(403);
        return reply(303, 'text/plain', '', { Location: await finish(url) });
      }
      if (url.search && !full.appQuery.test(req.url)) return json(400);
      const file = files.get(path);
      if (file && req.method === 'GET') return reply(200, ...file);
      if (url.search || !path.startsWith('/api/') || (site && site !== 'same-origin') ||
          (req.headers.origin && req.headers.origin !== origin)) return json(403);
      const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '');
      const user = token && sessions.get(digest(token[1]));
      if (!user) return json(401);
      const locale = req.headers['x-jarvi-locale'] === 'en-US' ? 'en-US' : 'pt-BR';
      if (req.method === 'GET') {
        if (path === '/api/instance') return json(200, { provider, body, name: user.name, ai: 'fixture' });
        if (path === base + '/status') return json(200, await status(user.id, provider));
        if (/^\/api\/mail\/(gmail|outlook)\/status$/.test(path)) {
          return json(200, { configured: false, aiConfigured: false, accounts: [] });
        }
        const data = await full.read(db, user, path, locale);
        return data === undefined ? json(404) : json(200, data);
      }
      const toggle = req.method === 'PATCH' && path.startsWith('/api/tasks/');
      if (!toggle && (req.method !== 'POST' || !path.startsWith(base + '/'))) return json(405);
      if (req.headers.origin !== origin || req.headers['x-jarvi-simulation'] !== '1' ||
          req.headers['content-type'] !== 'application/json') return json(403);
      const recent = (requests.get(user.id) || []).filter(at => at > Date.now() - 60000);
      if (recent.length >= 24) return json(429);
      requests.set(user.id, [...recent, Date.now()]);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) return json(413);
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString());
      const response = await (toggle ? full.write(db, user, path, input) : handle(user, path, input, locale));
      return json(response.code, response.data);
    } catch (error) {
      return json(error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 502);
    }
  };
}

async function launch({ mode, provider, body = false, prompt, fixture }) {
  checkEnvironment();
  const live = mode === 'live';
  if (!['check', 'live', 'fixture'].includes(mode) || !['gmail', 'outlook'].includes(provider) ||
      (live && (fixture || !process.stdin.isTTY || !process.stdout.isTTY))) throw new Error('Invalid invocation');
  const transport = isolate(live);
  const files = await assets(full, true);
  require('ts-node/register/transpile-only');
  const db = await prepareDatabase(users);
  const { nonce, digest } = require('../src/services/mail/secrets');
  if (mode === 'check') {
    await db.close();
    console.log('Preflight OK: full UI, memory SQLite, no listeners, no OAuth, no external AI.');
    return;
  }

  let ready;
  const listen = (req, res) => {
    if (ready) return ready(req, res);
    res.writeHead(503, headers);
    res.end();
  };
  const servers = [];
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    ready = undefined;
    for (const server of servers) {
      if (server.listening) server.close();
      server.closeAllConnections();
    }
    await db.close();
  };
  try {
    // Own both loopbacks before asking for any input. A second localhost
    // service on the other address family must never get the callback.
    let port = live ? 3001 : 0;
    for (const host of ['127.0.0.1', '::1']) {
      const server = createServer({ maxHeaderSize: 24576 }, listen);
      servers.push(server);
      server.listen({ host, port, ipv6Only: host === '::1' });
      await once(server, 'listening');
      port = server.address().port;
    }
    const origin = 'http://localhost:' + port;
    const { clientId, secret, email } = z.strictObject({
      clientId: z.string().trim().min(6).max(512), secret: z.string().min(6).max(1024),
      email: z.email().max(254).toLowerCase(),
    }).parse(live ? await prompt(provider) : fixture.settings);
    // The real secret stays in the server config, never in the build or env.
    process.env.FRONTEND_URL = origin;
    process.env.MAIL_TOKEN_KEY = randomBytes(32).toString('hex');
    const prefix = 'MAIL_' + provider.toUpperCase();
    process.env[prefix + '_CLIENT_ID'] = clientId;
    process.env[prefix + '_CLIENT_SECRET'] = 'in-process-only';
    process.env[prefix + '_REDIRECT_URI'] = origin + '/api/mail/' + provider + '/callback';
    const options = { provider, body, email, transport: live ? transport : fixture.transport };
    const within = install(options);
    const config = require('../src/services/mail/providers').mailConfig(provider);
    if (!config) throw new Error('Invalid mail configuration');
    config.secret = secret;
    const sessions = new Map();
    const codes = users.map(user => {
      const code = nonce();
      sessions.set(digest(code), user);
      return code;
    });
    ready = handler(db, files, options, sessions, config, within);
    if (Object.keys(require.cache).some(path =>
      /\/src\/(queues\/|index\.ts$|services\/(posthogService|.*Scheduler)\.ts$)/.test(path))) {
      throw new Error('Unexpected server bootstrap');
    }
    console.log('Jarvi OAuth ' + origin + '/apps');
    users.forEach((user, i) => console.log(user.name + ' ' + codes[i]));
    // No long-running local bearer or grant after the test window.
    const timer = setTimeout(() => void stop(), 60 * 60 * 1000);
    timer.unref();
    process.once('SIGTERM', () => void stop());
    process.once('SIGINT', () => void stop());
  } catch (error) {
    await stop();
    throw error;
  }
}

module.exports = { launch };
