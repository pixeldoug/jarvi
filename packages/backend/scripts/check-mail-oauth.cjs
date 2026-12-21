// Chromium intercepts provider navigation. Server sockets are disabled by
// isolate(false). Only the disposable localhost listener receives requests.
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { get } = require('node:http');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { allow } = require('./mail-oauth-transport.cjs');

async function start(t, provider, body = true) {
  const child = spawn(process.execPath, ['scripts/mail-oauth-fixture.cjs', provider, body ? 'body' : 'basic'], {
    cwd: join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { PATH: process.env.PATH, NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:' },
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    assert.equal((await exited)[0], 0);
  });
  let origin, ana;
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith('Jarvi OAuth ')) {
      origin = new URL(line.slice('Jarvi OAuth '.length)).origin;
      assert.match(origin, /^http:\/\/localhost:\d+$/);
    }
    if (line.startsWith('Ana ')) ana = line.slice(4);
    if (line.startsWith('Bruno ')) return { origin, ana, bruno: line.slice(6) };
  }
  throw new Error('No local instance');
}
function endpoint(origin) {
  return async (path, session, expected = 200, input, originHeader = origin) => {
    const res = await fetch(origin + path, {
      redirect: 'manual', method: input ? 'POST' : 'GET',
      headers: {
        ...(session && { Authorization: 'Bearer ' + session }),
        ...(input && { Origin: originHeader, 'X-Jarvi-Simulation': '1', 'Content-Type': 'application/json' }),
      }, body: input && JSON.stringify(input),
    });
    assert.equal(res.status, expected, path.split('?')[0]);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    if (expected === 200) return res.json();
  };
}

test('transport denies inference, mutations, unknown destinations and body on preview', () => {
  const get = { method: 'GET', redirect: 'error' };
  for (const provider of ['gmail', 'outlook']) {
    for (const url of ['https://api.openai.com/v1/chat/completions', 'https://example.test/',
      'https://graph.microsoft.com/v1.0/me/sendMail', 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send']) {
      for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
        assert.equal(allow(provider, 'analyze', url, { ...get, method }), false);
      }
    }
  }
  const read = 'https://graph.microsoft.com/v1.0/me/messages/A?$select=body,receivedDateTime';
  assert.equal(allow('outlook', 'preview', read, get), false);
  assert.equal(allow('outlook', 'analyze', read, get), true);
  assert.equal(allow('gmail', 'analyze', read, get), false);
});

test('metadata-only, replay and cross-profile protection', { timeout: 60000 }, async t => {
  const { origin, ana, bruno } = await start(t, 'gmail', false);
  const api = endpoint(origin);
  const path = '/api/mail/gmail/';
  await api('/api/tasks', null, 401);
  await api('/api/instance', 'not-a-session', 401);
  const bundle = await (await fetch(origin + '/app.js')).text();
  assert.ok(!bundle.includes('server-only-fixture') && !bundle.includes('fixture-client') &&
    !bundle.includes(ana) && !bundle.includes(bruno));
  await api(path + 'connect', ana, 403, { consent: true }, 'http://localhost:3000');
  await api('/api/mail/outlook/connect', ana, 405, { consent: true });
  await api(path + 'connect', ana, 400, { consent: false });
  const { url, verifier } = await api(path + 'connect', ana, 200, { consent: true });
  const state = new URL(url).searchParams.get('state');
  assert.equal(new URL(url).searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.metadata');
  assert.equal(new URL(url).searchParams.get('code_challenge'),
    require('node:crypto').createHash('sha256').update(verifier).digest('base64url'));
  const callback = path + 'callback?state=' + state + '&code=basic';
  // fetch() sends Sec-Fetch-Mode: cors. Only navigations can redeem state.
  await api(callback, null, 403);
  const navigate = async () => {
    const req = get(origin + callback, { headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'cross-site' } });
    const [response] = await once(req, 'response');
    response.resume();
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers['referrer-policy'], 'no-referrer');
    return response.headers.location;
  };
  const returned = await navigate();
  assert.match(returned, /^\/apps\?app=gmail#handoff=[\w-]{43}$/);
  assert.equal(await navigate(), '/apps?app=gmail#denied');
  const handoff = returned.split('handoff=')[1];
  await api(path + 'complete', bruno, 409, { handoff, verifier });
  await api(path + 'complete', ana, 409, { handoff, verifier: 'X'.repeat(43) });
  await api(path + 'complete', ana, 200, { handoff, verifier });
  await api(path + 'complete', ana, 409, { handoff, verifier });
  const status = await api(path + 'status', ana);
  assert.equal(status.aiConfigured, false);
  const id = status.accounts[0].id;
  await api(path + 'connect', ana, 409, { consent: true, bodyAccess: true, accountId: id });
  await api(path + 'accounts/' + id + '/analyze', ana, 403, { simulateAI: true, ticket: 'fixture' });
  await api(path + 'accounts/' + id + '/preview', bruno, 404, {});
  assert.deepEqual((await api(path + 'status', bruno)).accounts, []);
});

