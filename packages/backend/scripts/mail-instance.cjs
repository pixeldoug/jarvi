// Standalone local Jarvi entry point. Never mount these routes in src/index.ts.
// Launch via scripts/mail-instance.sh. No dotenv, JWT, external OAuth or worker bootstrap.
'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { Socket } = require('node:net');
const { dirname, resolve } = require('node:path');

// macOS adds its locale variable even under env -i.
const allowed = new Set(['PATH', 'NODE_ENV', 'DATABASE_URL', '__CF_USER_TEXT_ENCODING']);
if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL !== 'sqlite::memory:' ||
    Object.keys(process.env).some(key => !allowed.has(key))) {
  throw new Error('Use the dedicated launcher with an empty environment');
}

const host = '127.0.0.1';
const users = [
  { id: 'mail-a', name: 'Ana', email: 'ana@example.test' },
  { id: 'mail-b', name: 'Bruno', email: 'bruno@example.test' },
];

const web = resolve(__dirname, '../../web');
const servers = [];
let db;
let simulate;
let stopping = false;

async function assets() {
  // Build a separate page entirely in memory. The normal dev server has
  // proxies and loads environment files. Do not load its config or main.tsx.
  const { build } = await import('vite');
  const result = await build({
    root: web, configFile: false, envFile: false, publicDir: false, logLevel: 'error',
    plugins: [{
      name: 'in-memory-locale',
      enforce: 'pre',
      resolveId(source, importer) {
        if (importer && source.startsWith('.') &&
            resolve(dirname(importer), source) === resolve(web, 'src/i18n/instance')) {
          return resolve(web, 'scripts/mail-instance/locale.ts');
        }
      },
    }],
    resolve: { dedupe: ['react', 'react-dom'], alias: {
      '@jarvi/shared': resolve(web, '../shared/dist/esm/index.js'),
      'posthog-js': resolve(web, 'scripts/mail-instance/analytics-off.ts'),
    } },
    build: {
      target: 'es2020', write: false, cssCodeSplit: false, modulePreload: false,
      rollupOptions: {
        input: resolve(web, 'scripts/mail-instance/main.tsx'),
        output: { inlineDynamicImports: true, entryFileNames: 'app.js' },
      },
    },
  });
  const js = result.output.find(item => item.type === 'chunk' && item.isEntry);
  const css = result.output.find(item => item.fileName.endsWith('.css'));
  assert.ok(js && css);
  assert.ok(Object.hasOwn(js.modules, resolve(web, 'scripts/mail-instance/locale.ts')));
  for (const id of Object.keys(js.modules)) {
    if (/node_modules\/posthog|\/(openaiPixel|metaPixel|src\/main|src\/i18n\/instance)\.tsx?$/.test(id)) {
      throw new Error('Unexpected application bootstrap or analytics module');
    }
  }
  const html = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<link rel="icon" href="/symbol.svg"><link rel="stylesheet" href="/app.css"></head>' +
    '<body><div id="root"></div><script type="module" src="/app.js"></script></body></html>';
  const svg = file => ['image/svg+xml', readFileSync(resolve(web, file))];
  return new Map([
    ['/', ['text/html; charset=utf-8', html]], ['/apps', ['text/html; charset=utf-8', html]],
    ['/app.js', ['text/javascript; charset=utf-8', js.code]], ['/app.css', ['text/css', css.source]],
    ['/symbol.svg', svg('src/assets/logo/symbol.svg')],
    ['/gmail.svg', svg('public/icons/apps/gmail.svg')],
    ['/outlook.svg', svg('public/icons/apps/outlook.svg')],
  ]);
}

const readTasks = id => db.all('SELECT id, title, source, due_date FROM tasks WHERE user_id = ? ORDER BY rowid DESC', [id]);

async function prepareDatabase() {
  const { getDatabase, initializeDatabase, isPostgreSQL } = require('../src/database');
  await initializeDatabase();
  db = getDatabase();
  assert.equal(isPostgreSQL(), false);
  assert.ok((await db.all('PRAGMA database_list')).every(row => row.file === ''));
  await db.exec('PRAGMA temp_store = MEMORY');
  for (const user of users) {
    // The schema requires a non-null password field. No password or login is issued.
    await db.run("INSERT INTO users (id,name,email,password,has_password,auth_provider,timezone,locale) " +
      "VALUES (?,?,?,'',0,'local','America/Sao_Paulo','pt-BR')", [user.id, user.name, user.email]);
  }
  assert.equal((await db.get('SELECT count(*) AS n FROM users')).n, 2);
  // Check both sides of the user filter, then discard both markers before listening.
  await db.exec('SAVEPOINT isolation_check');
  try {
    for (const user of users) {
      await db.run("INSERT INTO tasks (id,user_id,title) VALUES (?,?,'fixture')", [user.id, user.id]);
    }
    for (const user of users) {
      assert.deepEqual((await readTasks(user.id)).map(task => task.id), [user.id]);
    }
  } finally {
    await db.exec('ROLLBACK TO isolation_check; RELEASE isolation_check');
  }
  assert.equal((await db.get('PRAGMA query_only')).query_only, 0);
  assert.equal((await db.get('SELECT count(*) AS n FROM tasks')).n, 0);
}

const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; " +
    "img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'; object-src 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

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
      res.writeHead(code, { ...headers, 'Content-Type': type });
      res.end(value);
    };
    const json = value => reply(200, 'application/json', JSON.stringify(value));
    try {
      const origin = req.headers.origin;
      const site = req.headers['sec-fetch-site'];
      const landing = (req.url === '/' || req.url === '/apps') && req.headers['sec-fetch-mode'] === 'navigate';
      if (req.headers.host !== authority || (origin && origin !== 'http://' + authority) ||
          (site && site !== 'same-origin' && site !== 'none' && !landing)) {
        return reply(403);
      }
      if (req.headers.authorization || req.url.includes('?')) return reply(400);
      if (req.method === 'POST' && (req.url.startsWith('/api/mail/') || req.url === '/api/instance/reset')) {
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
        const locale = req.headers['x-jarvi-locale'] === 'en-US' ? 'en-US' : 'pt-BR';
        const { code, data } = await simulate(user, req.url, input, locale);
        return reply(code, 'application/json', JSON.stringify(data));
      }
      if (req.method !== 'GET') return reply(405);
      const file = files.get(req.url);
      if (file) return reply(200, ...file);
      if (req.url === '/api/auth/profile') {
        return json(await db.get('SELECT id,name,email FROM users WHERE id = ?', [user.id]));
      }
      if (req.url === '/api/tasks') return json(await readTasks(user.id));
      if (req.url === '/api/instance') {
        const { query_only } = await db.get('PRAGMA query_only');
        const { count } = await db.get('SELECT COUNT(*) AS count FROM users WHERE has_password = 0');
        return json({ storage: 'memory', simulated: true, readOnly: Boolean(query_only), users: count,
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
  const files = await assets();
  require('ts-node/register/transpile-only');
  await prepareDatabase();
  simulate = require('./mail-simulation.cjs')(db);
  const ephemeral = process.argv[2] === '--ephemeral';
  const urls = [];
  for (const [index, user] of users.entries()) {
    urls.push(await serve(user, files, ephemeral ? 0 : 43170 + index));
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
