// Production Tasks UI with a simulated Gmail monitor and local responses only.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const origin = 'http://jarvi.test';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
  args: ['--disable-background-networking', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE jarvi.test'] });
try {
  const page = await browser.newPage({ locale: 'pt-BR', serviceWorkers: 'block', reducedMotion: 'reduce' });
  const errors = [];
  const calls = [];
  const now = new Date().toISOString();
  const user = { id: 'synthetic-ana', name: 'Ana', email: 'ana@example.test', locale: 'pt-BR', onboardingCompletedAt: now };
  const accountId = '11111111-1111-4111-8111-111111111111';
  const first = { id: '22222222-2222-4222-8222-222222222222', accountId,
    title: 'Revisar contrato sintético', ticket: 'subject-ticket', analysisTicket: 'body-ticket' };
  const second = { id: '33333333-3333-4333-8333-333333333333', accountId,
    title: 'Enviar proposta sintética', ticket: 'next-ticket', analysisTicket: 'next-body' };
  let pending = [first];
  let tasks = [];
  let watching = false;
  let paused = null;
  await page.addInitScript(() => localStorage.setItem('jarvi_token', 'synthetic-session'));
  await page.routeWebSocket('**/*', ws => ws.close());
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/api\//, '/api/');
    if (path.startsWith('/api/')) {
      if (path === '/api/mail/gmail/status') return route.fulfill({ json: {
        configured: true, aiConfigured: true, watchAvailable: true,
        accounts: [{ id: accountId, email: user.email, available: true, bodyAccess: true }],
      } });
      if (path === '/api/mail/gmail/accounts/' + accountId + '/watch') {
        if (request.method() === 'GET') return route.fulfill({ json: { enabled: watching, paused } });
        calls.push([request.method(), path, request.postData() ? request.postDataJSON() : null]);
        watching = request.method() === 'POST';
        return route.fulfill(request.method() === 'DELETE' ? { status: 204, body: '' } : { json: { enabled: true } });
      }
      if (path === '/api/mail/gmail/accounts/' + accountId + '/watch/recover') {
        calls.push([request.method(), path, request.postDataJSON()]);
        paused = null;
        return route.fulfill({ json: { recovering: true }, status: 202 });
      }
      if (path === '/api/mail/gmail/suggestions') return route.fulfill({ json: { suggestions: pending } });
      if (path === '/api/mail/gmail/accounts/' + accountId + '/watch/reject') {
        calls.push([request.method(), path, request.postDataJSON()]);
        pending = pending.filter(item => item.ticket !== request.postDataJSON().ticket);
        return route.fulfill({ json: { rejected: true } });
      }
      if (path === '/api/mail/gmail/accounts/' + accountId + '/analyze') {
        calls.push([request.method(), path, request.postDataJSON()]);
        pending = [{ ...second, ticket: 'ai-ticket', analysisTicket: undefined, dueDate: '2032-03-21' }];
        return route.fulfill({ json: { suggestions: [{ id: second.id, title: second.title,
          ticket: 'ai-ticket', dueDate: '2032-03-21' }] } });
      }
      if (path === '/api/mail/gmail/accounts/' + accountId + '/tasks') {
        const body = request.postDataJSON();
        calls.push([request.method(), path, body]);
        pending = [];
        tasks = [{ id: second.id, title: body.title, source: 'gmail', user_id: user.id,
          due_date: body.dueDate, completed: false, created_at: now, updated_at: now }];
        return route.fulfill({ json: { id: second.id }, status: 201 });
      }
      const data = {
        '/api/auth/profile': user,
        '/api/subscriptions/status': { status: 'active', isActive: true, plan: 'pro' },
        '/api/pending-tasks': [], '/api/tasks': tasks,
      };
      return route.fulfill({ json: data[path] ?? [] });
    }
    if (url.origin !== origin) return route.abort();
    if (request.isNavigationRequest()) return route.fulfill({ path: resolve('dist/index.html') });
    if (/^\/(assets|icons)\//.test(path)) return route.fulfill({ path: resolve('dist' + path) });
    return route.abort();
  });

  await page.goto(origin + '/tasks');
  const card = title => page.locator('article').filter({ hasText: title }).first();
  await card(first.title).waitFor();
  assert.equal(tasks.length, 0);
  await card(first.title).getByRole('button', { name: 'Recusar' }).click();
  await card(first.title).waitFor({ state: 'detached' });
  assert.deepEqual(calls[0], ['POST', '/api/mail/gmail/accounts/' + accountId + '/watch/reject', { ticket: first.ticket }]);
  await page.reload();
  assert.equal(await card(first.title).count(), 0);

  pending = [second];
  await page.reload();
  await card(second.title).waitFor();
  await card(second.title).getByRole('button', { name: 'Analisar com IA' }).click();
  await card(second.title).getByText(/^A Jarvi vai ler esta mensagem/).waitFor();
  await card(second.title).getByRole('button', { name: 'Cancelar' }).click();
  assert.equal(calls.length, 1);
  await card(second.title).getByRole('button', { name: 'Analisar com IA' }).click();
  await card(second.title).getByRole('button', { name: 'Enviar à OpenAI' }).click();
  assert.deepEqual(calls[1], ['POST', '/api/mail/gmail/accounts/' + accountId + '/analyze',
    { shareWithOpenAI: true, ticket: second.analysisTicket }]);
  await card(second.title).getByRole('button', { name: 'Aceitar' }).click();
  assert.deepEqual(calls[2], ['POST', '/api/mail/gmail/accounts/' + accountId + '/tasks',
    { confirmed: true, ticket: 'ai-ticket', title: second.title, dueDate: '2032-03-21' }]);
  await page.reload();
  await page.getByRole('button', { name: 'Expandir tudo' }).click();
  await page.getByText(second.title, { exact: true }).first().waitFor();
  assert.equal(tasks.length, 1);
  await page.goto(origin + '/apps?app=gmail');
  await page.getByRole('button', { name: 'Gerenciar', exact: true }).click();
  await page.getByRole('button', { name: 'Ativar monitoramento' }).click();
  assert.deepEqual(calls.at(-1), ['POST', '/api/mail/gmail/accounts/' + accountId + '/watch', { consent: true }]);
  paused = 'gap';
  await page.reload();
  await page.getByRole('button', { name: 'Gerenciar', exact: true }).click();
  await page.getByRole('button', { name: 'Aceitar intervalo e reiniciar' }).click();
  assert.deepEqual(calls.at(-1), ['POST', '/api/mail/gmail/accounts/' + accountId + '/watch/recover',
    { acknowledgeGap: true }]);
  await page.getByRole('button', { name: 'Parar monitoramento' }).click();
  assert.deepEqual(calls.at(-1), ['DELETE', '/api/mail/gmail/accounts/' + accountId + '/watch', null]);
  assert.equal(watching, false);
  assert.deepEqual(errors, []);
  console.log('Gmail watch task-list mock interactions OK');
} finally {
  await browser.close();
}
