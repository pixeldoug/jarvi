// Standalone local Jarvi entry point. Never mount these routes in src/index.ts.
// Launch via scripts/mail-instance.sh. No dotenv, JWT, external OAuth or worker bootstrap.
'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { Socket } = require('node:net');
const { assets, prepareDatabase, readTasks, headers } = require('./mail-runtime.cjs');

// macOS adds its locale variable even under env -i.
const allowed = new Set(['PATH', 'NODE_ENV', 'DATABASE_URL', '__CF_USER_TEXT_ENCODING']);
if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL !== 'sqlite::memory:' ||
    Object.keys(process.env).some(key => !allowed.has(key))) {
  throw new Error('Use the dedicated launcher with an empty environment');
}

if (process.argv.slice(2).some(arg => !['--full', '--ephemeral', '--arrivals'].includes(arg))) {
  throw new Error('Offline preview only. No OAuth settings accepted.');
}
const host = '127.0.0.1';
const automatic = process.argv.slice(2).includes('--arrivals');
const full = automatic || process.argv.slice(2).includes('--full') ? require('./mail-full.cjs') : null;
const users = [
  { id: 'mail-a', name: 'Ana', email: 'ana@example.test' },
  { id: 'mail-b', name: 'Bruno', email: 'bruno@example.test' },
];

const servers = [];
let db;
let simulate;
let stopping = false;

async function serve(user, files, port) {
  const { status } = require('../src/services/mail/connections');
  assert.ok(!Object.keys(require.cache).some(path =>
    /\/src\/(queues\/|index\.ts$|services\/(posthogService|.*Scheduler)\.ts$)/.test(path)));
  for (const provider of ['gmail', 'outlook']) {
    const current = await status(user.id, provider);
    assert.ok(current.configured && current.aiConfigured && !current.legacy && !current.accounts.length);
  }
  const server = createServer(async (req, res) => {
    const authority = host + ':' + server.address().port;
    const reply = (code, type = 'text/plain', value = '') => {
      const policy = headers['Content-Security-Policy'];
      const csp = !full ? policy : policy
        .replace("frame-ancestors 'none'", "frame-ancestors 'self'")
        .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        .replace("img-src 'self'", "img-src 'self' data: blob:; font-src 'self' data:") +
        "; frame-src 'self'; media-src 'self'";
      res.writeHead(code, { ...headers, 'Content-Security-Policy': csp, 'Content-Type': type });
      res.end(value);
    };
    const json = value => reply(200, 'application/json', JSON.stringify(value));
    try {
      const origin = req.headers.origin;
      const site = req.headers['sec-fetch-site'];
      const landing = (req.url === '/' || req.url === '/apps' || (full && req.url === '/tasks')) && req.headers['sec-fetch-mode'] === 'navigate';
      if (req.headers.host !== authority || (origin && origin !== 'http://' + authority) ||
          (site && site !== 'same-origin' && site !== 'none' && !landing)) {
        return reply(403);
      }
      const appQuery = full && full.appQuery.test(req.url);
      if (req.headers.authorization || (req.url.includes('?') && !appQuery)) return reply(400);
      const locale = req.headers['x-jarvi-locale'] === 'en-US' ? 'en-US' : 'pt-BR';
      const taskWrite = full && req.method === 'PATCH' && req.url.startsWith('/api/tasks/');
      const reviewWrite = automatic && /^\/api\/pending-tasks\/[a-f0-9-]{36}\/(confirm|reject|analyze)$/.test(req.url);
      if (taskWrite || (req.method === 'POST' && (reviewWrite || req.url.startsWith('/api/mail/') || req.url === '/api/instance/reset'))) {
        if (origin !== 'http://' + authority || req.headers['x-jarvi-simulation'] !== '1') return reply(403);
        if (req.headers['content-type'] !== 'application/json') return reply(415);
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 8192) return reply(413);
          chunks.push(chunk);
        }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString()); }
        catch { return reply(400); }
        const { code, data } = await simulate(user, req.url, input, locale);
        return reply(code, 'application/json', JSON.stringify(data));
      }
      if (req.method !== 'GET') return reply(405);
      if (automatic && req.url === '/api/pending-tasks/events') {
        simulate.arrivals.listenPending(user.id, res, headers);
        return;
      }
      if (automatic && req.url === '/api/pending-tasks') return json(await simulate.pending(user));
      const stream = /^\/api\/mail\/(gmail|outlook)\/accounts\/([a-f0-9-]{36})\/arrivals$/.exec(req.url);
      if (automatic && stream) {
        if (await simulate.arrivals.listen(user.id, stream[1], stream[2], res, headers)) return;
        return reply(404);
      }
      const file = files.get(appQuery ? '/apps' : req.url);
      if (file) return reply(200, ...file);
      if (full && req.url.startsWith('/api/')) {
        const value = await full.read(db, user, req.url, locale);
        if (value !== undefined) return json(value);
      }
      if (req.url === '/api/auth/profile') {
        return json(await db.get('SELECT id,name,email FROM users WHERE id = ?', [user.id]));
      }
      if (req.url === '/api/tasks') return json(await readTasks(db, user.id));
      if (req.url === '/api/instance') {
        const { query_only } = await db.get('PRAGMA query_only');
        const { count } = await db.get('SELECT COUNT(*) AS count FROM users WHERE has_password = 0');
        return json({ ...(full && { fullUI: true }), ...(automatic && { arrivals: true }), storage: 'memory', simulated: true, readOnly: Boolean(query_only), users: count,
          workers: false, telemetry: false, external: false });
      }
      const match = /^\/api\/mail\/(gmail|outlook)\/status$/.exec(req.url);
      if (!match) return reply(404);
      const state = await status(user.id, match[1]);
      assert.ok(state.configured && state.aiConfigured && !state.legacy);
      return json(state);
    } catch {
      reply(500);
    }
  });
  servers.push(server);
  server.listen(port, host);
  await once(server, 'listening');
  return 'http://' + host + ':' + server.address().port;
}

async function stop() {
  if (stopping) return;
  stopping = true;
  for (const user of users) simulate?.arrivals?.invalidate(user.id);
  await Promise.all(servers.filter(server => server.listening).map(server => new Promise(done => {
    server.close(done);
    server.closeAllConnections();
  })));
  if (db) await db.close();
}

async function main() {
  // Process-local defenses. The server accepts loopback requests but has no
  // reason to create client sockets, even to a local Redis or proxy.
  Socket.prototype.connect = () => { throw new Error('Outbound sockets disabled'); };
  global.fetch = async () => { throw new Error('External requests disabled'); };
  const files = await assets(full, false, automatic);
  require('ts-node/register/transpile-only');
  db = await prepareDatabase(users);
  simulate = require('./mail-simulation.cjs')(db, full?.write, automatic);
  const ephemeral = process.argv.slice(2).includes('--ephemeral');
  const urls = [];
  for (const [index, user] of users.entries()) {
    urls.push(await serve(user, files, ephemeral ? 0 : (automatic ? 43174 : full ? 43172 : 43170) + index));
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void stop());
  console.log('PID ' + process.pid);
  console.log('Jarvi local ' + JSON.stringify(urls));
}

main().catch(async error => {
  console.error('Mail instance failed:', error.code || error.message);
  process.exitCode = 1;
  await stop();
});
