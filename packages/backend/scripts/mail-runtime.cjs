// Shared assets and temporary schema. Does not load settings or start listeners.
'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const web = resolve(__dirname, '../../web');

async function assets(full, oauth = false, automatic = false) {
  assert.ok(!automatic || (full && !oauth));
  // Build a separate page entirely in memory. The normal dev server has
  // proxies and loads environment files. Do not load its config or main.tsx.
  const { build } = await import('vite');
  const options = full?.buildOptions(web, oauth, automatic);
  const result = await build({
    define: options?.define,
    root: web, configFile: false, envFile: false, publicDir: false, logLevel: 'error',
    plugins: [{
      name: 'offline-jarvi',
      enforce: 'pre',
      resolveId(source, importer) {
        if (importer && source.startsWith('.') &&
            resolve(dirname(importer), source) === resolve(web, 'src/i18n/instance')) {
          return resolve(web, 'scripts/mail-instance/locale.ts');
        }
        return options?.resolveId(source, importer);
      },
    }],
    resolve: { dedupe: ['react', 'react-dom'], alias: {
      ...options?.alias,
      '@jarvi/shared': resolve(web, '../shared/dist/esm/index.js'),
      'posthog-js': resolve(web, 'scripts/mail-instance/analytics-off.ts'),
    } },
    build: {
      target: 'es2020', write: false, cssCodeSplit: false, modulePreload: false,
      rollupOptions: {
        onwarn(warning, warn) {
          if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning);
        },
        input: options?.entry ?? resolve(web, 'scripts/mail-instance/main.tsx'),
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
  if (full) {
    assert.ok(Object.hasOwn(js.modules, resolve(web, 'src/App.tsx')));
    assert.ok(Object.hasOwn(js.modules, resolve(web, 'scripts/mail-instance', oauth ? 'oauth' : 'full', 'mailApi.ts')));
    assert.ok(!Object.keys(js.modules).some(id =>
      /node_modules\/(socket.io-client|engine.io-client)|src\/components\/features\/apps\/mailApi\.ts$/.test(id)));
  }
  const files = new Map([
    ['/', ['text/html; charset=utf-8', html]], ['/apps', ['text/html; charset=utf-8', html]],
    ['/app.js', ['text/javascript; charset=utf-8', js.code]], ['/app.css', ['text/css', css.source]],
    ['/symbol.svg', svg('src/assets/logo/symbol.svg')],
    ['/gmail.svg', svg('public/icons/apps/gmail.svg')],
    ['/outlook.svg', svg('public/icons/apps/outlook.svg')],
  ]);
  full?.addAssets(files, web, result);
  return files;
}

const readTasks = (db, id) => db.all('SELECT id, title, source, due_date FROM tasks WHERE user_id = ? ORDER BY rowid DESC', [id]);

async function prepareDatabase(users) {
  const { getDatabase, initializeDatabase, isPostgreSQL } = require('../src/database');
  await initializeDatabase();
  const db = getDatabase();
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
      assert.deepEqual((await readTasks(db, user.id)).map(task => task.id), [user.id]);
    }
  } finally {
    await db.exec('ROLLBACK TO isolation_check; RELEASE isolation_check');
  }
  assert.equal((await db.get('PRAGMA query_only')).query_only, 0);
  assert.equal((await db.get('SELECT count(*) AS n FROM tasks')).n, 0);
  return db;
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

module.exports = { assets, prepareDatabase, readTasks, headers };