for (const provider of ['gmail', 'outlook']) {
  test('rehearsal through browser, real callback path and local AI: ' + provider, { timeout: 80000 }, async t => {
    const { origin, ana, bruno } = await start(t, provider);
    const gmail = provider === 'gmail';
    const base = '/api/mail/' + provider;
    const name = gmail ? 'Gmail' : 'Outlook Mail';
    const api = endpoint(origin);
    const account = async () => (await api(base + '/status', ana)).accounts;
    const auth = gmail ? 'https://accounts.google.com/o/oauth2/v2/auth'
      : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    const ctx = await browser.newContext({ locale: 'pt-BR', serviceWorkers: 'block', reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    let failure, analyzed = 0;
    const steps = ['deny', 'wrong', 'basic', 'body'];
    await ctx.routeWebSocket('**/*', socket => { failure = 'websocket'; socket.close(); });
    await ctx.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin) {
        if (url.pathname.endsWith('/analyze')) analyzed++;
        return route.continue();
      }
      try {
        assert.equal(url.origin + url.pathname, auth);
        assert.equal(req.method(), 'GET');
        assert.ok(req.isNavigationRequest() && !req.headers().authorization && !req.headers().referer);
        const step = steps.shift();
        assert.ok(step);
        const params = url.searchParams;
        const expectedScope = gmail ? 'https://www.googleapis.com/auth/gmail.' + (step === 'body' ? 'readonly' : 'metadata')
          : 'https://graph.microsoft.com/Mail.Read' + (step === 'body' ? '' : 'Basic') + ' offline_access openid email';
        assert.equal(params.get('scope'), expectedScope);
        assert.equal(params.get('redirect_uri'), origin + base + '/callback');
        assert.equal(params.get('code_challenge_method'), 'S256');
        assert.equal(params.get('code_challenge').length, 43);
        assert.ok(!params.has('client_secret') && !params.has('code_verifier'));
        const callback = new URL(origin + base + '/callback');
        callback.searchParams.set('state', params.get('state'));
        if (step === 'deny') callback.searchParams.set('error', 'access_denied');
        else callback.searchParams.set('code', step);
        return route.fulfill({ contentType: 'text/html',
          body: '<script>location.replace(' + JSON.stringify(callback.href) + ')</script>' });
      } catch (error) {
        failure = error;
        return route.abort();
      }
    });
    page.on('pageerror', () => { failure = 'browser error'; });
    const panel = page.locator('.ph-no-capture');
    const button = label => panel.getByRole('button', { name: label, exact: true }).first();
    const clean = async () => {
      assert.ok((await page.locator('.oauth-banner').innerText()).includes('IA simulada'));
      assert.equal(page.url(), origin + '/apps?app=' + (gmail ? 'gmail' : 'outlook-mail'));
      assert.deepEqual((await ctx.storageState()).origins, []);
      assert.ok(!failure);
    };
    await page.goto(origin + '/apps');
    assert.equal(await page.evaluate(() => window.top === window), true);
    await page.locator('input[type=password]').fill(ana);
    await page.getByRole('button', { name: 'Abrir Jarvi' }).click();
    await page.getByRole('button', { name, exact: true }).first().click();
    for (const mode of ['deny', 'wrong', 'basic']) {
      const navigation = page.waitForURL(url => url.origin === origin && url.hash.length > 0);
      await button('Autorizar leitura no ' + name).click();
      await navigation;
      if (mode !== 'basic') {
        await panel.getByRole('alert').waitFor();
        assert.deepEqual(await account(), []);
        await clean();
      }
    }
    await button('Gerenciar').click();
    await clean();
    await button('Consultar assuntos').click();
    await panel.locator('textarea').waitFor();
    assert.equal(await panel.locator('textarea').count(), 1);
    assert.equal(await button('Analisar com IA').count(), 0);
    await button('Autorizar leitura do corpo').click();
    await panel.getByText('Leitura do corpo autorizada').waitFor();
    await clean();
    await button('Gerenciar').click();
    await button('Consultar assuntos').click();
    await button('Analisar com IA').click();
    await button('Cancelar').click();
    assert.equal(analyzed, 0);
    await button('Analisar com IA').click();
    await button('Simular análise').click();
    const dates = panel.locator('input[type=date]');
    await dates.nth(1).waitFor();
    assert.equal(analyzed, 1);
    assert.equal(await dates.first().inputValue(), '2031-04-03');
    assert.deepEqual(await api('/api/tasks', ana), []);
    await button('Criar tarefa').click();
    await panel.getByText('Tarefa criada.', { exact: true }).waitFor();
    await button('Desconectar').click();
    await button('Desconectar').click();
    await panel.getByText('Conta desconectada da Jarvi.').waitFor();
    assert.deepEqual(await account(), []);
    assert.equal((await api('/api/tasks', ana))[0].source, provider);
    assert.deepEqual(await api('/api/tasks', bruno), []);
    assert.deepEqual(steps, []);
    assert.ok(!failure);
  });
}
