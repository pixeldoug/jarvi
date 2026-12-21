// Loaded only by mail.test.ts. This driver has no live mode. The browser is
// offline and Node's only HTTP destination is the existing loopback test API.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { resolve } = require('node:path');
const { chromium } = require('playwright');

const web = 'http://localhost:3000';
const backend = 'http://localhost:3001';
const dist = resolve(__dirname, '../../web/dist');
const read = file => resolve(dist, file);

module.exports = async function run({ provider, user, api, db, grant, calls, aiRequests }) {
  const gmail = provider === 'gmail';
  const app = gmail ? 'gmail' : 'outlook-mail';
  const name = gmail ? 'Gmail' : 'Outlook Mail';
  const prefix = '/api/mail/' + provider;
  const callback = backend + prefix + '/callback';
  const authorize = gmail ? 'https://accounts.google.com/o/oauth2/v2/auth'
    : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
  const attempts = ['deny', 'metadata', 'deny-upgrade', 'body'];
  const upgrade = mode => mode === 'deny-upgrade' || mode === 'body';
  const counts = { preview: 0, analyze: 0, tasks: 0, complete: 0 };
  let pending;
  let previousId;
  let completedId;
  let failure;
  const tasks = () => db.all('SELECT user_id, source, title, due_date FROM tasks');
  const bodies = () => calls.filter(({ url }) =>
    url.searchParams.get('format') === 'full' || url.searchParams.has('$select') &&
    url.searchParams.get('$select').split(',').includes('body')).length;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });

  try {
    const context = await browser.newContext({
      offline: true, serviceWorkers: 'block', locale: 'pt-BR', reducedMotion: 'reduce',
      viewport: gmail ? { width: 1280, height: 820 } : { width: 390, height: 844 },
    });
    await context.routeWebSocket('**/*', ws => ws.close());
    // This marker has no authority. Only the loopback fixture recognizes it.
    await context.addInitScript(origin => {
      if (location.origin === origin) localStorage.setItem('jarvi_token', 'local-test');
    }, web);
    const navigate = (route, url) => route.fulfill({
      contentType: 'text/html',
      body: '<script>location.replace(' + JSON.stringify(url) + ')</script>',
    });

    // Never continue a request, even for a missing local fixture. Reproduce
    // navigations with local HTML so that redirects cannot escape interception.
    await context.route('**/*', async route => {
      try {
        const req = route.request();
        const url = new URL(req.url());
        const path = url.pathname;
        if (url.origin + path === authorize) {
          assert.ok(pending && pending.url === url.href, 'Unexpected authorization URL');
          const mode = attempts.shift();
          assert.ok(mode);
          const full = upgrade(mode);
          const params = url.searchParams;
          assert.equal(params.get('redirect_uri'), callback);
          assert.equal(params.get('response_type'), 'code');
          assert.equal(params.get('code_challenge_method'), 'S256');
          assert.ok(params.get('code_challenge') === createHash('sha256').update(pending.verifier).digest('base64url'));
          assert.equal(params.get('scope'), gmail
            ? 'https://www.googleapis.com/auth/gmail.' + (full ? 'readonly' : 'metadata')
            : 'https://graph.microsoft.com/Mail.Read' + (full ? '' : 'Basic') + ' offline_access openid email');
          if (gmail) {
            assert.equal(params.get('include_granted_scopes'), 'false');
            assert.equal(params.get('access_type'), 'offline');
          }
          const destination = new URL(callback);
          assert.ok(params.get('state'));
          destination.searchParams.set('state', params.get('state'));
          if (mode.startsWith('deny')) destination.searchParams.set('error', 'access_denied');
          else {
            grant(full);
            destination.searchParams.set('code', 'code-private');
          }
          pending = undefined;
          return await navigate(route, destination.href);
        }
        if (url.origin === backend && path.startsWith(prefix + '/')) {
          const step = path.slice(prefix.length + 1);
          const isCallback = step === 'callback';
          const action = step.split('/').at(-1);
          assert.ok(/^(status|connect|callback|complete|accounts\/[a-f0-9-]{36}(\/(preview|analyze|tasks))?)$/.test(step));
          if (!isCallback) assert.ok(req.headers().authorization === 'Bearer local-test');
          const input = req.postData() ? req.postDataJSON() : undefined;
          if (step === 'connect') {
            assert.deepEqual(input, upgrade(attempts[0])
              ? { consent: true, bodyAccess: true, accountId: previousId }
              : { consent: true });
          }
          if (action === 'analyze') assert.ok(input.shareWithOpenAI === true);
          if (action === 'tasks') assert.ok(input.confirmed === true);
          if (Object.hasOwn(counts, action)) counts[action]++;
          const response = await api(provider + '/' + step + url.search, isCallback ? '' : user, input, req.method());
          assert.equal(response.headers.get('cache-control'), 'no-store');
          assert.equal(response.status, isCallback ? 302 : action === 'tasks' ? 201 : 200, action);
          if (isCallback) {
            const target = new URL(response.headers.get('location'));
            assert.equal(target.origin + target.pathname, web + '/apps');
            assert.equal(target.searchParams.get('app'), app);
            assert.ok(!target.searchParams.has('code') && !target.searchParams.has('state'));
            return await navigate(route, target.href);
          }
          const json = await response.json();
          if (step === 'connect') pending = json;
          if (step === 'status') {
            const [account] = json.accounts;
            if (account?.bodyAccess) completedId = account.id;
            else if (account) previousId = account.id;
          }
          assert.doesNotMatch(JSON.stringify(json), /access-private|rotated-private|original-private|reveal secrets/);
          return await route.fulfill({ status: response.status, json });
        }
        if (url.origin === backend && path.startsWith('/api/')) {
          const fixtures = {
            '/api/auth/profile': { id: user, name: 'Test', email: user + '@example.test',
              onboardingCompletedAt: '2026-12-01T00:00:00Z', locale: 'pt-BR' },
            '/api/subscriptions/status': { status: 'active', isActive: true, plan: 'free' },
            '/api/mail/gmail/status': { configured: false, accounts: [] },
            '/api/mail/outlook/status': { configured: false, accounts: [] },
          };
          return await route.fulfill({ json: fixtures[path] ?? [] });
        }
        if (url.origin === web && path === '/apps') return await route.fulfill({ path: read('index.html') });
        if (url.origin === web && /^\/(assets|icons)\/[\w./@-]+$/.test(path)) {
          return await route.fulfill({ path: read(path.slice(1)) });
        }
        return await route.abort();
      } catch (error) {
        failure ??= error;
        await route.abort().catch(() => {});
      }
    });

    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => { failure ??= new Error('Browser application error'); });
    const panel = page.locator('.ph-no-capture');
    const button = text => panel.getByRole('button', { name: text, exact: true });
    const connect = button('Autorizar leitura no ' + name);
    const confirm = button('Criar tarefa');
    const analyze = button('Analisar com IA');
    const disconnect = button('Desconectar');
    const account = panel.getByText('ana@example.test', { exact: true });
    const returnClean = async () => {
      assert.ok(page.url() === web + '/apps?app=' + app, 'Callback parameters left in URL');
      assert.equal(await page.evaluate(() => Object.keys(sessionStorage).some(k => k.startsWith('jarvi:mail:'))), false);
    };

    await page.goto(web + '/apps?app=' + app);
    await connect.click();
    await panel.getByRole('alert').waitFor();
    await returnClean();
    assert.equal(calls.length, 0);
    assert.deepEqual(await db.all('SELECT id FROM mail_connections'), []);
    await connect.click();
    await account.waitFor();
    await returnClean();
    assert.ok(previousId);
    assert.equal(calls.length, 2); // exchange and identity only
    await button('Gerenciar').click();
    await button('Consultar assuntos').click();
    await panel.getByRole('textbox').waitFor();
    assert.equal(await analyze.count(), 0);
    assert.equal(bodies(), 0);
    const initialId = previousId;
    const beforeDeny = calls.length;
    await button('Autorizar leitura do corpo').click();
    await panel.getByRole('alert').waitFor();
    await account.waitFor();
    await returnClean();
    assert.equal(calls.length, beforeDeny);
    assert.equal(previousId, initialId);
    assert.equal(completedId, undefined);
    assert.deepEqual(await db.all('SELECT id FROM mail_connections'), [{ id: initialId }]);
    await button('Gerenciar').click();
    await button('Autorizar leitura do corpo').click();
    await panel.getByText('Leitura do corpo autorizada').waitFor();
    await returnClean();
    assert.ok(completedId && completedId !== previousId);
    await button('Gerenciar').click();
    await button('Consultar assuntos').click();
    await analyze.click();
    await button('Cancelar').click();
    assert.equal(counts.analyze, 0);
    assert.equal(aiRequests.length, 0);
    assert.equal(bodies(), 0);
    await analyze.click();
    await button('Enviar à OpenAI').click();
    const dates = panel.locator('input[type=date]');
    assert.equal(await dates.first().inputValue(), '2026-12-19');
    assert.equal(await dates.last().inputValue(), '');
    assert.equal(bodies(), 1);
    assert.equal(aiRequests.length, 1);
    assert.equal(aiRequests[0].store, false);
    assert.equal(JSON.parse(aiRequests[0].messages[1].content).receivedDate, '2026-12-18');
    await button('Descartar').last().click();
    assert.deepEqual(await tasks(), []);
    assert.equal(counts.tasks, 0);
    const due = gmail ? '2026-12-21' : '';
    await dates.first().fill(due);
    await panel.locator('textarea').fill('Revisão sintética');
    await confirm.click();
    await panel.getByText('Tarefa criada.', { exact: true }).waitFor();
    const saved = [{ user_id: user, source: provider, title: 'Revisão sintética', due_date: due || null }];
    assert.deepEqual(await tasks(), saved);
    await button('Consultar assuntos').click();
    await panel.getByText('Nenhum assunto novo para revisar.').waitFor();
    await disconnect.click();
    await button('Cancelar').click();
    await button('Consultar assuntos').waitFor();
    assert.equal((await db.all('SELECT id FROM mail_connections')).length, 1);
    await disconnect.click();
    await disconnect.click();
    await panel.getByText('Conta desconectada da Jarvi.').waitFor();
    assert.deepEqual(await db.all('SELECT id FROM mail_connections'), []);
    assert.deepEqual(await db.all('SELECT user_id FROM mail_oauth'), []);
    assert.deepEqual(await db.all('SELECT id FROM pending_tasks'), []);
    assert.deepEqual(await tasks(), saved);
    assert.deepEqual(attempts, []);
    assert.deepEqual(counts, { preview: 3, analyze: 1, tasks: 1, complete: 2 });
    const previousCalls = calls.length;
    assert.equal((await api(provider + '/accounts/' + completedId + '/preview', user, {})).status, 404);
    assert.equal(calls.length, previousCalls);
    if (failure) throw failure;
  } catch (error) {
    throw failure ?? error;
  } finally {
    await browser.close();
  }
};
