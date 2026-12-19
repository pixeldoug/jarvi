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

const post = (origin, path, data, expected = 200, headers = {}) =>
  read(origin, path, expected, {
    method: 'POST', body: JSON.stringify(data),
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Jarvi-Simulation': '1', ...headers },
  });

test('offline mail flows with two isolated, disposable profiles', { timeout: 60000 }, async t => {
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
      users: 2, storage: 'memory', readOnly: false, simulated: true, telemetry: false, workers: false, external: false,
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
        legacy: false, configured: true, aiConfigured: true, accounts: [],
      });
      await read(origin, base + '/connect', 403, { method: 'POST' });
      await read(origin, base + '/callback', 404);
      await read(origin, base + '/status', 400, { headers: { Authorization: 'fixture' } });
      await post(origin, base + '/connect', {}, 400);
      await post(origin, base + '/connect', { consent: true, bodyAccess: true }, 400);
      await post(origin, base + '/connect', { consent: true }, 403, { Origin: addresses[1 - index] });
      await post(origin, base + '/connect', { consent: true }, 403, { 'X-Jarvi-Simulation': '0' });
      await post(origin, base + '/connect', { consent: true }, 415, { 'Content-Type': 'text/plain' });
      await post(origin, base + '/callback', {}, 404);
      await post(origin, '/api/instance/reset', {}, 400);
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
      const localWrite = req.method() === 'POST' && req.headers()['x-jarvi-simulation'] === '1' &&
        (url.pathname.startsWith('/api/mail/') || url.pathname === '/api/instance/reset');
      if (url.origin !== origin || (req.method() !== 'GET' && !localWrite) ||
          req.headers().authorization || req.headers().cookie || url.search) {
        errors.push('unexpected request');
        return route.abort();
      }
      if (url.pathname.startsWith('/api/')) api.push(url.pathname);
      return route.continue();
    });
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/apps');
    await page.getByText(identity.email, { exact: true }).waitFor();
    assert.ok(!(await page.locator('main').innerText()).includes(primary ? 'bruno@' : 'ana@'));
    const provider = primary ? 'gmail' : 'outlook';
    const base = '/api/mail/' + provider;
    const other = addresses[1 - index];
    const accounts = async () => (await read(origin, base + '/status')).accounts;
    const tasks = () => read(origin, '/api/tasks');
    const fit = async () => assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    const button = (pt, en) => page.getByRole('button', { name: primary ? pt : en, exact: true });
    const connect = () => button('Conectar', 'Connect').nth(index).press('Enter');
    const allow = () => button('Permitir', 'Allow').click();
    const deny = () => button('Recusar', 'Deny').click();
    const cancel = () => button('Cancelar', 'Cancel').click();
    const preview = () => button('Consultar assuntos', 'Check subjects').click();
    const upgrade = () => button('Autorizar leitura do corpo', 'Allow message body access').click();
    const analyze = button('Analisar com IA', 'Analyze with AI');
    const simulate = () => button('Simular análise', 'Simulate analysis').click();
    const create = button('Criar tarefa', 'Create task');
    const disconnect = () => button('Desconectar', 'Disconnect').click();
    const inbox = page.locator('.message');
    const due = page.locator('input[type=date]');
    const list = page.locator('.tasks li');
    const title = primary ? 'Contrato do projeto Lótus' : 'Orçamento da feira';

    assert.equal(await button('Conectar', 'Connect').count(), 2);
    await fit();
    await connect();
    await page.locator('.scope').waitFor();
    assert.match(await page.locator('.scope').innerText(), primary ? /gmail\.metadata/ : /Mail\.ReadBasic/);
    await page.locator('h2:focus').waitFor();
    await fit();
    await deny();
    await button('Conectar', 'Connect').first().waitFor();
    assert.deepEqual(await accounts(), []);

    await connect();
    await allow();
    await preview();
    await inbox.nth(2).waitFor();
    assert.equal(await page.locator('textarea').first().inputValue(), title);
    assert.equal(await analyze.count(), 0);
    const [basic] = await accounts();
    assert.equal(basic.bodyAccess, false);
    const basicPath = base + '/accounts/' + basic.id;
    const before = await post(origin, basicPath + '/preview', {});
    assert.ok(before.suggestions.every(row => !row.analysisTicket && !row.excerpt));
    await post(origin, basicPath + '/analyze', { ticket: before.suggestions[0].ticket, simulateAI: true }, 409);
    await post(other, basicPath + '/preview', {}, 404);
    await post(other, base + '/connect', { consent: true, bodyAccess: true, accountId: basic.id }, 409);

    await upgrade();
    await page.locator('.scope').waitFor();
    assert.match(await page.locator('.scope').innerText(), primary ? /gmail\.readonly/ : /Mail\.Read\b/);
    await deny();
    await button('Consultar assuntos', 'Check subjects').waitFor();
    assert.deepEqual(await accounts(), [basic]);
    await upgrade();
    await allow();
    await preview();
    await analyze.nth(2).waitFor();
    const [full] = await accounts();
    assert.equal(full.bodyAccess, true);
    assert.equal(full.email, basic.email);
    assert.notEqual(full.id, basic.id);
    const path = base + '/accounts/' + full.id;
    await post(origin, basicPath + '/preview', {}, 404);
    const { suggestions } = await post(origin, path + '/preview', {});
    assert.equal(suggestions.length, 3);
    const ticket = suggestions[0].analysisTicket;
    assert.ok(ticket);
    await post(origin, path + '/analyze', { ticket }, 400);
    await post(origin, path + '/analyze', { ticket, simulateAI: true, prompt: 'invalid' }, 400);
    await post(other, path + '/analyze', { ticket, simulateAI: true }, 409);
    await post(origin, path + '/disconnect', {}, 400);
    await post(origin, path + '/tasks', { ticket: suggestions[0].ticket, title }, 400);
    await post(origin, path + '/tasks', { ticket: suggestions[0].ticket, title, confirmed: true, dueDate: '2032-03-18' }, 409);

    await analyze.first().click();
    await cancel();
    assert.equal(api.filter(url => url.endsWith('/analyze')).length, 0);
    assert.equal(await page.locator('blockquote').count(), 0);
    await analyze.first().click();
    await simulate();
    await due.nth(1).waitFor();
    assert.equal(await due.first().inputValue(), '2032-03-18');
    assert.equal(await due.nth(1).inputValue(), '');
    assert.match(await page.locator('blockquote').innerText(), /amanhã/);
    assert.equal(await page.locator('textarea').first().inputValue(),
      primary ? 'Revisar o contrato do projeto Lótus' : 'Confirm the fair budget');
    await fit();
    await button('Descartar', 'Discard').nth(1).click();
    const edited = primary ? 'Revisão local' : 'Local budget';
    await page.locator('textarea').first().fill(edited);
    await due.fill(primary ? '2032-03-21' : '');
    assert.deepEqual(await tasks(), []);
    await create.first().click();
    await page.getByText(edited, { exact: true }).waitFor();
    const [saved] = await tasks();
    assert.deepEqual(saved, { id: saved.id, source: provider, title: edited, due_date: primary ? '2032-03-21' : null });
    await post(origin, path + '/tasks', { ticket: suggestions[0].ticket, title, confirmed: true }, 409);

    await analyze.last().click();
    await simulate();
    await page.getByText(primary ? /Não encontramos uma ação/ : /No clear action/).waitFor();
    assert.deepEqual(await tasks(), [saved]);
    await analyze.first().click();
    await simulate();
    await due.waitFor();
    assert.equal(await due.inputValue(), primary ? '2032-03-22' : '2032-03-24');
    await button('Descartar', 'Discard').click();
    await page.locator('textarea').fill(title);
    await create.click();
    await list.nth(1).waitFor();
    assert.equal((await tasks()).length, 2);
    assert.equal((await tasks())[0].due_date, null);
    await page.reload();
    await list.nth(1).waitFor();
    await button('Gerenciar', 'Manage').click();
    await preview();
    await page.locator('textarea').first().waitFor();
    assert.equal(await inbox.count(), 1);
    await disconnect();
    await cancel();
    assert.deepEqual(await accounts(), [full]);
    await disconnect();
    await page.getByText(primary ? /Desconectar esta caixa/ : /Disconnect this mailbox/).waitFor();
    await disconnect();
    await button('Conectar', 'Connect').nth(1).waitFor();
    assert.deepEqual(await accounts(), []);
    assert.equal((await tasks()).length, 2);
    await post(origin, path + '/tasks', { ticket: suggestions[1].ticket, title, confirmed: true }, 409);
    await connect();
    await allow();
    await preview();
    await inbox.first().waitFor();
    assert.equal(await inbox.count(), 1);
    assert.equal(await analyze.count(), 0);
    await button('Voltar', 'Back').click();
    await fit();

    if (!primary) {
      const firstTasks = await read(other, '/api/tasks');
      assert.equal(firstTasks.length, 2);
      assert.ok(firstTasks.every(task => task.source === 'gmail'));
      await button('Reiniciar perfil', 'Reset profile').click();
      await cancel();
      assert.equal((await tasks()).length, 2);
      await button('Reiniciar perfil', 'Reset profile').click();
      await button('Apagar dados do perfil', 'Clear profile data').click();
      await button('Conectar', 'Connect').nth(1).waitFor();
      assert.deepEqual(await tasks(), []);
      assert.deepEqual(await accounts(), []);
      assert.deepEqual(await read(other, '/api/tasks'), firstTasks);
      assert.equal((await read(other, '/api/mail/gmail/status')).accounts.length, 1);
    }
    assert.equal(api.filter(url => url.endsWith('/analyze')).length, 3);
    assert.equal(api.filter(url => url.endsWith('/tasks') && url.startsWith(base)).length, 2);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.cookie === '' && !localStorage.length && !sessionStorage.length), true);
    await page.close();
  }

  // Both providers can coexist on one profile. A decision can't be moved
  // between ports, replayed, or applied after the profile has been reset.
  const [a, b] = addresses;
  const gmail = '/api/mail/gmail';
  const outlook = '/api/mail/outlook';
  const tasksA = await read(a, '/api/tasks');
  const gmailA = await read(a, gmail + '/status');
  const pending = await post(a, outlook + '/connect', { consent: true });
  const approve = { approved: true, state: pending.state, verifier: pending.verifier };
  assert.equal(pending.email, 'ana@outlook.example.test');
  assert.equal(pending.url, undefined);
  await post(b, outlook + '/decision', approve, 409);
  await post(a, gmail + '/decision', approve, 409);
  await post(a, outlook + '/decision', approve);
  await post(a, outlook + '/decision', approve, 409);
  const account = (await read(a, outlook + '/status')).accounts[0];
  const path = outlook + '/accounts/' + account.id;
  const { suggestions } = await post(a, path + '/preview', {});
  assert.equal(suggestions.length, 3);
  const { title, ticket } = suggestions[0];
  await post(a, path + '/tasks', { title, ticket, confirmed: true });
  await post(a, path + '/disconnect', { confirmed: true });
  assert.deepEqual(await read(a, gmail + '/status'), gmailA);
  assert.deepEqual((await read(a, '/api/tasks')).slice(1), tasksA);
  assert.equal((await read(a, '/api/tasks'))[0].source, 'outlook');
  const abandoned = await post(b, gmail + '/connect', { consent: true });
  await post(b, '/api/instance/reset', { confirmed: true });
  await post(b, gmail + '/decision', { state: abandoned.state, verifier: abandoned.verifier, approved: true }, 409);
  assert.deepEqual((await read(b, gmail + '/status')).accounts, []);
  await stop();
  for (const origin of addresses) await assert.rejects(fetch(origin + '/api/instance'));

  // A second launch has a new database and repeats both user inserts and the
  // rollback checks. Existing rows would cause the unique constraints to fail.
  const fresh = await start(t);
  for (const address of fresh.addresses) {
    assert.deepEqual(await read(address, '/api/tasks'), []);
    for (const base of [gmail, outlook]) assert.deepEqual((await read(address, base + '/status')).accounts, []);
  }
});
