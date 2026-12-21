// Real Jarvi UI, offline adapters and in-memory SQLite. No live accounts.
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { start, read } = require('./mail-instance-test-helpers.cjs');

test('full shell: Apps, consent, task list, isolation and disconnect', { timeout: 100000 }, async t => {
  const { addresses } = await start(t, true);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'pt-BR', serviceWorkers: 'block', reducedMotion: 'reduce' });
  const errors = [];
  await context.routeWebSocket('**/*', ws => { errors.push('websocket'); ws.close(); });
  const pages = [];
  for (const [index, origin] of addresses.entries()) {
    const mobile = index === 1;
    const provider = mobile ? 'outlook' : 'gmail';
    const appName = mobile ? 'Outlook Mail' : 'Gmail';
    const profile = mobile ? 'Bruno' : 'Ana';
    const base = '/api/mail/' + provider;
    const tasks = () => read(origin, '/api/tasks');
    const accounts = async () => (await read(origin, base + '/status')).accounts;
    const state = await read(origin, '/api/instance');
    assert.deepEqual(state, { fullUI: true, users: 2, storage: 'memory', readOnly: false, simulated: true,
      telemetry: false, workers: false, external: false });
    assert.deepEqual(await tasks(), []);
    assert.deepEqual(await accounts(), []);
    await read(origin, '/api/auth/profile', 400, { headers: { Authorization: 'fixture' } });
    await read(origin, '/api/tasks', 403, { headers: { Origin: addresses[1 - index] } });
    await read(origin, '/api/mail/gmail/callback', 404);
    await read(origin, '/api/google-calendar/connect', 404);
    await read(origin, '/api/ai/chat', 405, { method: 'POST' });
    await read(origin, '/api/tasks', 405, { method: 'POST' });
    await read(origin, '/apps?app=gmail&code=fixture', 400);

    const page = await context.newPage();
    pages.push(page);
    page.setDefaultTimeout(6500);
    await page.setViewportSize({ width: mobile ? 390 : 1280, height: 844 });
    const api = [];
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin || req.headers().authorization || req.headers().cookie ||
          url.search || (req.method() !== 'GET' && req.headers()['x-jarvi-simulation'] !== '1')) {
        errors.push('unexpected transport ' + url.pathname);
        return route.abort();
      }
      if (url.pathname.startsWith('/api/')) api.push(url.pathname);
      return route.continue();
    });
    page.on('popup', popup => { errors.push('popup'); void popup.close(); });
    page.on('pageerror', e => errors.push(e.message.slice(0, 100)));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 100)); });
    page.on('response', res => { if (res.status() >= 400) errors.push(new URL(res.url()).pathname); });

    const app = page.frameLocator('iframe');
    const panel = app.locator('.ph-no-capture');
    const btn = (name, scope = panel) => scope.getByRole('button', { name, exact: true }).first();
    const open = () => btn(appName, app).press('Enter');
    const authorize = () => btn('Autorizar leitura no ' + appName).click();
    const decide = async approved => {
      await app.locator('.offline-decision').getByText(profile.toLowerCase() + '@' + provider + '.example.test').waitFor();
      await btn(approved ? 'Permitir' : 'Recusar', app).click();
      await panel.waitFor();
    };
    const manage = () => btn('Gerenciar').click();
    const check = () => btn('Consultar assuntos').click();
    const close = async () => {
      await btn('Fechar', mobile ? app.getByRole('dialog').last() : app).click();
      await panel.waitFor({ state: 'hidden' });
    };
    const navigate = async target => {
      if (mobile) await btn('Abrir menu', app).click();
      await app.getByText(target, { exact: true }).first().click();
    };
    const fit = async () => {
      assert.equal(await app.locator('body').evaluate(body => body.scrollWidth <= body.clientWidth), true);
    };

    await page.goto(origin + '/apps');
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    await page.getByText('Simulação local · ' + profile).waitFor();
    await open();
    await authorize();
    await decide(false);
    await btn('Autorizar leitura no ' + appName).waitFor();
    assert.deepEqual(await accounts(), []);
    await authorize();
    await decide(true);
    await btn('Gerenciar').waitFor();
    assert.match(await panel.innerText(), /Leitura de metadados autorizada/);
    assert.doesNotMatch(await panel.innerText(), /Leitura só quando você pedir/);
    await manage();
    await check();
    await panel.locator('textarea').nth(2).waitFor();
    assert.equal(await btn('Analisar com IA').count(), 0);
    const [basic] = await accounts();
    assert.equal(basic.bodyAccess, false);
    await btn('Autorizar leitura do corpo').click();
    await decide(false);
    await manage();
    assert.deepEqual(await accounts(), [basic]);
    await btn('Autorizar leitura do corpo').click();
    await decide(true);
    await manage();
    await check();
    await btn('Analisar com IA').click();
    assert.doesNotMatch(await panel.innerText(), /OpenAI/);
    await btn('Cancelar').click();
    assert.ok(!api.some(path => path.endsWith('/analyze')));
    await btn('Analisar com IA').click();
    await btn('Simular análise').click();
    const dates = panel.locator('input[type=date]');
    await dates.nth(1).waitFor();
    assert.equal(await dates.first().inputValue(), '2032-03-18');
    assert.equal(await dates.last().inputValue(), '');
    assert.equal(api.filter(path => path.endsWith('/analyze')).length, 1);
    assert.deepEqual(await tasks(), []);
    await fit();
    const title = mobile ? 'Conferir orçamento sintético' : 'Conferir contrato sintético';
    await panel.getByRole('button', { name: 'Descartar', exact: true }).last().click();
    await panel.locator('textarea').first().fill(title);
    await dates.fill(mobile ? '' : '2032-03-21');
    await btn('Criar tarefa').click();
    await panel.getByText('Tarefa criada.', { exact: true }).waitFor();
    const [saved] = await tasks();
    assert.equal(saved.title, title);
    assert.equal(saved.source, provider);
    assert.equal(saved.due_date, mobile ? null : '2032-03-21');
    assert.equal(saved.completed, false);
    await read(addresses[1 - index], '/api/tasks/' + saved.id, 404);
    await read(addresses[1 - index], '/api/tasks/' + saved.id + '/toggle', 404, {
      method: 'PATCH', body: '{}', headers: { 'Content-Type': 'application/json',
        'X-Jarvi-Simulation': '1', Origin: addresses[1 - index] },
    });
    const refreshed = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/preview'));
    await check();
    await refreshed;
    await panel.locator('textarea').nth(1).waitFor();
    assert.equal(await panel.locator('textarea').count(), 2);
    assert.notEqual(await panel.locator('textarea').first().inputValue(),
      mobile ? 'Orçamento da feira' : 'Contrato do projeto Lótus');
    const manual = 'Assunto de teste · ' + profile;
    await panel.locator('textarea').first().fill(manual);
    await btn('Criar tarefa').click();
    await panel.getByText('Tarefa criada.', { exact: true }).waitFor();
    assert.equal((await tasks()).length, 2);
    await close();
    await navigate('Tarefas');
    const findRows = async () => {
      await btn('Expandir tudo', app).click();
      await app.getByText(title, { exact: true }).first().waitFor();
      await app.getByText(manual, { exact: true }).first().waitFor();
      if (!mobile) await app.getByText(appName, { exact: true }).first().waitFor();
      await fit();
    };
    await findRows();
    const toggled = page.waitForResponse(r => r.url().endsWith('/toggle') && r.request().method() === 'PATCH');
    await app.getByRole('checkbox').first().click();
    assert.equal((await toggled).status(), 200);
    assert.equal((await tasks()).filter(item => item.completed).length, 1);
    await navigate('Apps');
    await open();
    await manage();
    await btn('Desconectar').click();
    await btn('Cancelar').click();
    assert.equal((await accounts()).length, 1);
    await btn('Desconectar').click();
    await btn('Desconectar').click();
    await panel.getByText('Conta desconectada da Jarvi.').waitFor();
    assert.deepEqual(await accounts(), []);
    assert.equal((await tasks()).length, 2);
    await page.reload();
    await navigate('Tarefas');
    const remaining = (await tasks()).find(item => !item.completed);
    await btn('Expandir tudo', app).click();
    await app.getByText(remaining.title, { exact: true }).first().waitFor();
    assert.ok((await tasks()).every(row => row.source === provider && row.user_id === (mobile ? 'mail-b' : 'mail-a')));
    assert.ok(!api.some(path => /ingest|calendar\/sync|\/callback|\/ai\/|socket\.io/.test(path)));
    assert.deepEqual(errors, []);
    t.diagnostic(appName + ' OK');
  }
  await pages[1].getByRole('button', { name: 'Reiniciar perfil' }).click();
  await pages[1].getByRole('button', { name: 'Apagar dados do perfil' }).click();
  await pages[1].frameLocator('iframe').getByText('Outlook Mail', { exact: true }).first().waitFor();
  assert.deepEqual(await read(addresses[1], '/api/tasks'), []);
  assert.equal((await read(addresses[0], '/api/tasks')).length, 2);
  assert.deepEqual((await context.storageState()).origins, []);
  assert.deepEqual(await context.cookies(), []);
  assert.deepEqual(errors, []);
  await context.close();
});
