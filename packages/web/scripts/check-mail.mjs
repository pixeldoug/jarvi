// Run from packages/web after build:web. All HTTP, navigation and WebSocket
// requests stay in Playwright, including the simulated provider redirect.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const origin = 'http://jarvi.test';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  for (const provider of ['gmail', 'outlook']) {
    const google = provider === 'gmail';
    const app = google ? 'gmail' : 'outlook-mail';
    const name = google ? 'Gmail' : 'Outlook Mail';
    const locale = google ? 'pt-BR' : 'en-US';
    const page = await browser.newPage({
      locale, reducedMotion: 'reduce', serviceWorkers: 'block',
      viewport: google ? { width: 1280, height: 820 } : { width: 390, height: 844 },
    });
    const user = { id: 'me', name: 'Test', email: 'test@example.test', locale, onboardingCompletedAt: new Date().toISOString() };
    const mailbox = { id: 'one', email: 'fixture@example.test', available: true };
    const auth = google ? 'https://accounts.google.com/mock' : 'https://login.microsoftonline.com/mock';
    const account = '/accounts/one';
    const events = [];
    const errors = [];
    let configured = false;
    let connected = false;
    let legacy = false;
    let upgrade = false;
    let noTasks = false;

    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('jarvi_token', 'local-test'));
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.href === auth) {
        // Simulate returning to the same tab without any network access.
        return route.fulfill({ contentType: 'text/html',
          body: '<script>location.replace("' + origin + '/apps?app=' + app + '&mail=confirm&handoff=test-reference")</script>' });
      }
      const path = url.pathname.replace(/^\/api\/api\//, '/api/');
      const prefix = '/api/mail/' + provider;
      if (path === prefix + '/status') {
        return route.fulfill({ json: { configured, legacy, aiConfigured: configured, accounts: connected ? [mailbox] : [] } });
      }
      if (path.startsWith(prefix + '/')) {
        const step = path.slice(prefix.length);
        if (step === account + '/watch' && req.method() === 'GET') {
          return route.fulfill({ json: { enabled: false, suggestions: [] } });
        }
        events.push([req.method(), step, req.postData() ? req.postDataJSON() : null]);
        if (step === '/connect') {
          upgrade = req.postDataJSON().bodyAccess === true;
          return route.fulfill({ json: { url: auth, verifier: 'test-verifier' } });
        }
        if (step === '/complete') {
          connected = true;
          mailbox.bodyAccess = upgrade;
        }
        if (step === account + '/analyze') {
          return route.fulfill({ json: { suggestions: noTasks ? [] : [
            { ticket: 'ai-1', title: 'Review the contract', dueDate: '2026-12-19' },
            { ticket: 'ai-2', title: 'Review the budget', dueDate: null },
          ] } });
        }
        if (step === account + '/preview') {
          return route.fulfill({ json: { suggestions: [{
            ticket: 'opaque', title: 'Review proposal <b>today</b>',
            analysisTicket: mailbox.bodyAccess ? 'selected-message' : undefined,
          }] } });
        }
        if (step === account) connected = false;
        return route.fulfill({ json: { success: true } });
      }
      if (path.startsWith('/api/')) {
        const data = {
          '/api/auth/profile': user, '/api/subscriptions/status': { status: 'active', isActive: true, plan: 'pro' },
          '/api/mail/gmail/status': { configured: false, accounts: [] },
          '/api/mail/outlook/status': { configured: false, accounts: [] },
        };
        return route.fulfill({ json: data[path] ?? [] });
      }
      if (url.origin !== origin) return route.abort();
      if (req.isNavigationRequest()) return route.fulfill({ path: resolve('dist/index.html') });
      if (/^\/(assets|icons)\//.test(path)) return route.fulfill({ path: resolve('dist' + path) });
      return route.abort();
    });

    const button = (pt, en) => (pt === name ? page : page.locator('.ph-no-capture')).getByRole('button', { name: google ? pt : en, exact: true });
    await page.goto(origin + '/apps?app=' + app);
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await page.locator('.ph-no-capture').getByText(google ? 'Em breve' : 'Coming soon').waitFor();
    assert.deepEqual(events, []);
    configured = true;
    await page.goto(origin + '/apps');
    await button(name, name).press('Enter');
    await button('Autorizar leitura no ' + name, 'Allow read access to ' + name).click();
    await page.getByText(mailbox.email, { exact: true }).waitFor();
    assert.equal(new URL(page.url()).search, '?app=' + app);
    assert.equal(await page.evaluate(() => JSON.stringify(sessionStorage).includes('test-verifier')), false);
    assert.deepEqual(events, [
      ['POST', '/connect', { consent: true }],
      ['POST', '/complete', { handoff: 'test-reference', verifier: 'test-verifier' }],
    ]);
    await button('Gerenciar', 'Manage').press('Enter');
    assert.equal(events.length, 2);
    await button('Consultar assuntos', 'Check subjects').click();
    const input = page.getByRole('textbox', { name: google ? 'Título da tarefa 1' : 'Task title 1' });
    assert.equal(await input.inputValue(), 'Review proposal <b>today</b>');
    assert.equal(await input.evaluate(el => !!el.closest('.ph-no-capture')), true);
    assert.equal(events.length, 3);
    assert.equal(await button('Analisar com IA', 'Analyze with AI').count(), 0);
    await input.fill('Review these proposed changes before next week. '.repeat(4));
    assert.ok(await input.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
    await input.fill('Review edits');
    await button('Criar tarefa', 'Create task').click();
    await page.getByText(google ? /Tarefa criada/ : /Task created/).waitFor();
    assert.deepEqual(events[3], ['POST', account + '/tasks', { title: 'Review edits', ticket: 'opaque', confirmed: true }]);
    await button('Autorizar leitura do corpo', 'Allow message body access').click();
    await page.getByText(google ? 'Leitura do corpo autorizada' : 'Message body access allowed').waitFor();
    assert.deepEqual(events.slice(4), [
      ['POST', '/connect', { consent: true, bodyAccess: true, accountId: 'one' }],
      ['POST', '/complete', { handoff: 'test-reference', verifier: 'test-verifier' }],
    ]);
    await button('Gerenciar', 'Manage').click();
    await button('Consultar assuntos', 'Check subjects').click();
    await input.fill('Locally edited title');
    const analyze = button('Analisar com IA', 'Analyze with AI');
    const share = button('Enviar à OpenAI', 'Send to OpenAI');
    await analyze.press('Enter');
    await page.getByText(/Review proposal <b>today<\/b>/).waitFor();
    await page.getByText(/6[.,]000/).waitFor();
    await button('Cancelar', 'Cancel').click();
    assert.equal(await input.inputValue(), 'Locally edited title');
    assert.equal(events.length, 7);
    await analyze.click();
    await share.press('Enter');
    const dates = page.locator('.ph-no-capture input[type=date]');
    const titles = page.locator('.ph-no-capture textarea');
    assert.equal(await dates.first().inputValue(), '2026-12-19');
    assert.equal(await dates.last().inputValue(), '');
    assert.equal(await titles.first().inputValue(), 'Review the contract');
    assert.deepEqual(events.slice(7), [
      ['POST', account + '/analyze', { shareWithOpenAI: true, ticket: 'selected-message' }],
    ]);
    assert.equal(await dates.first().evaluate(el => el.getBoundingClientRect().right <= innerWidth), true);
    assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('Review the contract')), false);
    await button('Descartar', 'Discard').last().click();
    assert.equal(await titles.count(), 1);
    await dates.first().fill(google ? '2026-12-21' : '');
    await titles.first().fill('Final title');
    assert.equal(events.length, 8);
    await button('Criar tarefa', 'Create task').press('Enter');
    await page.getByText(google ? /Tarefa criada/ : /Task created/).waitFor();
    assert.deepEqual(events.slice(8), [['POST', account + '/tasks', {
      confirmed: true, title: 'Final title', dueDate: google ? '2026-12-21' : null, ticket: 'ai-1',
    }]]);
    noTasks = true;
    await button('Consultar assuntos', 'Check subjects').click();
    await analyze.click();
    await share.click();
    await page.getByText(google ? /Não encontramos uma ação/ : /No clear action/).waitFor();
    assert.equal(await input.inputValue(), 'Review proposal <b>today</b>');
    assert.equal(await dates.count(), 0);
    await button('Desconectar', 'Disconnect').click();
    await button('Cancelar', 'Cancel').click();
    assert.equal(events.length, 11);
    await button('Desconectar', 'Disconnect').click();
    await button('Desconectar', 'Disconnect').click();
    await page.getByText(google ? /Conta desconectada/ : /Account disconnected/).waitFor();
    assert.deepEqual(events[11], ['DELETE', account, null]);
    if (google) {
      legacy = true;
      await page.reload();
      await page.getByText('Gmail anterior', { exact: true }).waitFor();
      await button('Gerenciar', 'Manage').click();
      await page.getByText(/A conexão anterior permite/).waitFor();
      assert.equal(await button('Consultar assuntos', 'Check subjects').count(), 0);
      assert.equal(events.length, 12);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(provider + ' mock interactions OK (' + locale + ')');
  }
} finally {
  await browser.close();
}
