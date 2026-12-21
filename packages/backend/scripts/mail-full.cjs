// Additional fixtures only for the full UI of the standalone offline server.
'use strict';
const { readFileSync } = require('node:fs');
const { resolve, extname, dirname } = require('node:path');
const { z } = require('zod');

const paths = new Set(['/', '/apps', '/tasks', '/categories', '/settings', '/notes', '/chats']);
const appQuery = /^\/apps\?app=(gmail|outlook-mail)$/;

function buildOptions(web, oauth = false, automatic = false) {
  const local = name => resolve(web, 'scripts/mail-instance/full', name);
  const entry = name => oauth ? resolve(web, 'scripts/mail-instance/oauth', name) : local(name);
  const disabled = local('disabled.ts');
  return {
    entry: entry('main.tsx'),
    define: {
      'import.meta.env.VITE_API_URL': "''",
      'import.meta.env.VITE_EMIT_PRODUCT_ANALYTICS': "'false'",
    },
    alias: { 'posthog-js/react': disabled, 'socket.io-client': disabled, '@': resolve(web, 'src') },
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return;
      const id = resolve(dirname(importer), source);
      if (automatic && id === resolve(web, 'src/components/features/apps/MailConnectPage') &&
          importer !== local('Arrivals.tsx')) return local('Arrivals.tsx');
      if (automatic && id === resolve(web, 'src/hooks/usePendingTasks')) return local('pendingTasks.ts');
      if (id === resolve(web, 'src/components/features/apps/mailApi')) return entry('mailApi.ts');
      if (['metaPixel', 'openaiPixel'].some(name => id === resolve(web, 'src/lib', name))) return disabled;
    },
  };
}

function addAssets(files, web, result) {
  const formats = {
    '.svg': 'image/svg+xml', '.webp': 'image/webp', '.avif': 'image/avif', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.woff2': 'font/woff2', '.gif': 'image/gif', '.mp3': 'audio/mpeg',
  };
  for (const item of result.output) {
    if (item.type !== 'asset') continue;
    const mime = formats[extname(item.fileName)];
    if (mime) files.set('/' + item.fileName, [mime, item.source]);
  }
  // Serve explicit app assets only, never an arbitrary filesystem path.
  for (const file of ['icons/apps/gmail.svg', 'icons/apps/outlook.svg', 'icons/apps/siri.png',
    'icons/apps/whatsapp.svg', 'icons/apps/alexa.svg', 'assets/logo/symbol.svg',
    'assets/logo/favicon.svg', 'assets/whatsapp-welcome.avif', 'assets/whatsapp-welcome.webp']) {
    files.set('/' + file, [formats[extname(file)], readFileSync(resolve(web, 'public', file))]);
  }
  for (const path of paths) files.set(path, files.get('/'));
}

const stubs = new Map([
  ['/api/subscriptions/status', { status: 'active', isActive: true, plan: 'pro' }],
  ['/api/google-calendar/status', { configured: false, connected: false }],
  ['/api/users/whatsapp-link', { linked: false }],
  ['/api/mcp/status', { tokens: [], clients: [] }],
  ['/api/categories', []], ['/api/pending-tasks', []], ['/api/notes', []], ['/api/chats', []],
]);

const columns = 'id,user_id,title,description,source,due_date,completed,important,priority,category,' +
  'time,recurrence_type,created_at,updated_at';
function task(row) {
  return { ...row, completed: Boolean(row.completed), important: Boolean(row.important) };
}

async function read(db, user, path, locale) {
  if (path === '/api/instance/profile') return { name: user.name };
  if (path === '/api/auth/profile') {
    return { ...user, locale, timezone: 'America/Sao_Paulo', onboardingCompletedAt: '2026-01-01T00:00:00Z' };
  }
  if (path === '/api/tasks') {
    return (await db.all('SELECT ' + columns + ' FROM tasks WHERE user_id = ? ORDER BY rowid DESC', [user.id])).map(task);
  }
  const detail = /^\/api\/tasks\/([a-f0-9-]{36})(\/(?:reminders|subtasks))?$/.exec(path);
  if (detail) {
    const row = await db.get('SELECT ' + columns + ' FROM tasks WHERE user_id = ? AND id = ?', [user.id, detail[1]]);
    if (row) return detail[2] ? [] : task(row);
  }
  return stubs.get(path);
}

const empty = z.strictObject({});
async function write(db, user, path, input) {
  const toggle = /^\/api\/tasks\/([a-f0-9-]{36})\/toggle$/.exec(path);
  if (toggle && empty.safeParse(input).success) {
    const saved = await db.get('UPDATE tasks SET completed = NOT completed, updated_at = CURRENT_TIMESTAMP ' +
      'WHERE user_id = ? AND id = ? RETURNING ' + columns, [user.id, toggle[1]]);
    if (saved) return { code: 200, data: task(saved) };
  }
  return { code: 404, data: { error: 'offline' } };
}

module.exports = { appQuery, buildOptions, addAssets, read, write };
