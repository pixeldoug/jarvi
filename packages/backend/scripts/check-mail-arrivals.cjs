// Real Tasks list, isolated mail arrivals and explicit review for both profiles.
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { start, read, post } = require('./mail-instance-test-helpers.cjs');
const messages = require('./mail-fixtures.cjs');

test('mail suggestions wait in Tasks until accepted or rejected', { timeout: 120_000 }, async t => {
  const { addresses } = await start(t, 'arrivals');
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-background-networking', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => browser.close());
  const errors = [];
  await Promise.all(addresses.map(async (origin, i) => {
    const provider = i ? 'outlook' : 'gmail';
    const name = i ? 'Outlook Mail' : 'Gmail';
    const other = addresses[1 - i];
    const base = '/api/mail/' + provider;
    const tasks = () => read(origin, '/api/tasks');
    const pending = () => read(origin, '/api/pending-tasks');
    const status = () => read(origin, base + '/status');
    assert.deepEqual(await read(origin, '/api/instance'), {
      arrivals: true, fullUI: true, users: 2, storage: 'memory', readOnly: false,
      simulated: true, external: false, workers: false, telemetry: false,
    });
    assert.deepEqual(await pending(), []);
    const context = await browser.newContext({ locale: 'pt-BR', serviceWorkers: 'block',
      reducedMotion: 'reduce', viewport: { width: i ? 390 : 1280, height: 844 } });
    const api = [];
    await context.routeWebSocket('**/*', ws => { errors.push('socket'); ws.close(); });
    await context.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin || url.search || req.headers().authorization || req.headers().cookie ||
          (req.method() !== 'GET' && req.headers()['x-jarvi-simulation'] !== '1')) {
        errors.push('unexpected transport ' + url.pathname);
        return route.abort();
      }
      api.push(url.pathname);
      return route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message.slice(0, 100)));
    page.on('response', r => { if (r.status() >= 400) errors.push(new URL(r.url()).pathname); });
    page.setDefaultTimeout(15_000);
    const app = page.frameLocator('iframe');
    const panel = app.locator('.ph-no-capture');
    const btn = (label, scope = panel) => scope.getByRole('button', { name: label, exact: true }).first();
    const decide = async () => {
      await btn('Permitir', app).click();
      await btn('Gerenciar').click();
      await btn('Ativar leitura automática').waitFor();
    };
    const navigate = async target => {
      if (i) await btn('Abrir menu', app).click();
      await app.getByText(target, { exact: true }).first().click();
    };
    const card = title => app.locator('article').filter({ hasText: title }).first();

    await page.goto(origin + '/apps');
    await page.getByText('Simulação local · ' + (i ? 'Bruno' : 'Ana')).waitFor();
    await btn(name, app).press('Enter');
    await btn('Autorizar leitura no ' + name).click();
    await decide();
    const oldId = (await status()).accounts[0].id;
    const basicWatch = base + '/accounts/' + oldId + '/arrivals';
    await btn('Ativar leitura automática').click();
    await panel.getByText(/Primeiro assunto recebido/).waitFor();
    const basic = (await pending())[0];
    assert.equal(basic.mail.canAnalyze, false);
    await post(origin, '/api/pending-tasks/' + basic.id + '/analyze',
      { consent: true, simulateAI: true }, 403);
    assert.deepEqual(await tasks(), []);
    await post(origin, basicWatch, { enabled: false });
    await btn('Autorizar leitura do corpo').click();
    await decide();
    await read(origin, base + '/accounts/' + oldId + '/arrivals', 404);
    const id = (await status()).accounts[0].id;
    const watch = base + '/accounts/' + id + '/arrivals';
    await post(origin, watch, { enabled: true }, 400);
    await post(origin, watch, { enabled: true, consent: true }, 403, { Origin: other });
    await post(other, watch, { enabled: true, consent: true }, 404);
    await btn('Ativar leitura automática').click();
    await panel.getByText(/conferência automática encontrou/).waitFor();
    assert.equal(await panel.locator('textarea').count(), 0);
    assert.equal(await btn('Criar tarefa').count(), 0);
    assert.deepEqual(await tasks(), []);
    assert.equal((await pending()).length, 2);
    assert.ok((await pending()).every(item => item.user_id === (i ? 'mail-b' : 'mail-a')));
    const subjectId = (await pending()).find(item => item.suggested_title === messages[provider][0][0]).id;
    await post(other, '/api/pending-tasks/' + subjectId + '/confirm', { confirmed: true }, 404);
    await post(origin, '/api/pending-tasks/' + subjectId + '/analyze', { simulateAI: true }, 400);
    assert.deepEqual(await tasks(), []);

    await btn('Fechar', i ? app.getByRole('dialog').last() : app).click();
    await navigate('Tarefas');
    await card(messages[provider][0][0]).waitFor();
    await card(messages[provider][1][0]).waitFor();
    assert.equal(await card(messages[provider][0][0]).getByRole('button', { name: 'Analisar com IA' }).count(), 1);
    assert.equal(api.filter(path => path.endsWith('/analyze')).length, 0);
    await card(messages[provider][0][0]).getByRole('button', { name: 'Analisar com IA' }).click();
    await card(messages[provider][0][0]).getByText(/Permitir a leitura do corpo/).waitFor();
    await card(messages[provider][0][0]).getByRole('button', { name: 'Cancelar' }).click();
    assert.equal(api.filter(path => path.endsWith('/analyze')).length, 0);
    await card(messages[provider][0][0]).getByRole('button', { name: 'Analisar com IA' }).click();
    await card(messages[provider][0][0]).getByRole('button', { name: 'Simular análise' }).click();
    const [first, second] = messages[provider][0][2];
    await card(first[0]).waitFor();
    await card(second[0]).waitFor();
    assert.equal((await pending()).length, 3);
    assert.deepEqual(await tasks(), []);
    assert.equal(api.filter(path => path.endsWith('/analyze')).length, 1);
    assert.equal(await app.locator('body').evaluate(body => body.scrollWidth <= body.clientWidth), true);
    await card(second[0]).getByRole('button', { name: 'Recusar' }).click();
    await card(second[0]).waitFor({ state: 'detached' });
    assert.deepEqual(await tasks(), []);
    await card(first[0]).getByRole('button', { name: 'Aceitar' }).click();
    await card(first[0]).waitFor({ state: 'detached' });
    const [saved] = await tasks();
    assert.equal(saved.title, first[0]);
    assert.equal(saved.due_date, '2032-03-18');
    assert.equal(saved.source, provider);
    assert.equal((await pending()).length, 1);
    await read(other, '/api/tasks/' + saved.id, 404);
    await card(messages[provider][1][0]).getByRole('button', { name: 'Recusar' }).click();
    await card(messages[provider][1][0]).waitFor({ state: 'detached' });
    assert.deepEqual(await pending(), []);
    await post(origin, '/api/pending-tasks/' + subjectId + '/confirm', { confirmed: true }, 404);
    await app.getByRole('button', { name: /^Expandir tudo/ }).first().click();
    await app.getByText(saved.title, { exact: true }).first().waitFor();

    await post(origin, watch, { enabled: false });
    await post(origin, watch, { enabled: true, consent: true });
    const ac = new AbortController();
    t.after(() => ac.abort());
    const stream = await fetch(origin + watch, { signal: ac.signal, redirect: 'error' });
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let updates = '';
    while (!updates.includes('"phase":"recovered"')) {
      const part = await reader.read();
      assert.ok(!part.done);
      updates += part.value;
    }
    ac.abort();
    assert.deepEqual(await pending(), []);
    assert.equal((await tasks()).length, 1);

    await navigate('Apps');
    await btn(name, app).click();
    await btn('Gerenciar').click();
    await btn('Desconectar').click();
    await btn('Desconectar').click();
    await panel.getByText('Conta desconectada da Jarvi.').waitFor();
    assert.deepEqual(await pending(), []);
    assert.equal((await tasks()).length, 1);
    assert.equal((await status()).accounts.length, 0);
    assert.ok(!api.some(path => /\/preview$|calendar\/sync|\/callback|\/ai\/|socket\.io/.test(path)));
    assert.deepEqual((await context.storageState()).origins, []);
    await context.close();
    t.diagnostic(name + ' OK');
  }));
  assert.deepEqual(errors, []);
});
