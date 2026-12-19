// Integration check for the credential-free instance itself. No live providers.
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { test } = require('node:test');
const { chromium } = require('playwright');

async function start(t) {
  const child = spawn('/bin/sh', [join(__dirname, 'mail-instance.sh'), '--ephemeral'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    // These harmless settings must not cross the launcher's environment boundary.
    env: { PATH: process.env.PATH, NODE_ENV: 'development', VITE_PUBLIC_TEST: 'not-inherited' },
  });
  const finished = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
    const [code] = await finished;
    assert.equal(code, 0);
  };
  t.after(stop);
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (!line.startsWith('Jarvi local ')) continue;
    const addresses = JSON.parse(line.slice('Jarvi local '.length));
    assert.equal(new Set(addresses).size, 2);
    for (const address of addresses) assert.match(address, /^http:\/\/127\.0\.0\.1:\d+$/);
    return { addresses, stop };
  }
  throw new Error('No loopback listeners');
}

async function read(origin, path, expected = 200, options = {}) {
  const response = await fetch(origin + path, { ...options, redirect: 'error' });
  assert.equal(response.status, expected, path);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
  if (expected === 200) return response.json();
}

test('disposable mail instance serves two fixed profiles without outbound traffic', { timeout: 45000 }, async t => {
  const { addresses, stop } = await start(t);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => browser.close());
  for (const [index, origin] of addresses.entries()) {
    const primary = index === 0;
    const identity = primary ? { id: 'mail-a', name: 'Ana', email: 'ana@example.test' }
      : { id: 'mail-b', name: 'Bruno', email: 'bruno@example.test' };
    assert.deepEqual(await read(origin, '/api/auth/profile'), identity);
    assert.deepEqual(await read(origin, '/api/tasks'), []);
    assert.deepEqual(await read(origin, '/api/instance'), {
      users: 2, storage: 'memory', readOnly: true, telemetry: false, workers: false, external: false,
    });
    await read(origin, '/api/auth/profile?user=other', 400);
    await read(origin, '/api/auth/profile', 403, { headers: { Origin: addresses[1 - index] } });
    await read(origin, '/api/tasks', 405, { method: 'POST' });
    await read(origin, '/api/auth/profile', 403, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    await read(origin, '/ingest', 404);
    await read(origin, '/api/gmail/status', 404);
    for (const provider of ['gmail', 'outlook']) {
      const base = '/api/mail/' + provider;
      assert.deepEqual(await read(origin, base + '/status'), {
        legacy: false, configured: false, aiConfigured: false, accounts: [],
      });
      await read(origin, base + '/connect', 405, { method: 'POST' });
      await read(origin, base + '/callback', 404);
      await read(origin, base + '/accounts/1/analyze', 405, { method: 'POST' });
    }

    const page = await browser.newPage({
      locale: primary ? 'pt-BR' : 'en-US', serviceWorkers: 'block', reducedMotion: 'reduce',
      viewport: { width: primary ? 1100 : 370, height: 860 },
    });
    const errors = [];
    const api = [];
    page.on('pageerror', () => errors.push('page error'));
    page.on('console', msg => { if (msg.type() === 'error') errors.push('console error'); });
    await page.routeWebSocket('**/*', socket => { errors.push('socket'); socket.close(); });
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin || req.method() !== 'GET' || req.headers().authorization) {
        errors.push('unexpected request');
        return route.abort();
      }
      if (url.pathname.startsWith('/api/')) api.push(url.pathname);
      return route.continue();
    });
    page.setDefaultTimeout(5000);
    await page.goto(origin);
    await page.getByText(identity.email, { exact: true }).waitFor();
    assert.ok(!(await page.locator('main').innerText()).includes(primary ? 'bruno@' : 'ana@'));
    assert.equal(await page.getByText(primary ? 'Sem conexão' : 'Disconnected', { exact: true }).count(), 2);
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    const refreshed = page.waitForResponse(origin + '/api/mail/outlook/status');
    await page.getByRole('button', { name: primary ? 'Verificar novamente' : 'Check again' }).press('Enter');
    await refreshed;
    await page.getByText(primary ? 'Isolamento verificado' : 'Isolation verified').waitFor();
    const expected = ['/api/auth/profile', '/api/instance', '/api/tasks', '/api/mail/gmail/status', '/api/mail/outlook/status'];
    assert.deepEqual(api.sort(), [...expected, ...expected].sort());
    assert.deepEqual(errors, []);
    await page.close();
  }
  await stop();
  for (const origin of addresses) await assert.rejects(fetch(origin + '/api/instance'));

  // A second launch has a new database and repeats both user inserts and the
  // rollback checks. Existing rows would cause the unique constraints to fail.
  const fresh = await start(t);
  for (const address of fresh.addresses) assert.deepEqual(await read(address, '/api/tasks'), []);
});
