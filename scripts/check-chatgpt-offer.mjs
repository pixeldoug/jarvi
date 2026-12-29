// Run from repo root after both builds. Next and the quote fixture use loopback only.
// Browser requests outside the local site are fulfilled from dist/fixtures or aborted.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const id = '00000000-aaaa-4444-bbbb-000000000000';
const query = '?utm_source=chatgpt&utm_medium=cpc&utm_campaign=synthetic&oppref=synthetic-click';
const assignment = [];
let variant = 'C';
let annual = 12345;
let accountVariant = 'C';
const api = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const data = JSON.parse(body);
  assignment.push(data);
  if (req.headers.authorization !== 'Bearer local-only' ||
      !(data.visit === id || data.campaign === 'synthetic')) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ id, variant, campaign: 'synthetic', monthly: 1234, annual, currency: 'BRL' }));
});
api.listen(0, '127.0.0.1');
await once(api, 'listening');
const port = 39187;
const site = 'http://localhost:' + port;
const app = 'http://localhost:39188';
const next = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'start', '-H', 'localhost', '-p', String(port)], {
  cwd: resolve('packages/marketing'), stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', JARVI_CHATGPT_OFFER_V2: 'running',
    JARVI_CHATGPT_PROXY_KEY: 'local-only', JARVI_CHATGPT_API_ORIGIN: 'http://127.0.0.1:' + api.address().port },
});
let browser;
try {
  await new Promise((done, reject) => {
    next.stdout.on('data', chunk => { if (String(chunk).includes('Ready')) done(); });
    next.once('exit', () => reject(new Error('Next stopped')));
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', socket => socket.close());
  let state = 'pending';
  const quote = { plan: 'monthly', amount: 1234, currency: 'BRL', interval: 'month' };
  let tasks = 0;
  let disconnected = 0;
  let registerCalls = 0;
  let rejectStatus = false;
  let onboarded = false;
  let checkoutToken;
  let billing; // Status of an ordinary account with a Stripe subscription.
  const opened = [];
  let registration;
  let checkout;
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin === site && !path.startsWith('/ingest')) return route.continue();
    if (path.startsWith('/api/')) {
      if (path === '/api/tasks') tasks++;
      if (path === '/api/auth/register') {
        registerCalls++;
        registration = req.postDataJSON();
      }
      if (path === '/api/subscriptions/status' && rejectStatus) return route.fulfill({ status: 503, json: {} });
      if (path === '/api/gmail/disconnect' && req.method() === 'DELETE') disconnected++;
      if (path === '/api/subscriptions/checkout') {
        checkout = req.postDataJSON();
        checkoutToken = req.headers().authorization;
      }
      if (['/api/subscriptions/card', '/api/subscriptions/portal'].includes(path)) opened.push(path.split('/').at(-1) + (req.postDataJSON()?.page ?? ''));
      if (path === '/api/subscriptions/cancel') state = 'inactive';
      const fixtures = {
        '/api/auth/register': { pendingVerification: true },
        '/api/auth/profile': { id: 'synthetic', name: 'Ana', authProvider: 'email', hasOffer: accountVariant !== 'A', locale: 'pt-BR', onboardingCompletedAt: onboarded ? new Date().toISOString() : null },
        '/api/subscriptions/status': billing ?? { integrations: state === 'inactive' && !disconnected ? { gmail: true } : undefined, offerVariant: accountVariant, offerState: accountVariant === 'A' ? undefined : state, status: state === 'current' ? 'trialing' : 'none',
          trialEndsAt: new Date(Date.now() + 604800000).toISOString(), isActive: state === 'current' },
        '/api/subscriptions/prices': { prices: [quote] },
        '/api/subscriptions/checkout': { url: app + '/?checkout=success' },
        '/api/subscriptions/card': { url: app + '/?checkout=card' },
        '/api/subscriptions/portal': { url: app + '/tasks' },
      };
      return route.fulfill({ json: fixtures[path] ?? [] });
    }
    if (url.origin !== app) return route.abort();
    if (req.isNavigationRequest()) return route.fulfill({ path: resolve('packages/web/dist/index.html') });
    if (path.startsWith('/assets/')) return route.fulfill({ path: resolve('packages/web/dist' + path) });
    return route.abort();
  });
  async function checkSinglePlan(variant, home) {
    const region = page.locator(home ? '#planos' : 'main > header');
    await region.getByRole('heading', { name: 'Comece com Jarvi', exact: true }).waitFor();
    const card = region.getByRole('article');
    assert.equal(await card.count(), 1);
    await card.getByRole('heading', { name: 'Pro', exact: true }).waitFor();
    const copy = await card.innerText();
    assert.equal(await region.getByText(/caixa de bombons/).count(), 0); // Different synthetic quote.
    assert.match(copy, /10,29/);
    assert.match(copy, /123,45 por ano/);
    if (home) assert.match(copy, /12,34 no plano mensal/);
    if (variant === 'B') {
      assert.match(copy, /Sem cartão/);
      assert.match(copy, /7 dias grátis a partir do cadastro/);
      assert.match(copy, /Sem cobrança ou renovação automática/);
      assert.match(copy, /Não precisa cancelar. Assine para continuar/);
    } else {
      assert.match(copy, /Cartão de crédito obrigatório/);
      assert.match(copy, /7 dias grátis ao confirmar o cartão/);
      assert.match(copy, /Cobrança e renovação automáticas após o teste/);
      assert.match(copy, /cancele em Gerenciar Plano durante o teste/);
    }
    const { width } = await card.boundingBox();
    assert.ok(width >= Math.min(900, page.viewportSize().width - 48));
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth));
  }

  // The campaign keeps the original landing copy outside the plans section.
  const landingCopy = () => page.locator('main > header, section[aria-labelledby="cta-title"]').allTextContents();
  await page.goto(site + '/?variant=B&utm_source=other');
  await page.getByText('Começar grátis').first().waitFor();
  assert.equal(await page.locator('#planos-title').innerText(), 'Seu ritmo, seu plano.');
  const originalCopy = await landingCopy();
  assert.equal(originalCopy.length, 2);
  assert.equal(assignment.length, 0);
  await page.goto(site + '/precos' + query);
  await page.getByText('Para sempre').first().waitFor();
  assert.equal(await page.locator('h1').innerText(), 'Seu ritmo, seu plano.');
  assert.equal(assignment.length, 0);
  await page.goto(site + '/' + query);
  await checkSinglePlan('C', true);
  assert.deepEqual(await landingCopy(), originalCopy);
  assert.equal(await page.getByText('Começar grátis').count(), 0);
  assert.equal(assignment[0].source, 'chatgpt');
  assert.ok(!('oppref' in assignment[0]));
  await page.goto(site + '/precos');
  await checkSinglePlan('C', false);
  assert.equal(assignment.at(-1).visit, id);
  assert.equal(await page.getByText('Para sempre').count(), 0);
  await page.getByRole('radio', { name: 'Mensal' }).click();
  await page.getByText(/12,34/).first().waitFor();
  assert.equal(await page.getByText(/123,45 por ano/).count(), 0);
  await page.getByText('Cobrado todo mês').waitFor();
  const cta = page.getByRole('link', { name: 'Testar 7 dias grátis' }).first();
  await page.waitForFunction(() => document.querySelector('a[href*="criar-conta"]')?.href.includes('utm_campaign=synthetic'));
  const href = new URL(await cta.getAttribute('href'));
  for (const [key, value] of new URLSearchParams(query)) assert.equal(href.searchParams.get(key), value);
  assert.equal(href.searchParams.get('lang'), 'pt-BR');
  for (const path of ['/login', '/login/whatsapp']) {
    await page.goto(app + path + href.search);
    await page.getByText('Para contas novas').waitFor();
    await page.getByText(/Oferta apenas do Pro/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  // Swap only the origin for the local Vite fixture. Ports share the visit cookie.
  await page.goto(app + href.pathname + href.search);
  await page.getByText(/Oferta apenas do Pro/).waitFor();
  // A second tab has finished signing up. Never silently create a free account.
  await page.locator('#account-email').fill('stale@jarvi.test');
  await page.locator('#account-password').fill('Synthetic-test-435!z');
  await page.context().addCookies([{ name: 'jarvi_chatgpt_pro_v2', value: id + '.paused', url: app }]);
  await page.locator('form button[type="submit"]').click();
  await page.getByText(/oferta mudou em outra aba/i).waitFor();
  assert.equal(registerCalls, 0);
  await page.context().addCookies([{ name: 'jarvi_chatgpt_pro_v2', value: id + '.C.synthetic', url: app }]);
  await page.reload();
  await page.getByText(/Oferta apenas do Pro/).waitFor();
  await page.locator('#account-email').fill('test@jarvi.test');
  await page.locator('#account-password').fill('Synthetic-test-435!z');
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL('**/verify-pending*');
  assert.equal(registration.offerVisit, id);
  assert.equal(registration.utmCampaign, 'synthetic');
  assert.equal(registration.oppref, 'synthetic-click');
  const cookie = async () => (await page.context().cookies(app)).find((c) => c.name === 'jarvi_chatgpt_pro_v2')?.value;
  assert.equal(await cookie(), id + '.paused');
  await page.goto(app + '/criar-conta');
  await page.locator('#account-email').waitFor();
  assert.equal(await page.getByText(/Oferta apenas do Pro/).count(), 0);
  await page.context().addCookies([{ name: 'jarvi_chatgpt_pro_v2', value: id + '.C.synthetic', url: app }]);
  await page.goto(app + '/criar-conta?utm_source=chatgpt&utm_medium=cpc&utm_campaign=other');
  await page.locator('#account-email').fill('other@jarvi.test');
  assert.equal(await page.getByText(/Oferta apenas do Pro/).count(), 0);
  await page.locator('#account-password').fill('Synthetic-test-435!z');
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL('**/verify-pending*');
  assert.equal(registration.utmCampaign, 'other');
  assert.equal(registration.offerVisit, undefined);
  assert.equal(await cookie(), id + '.paused');
  await page.evaluate(() => localStorage.setItem('jarvi_token', 'local-test'));
  await page.goto(app + '/tasks');
  await page.getByRole('button', { name: 'Deletar Conta' }).click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  // Swap the shared token between render and click. An old tab must never
  // send a billing action to the new account, even before a storage event.
  const switchBeforeClick = async (name, token) => {
    const button = page.getByRole('button', { name });
    await button.waitFor();
    const loaded = page.waitForEvent('load');
    await button.evaluate((element, next) => {
      localStorage.setItem('jarvi_token', next);
      element.click();
    }, token);
    await loaded;
  };
  await switchBeforeClick('Continuar no Stripe', 'changed-before-checkout');
  assert.equal(checkout, undefined);
  await page.getByRole('button', { name: 'Continuar no Stripe' }).click();
  await page.getByText(/Aguardando confirmação/).waitFor();
  assert.deepEqual(checkout, quote);
  assert.equal(tasks, 0);
  state = 'current';
  // The plan screen opens over the sign-up. What was written there stays.
  await page.goto(app + '/criar-conta');
  const draft = page.getByRole('textbox', { name: 'Nova tarefa', exact: true });
  for (let step = 0; step < 4; step += 1) {
    await page.getByRole('button', { name: 'Pular', exact: true }).click();
    await page.waitForTimeout(400);
  }
  await draft.fill('Comprar ração');
  await page.getByRole('button', { name: 'Gerenciar Plano' }).click();
  await draft.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Voltar', exact: true }).click();
  assert.equal(await draft.inputValue(), 'Comprar ração');
  await page.getByRole('button', { name: 'Gerenciar Plano' }).click();
  await page.getByRole('button', { name: 'Cancelar teste' }).click();
  await switchBeforeClick('Cancelar teste', 'changed-before-cancel');
  assert.equal(state, 'current');
  await page.getByRole('button', { name: 'Gerenciar Plano' }).click();
  await page.getByRole('button', { name: 'Cancelar teste' }).click();
  await page.getByRole('button', { name: 'Cancelar teste' }).click();
  await page.getByText(/Sua assinatura está inativa/).waitFor();
  assert.equal(state, 'inactive');
  const disconnect = page.getByRole('button', { name: 'Desconectar Gmail' });
  await disconnect.click();
  assert.equal(disconnected, 0);
  await disconnect.click();
  await disconnect.waitFor({ state: 'hidden' });
  assert.equal(disconnected, 1);
  // A new browser signup in B gets Pro before any Checkout; the account wins
  // over a conflicting device cookie after the first authenticated request.
  await page.evaluate(() => localStorage.clear());
  await page.context().clearCookies();
  variant = 'B';
  accountVariant = 'B';
  state = 'current';
  checkout = undefined;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(site + '/' + query);
  await checkSinglePlan('B', true);
  assert.deepEqual(await landingCopy(), originalCopy);
  await page.goto(site + '/precos');
  await checkSinglePlan('B', false);
  assert.equal(await page.getByText('Para sempre').count(), 0);
  await page.goto(app + href.pathname + href.search);
  await page.getByText(/a partir do cadastro, sem cartão/).waitFor();
  await page.locator('#account-email').fill('second@jarvi.test');
  await page.locator('#account-password').fill('Synthetic-test-435!z');
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL('**/verify-pending*');
  assert.equal(registration.email, 'second@jarvi.test');
  assert.equal(registration.offerVisit, id);
  await page.evaluate(() => localStorage.setItem('jarvi_token', 'second-account'));
  await page.context().clearCookies();
  await page.context().addCookies([{ name: 'jarvi_chatgpt_pro_v2', value: id + '.C.synthetic', url: app }]);
  await page.goto(app + '/tasks');
  await page.getByRole('button', { name: 'Gerenciar Plano' }).click();
  await page.getByText(/sem cobrança automática/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Cancelar teste' }).count(), 0);
  assert.equal(checkout, undefined);
  state = 'pending';
  await page.reload();
  await page.getByText('Seu teste do Pro terminou').waitFor();
  await page.getByRole('button', { name: 'Assinar no Stripe' }).click();
  await page.getByText(/Aguardando confirmação do pagamento/).waitFor();
  assert.deepEqual(checkout, quote);
  // A keeps its existing experience including the FAQ and free plan.
  accountVariant = 'A';
  rejectStatus = true;
  await page.goto(app + '/criar-conta');
  await page.waitForLoadState('networkidle');
  assert.equal(await page.getByText(/Seu teste do Pro terminou|O teste começa quando|Não foi possível confirmar os dados/).count(), 0);
  await page.getByRole('button', { name: 'Pular' }).first().waitFor();
  rejectStatus = false;
  state = 'current';
  await page.reload();
  await page.getByRole('button', { name: 'Pular' }).first().waitFor();
  await page.waitForLoadState('networkidle');
  const reloadA = page.waitForEvent('load');
  await page.evaluate(() => {
    localStorage.setItem('jarvi_token', 'changed-control');
    window.dispatchEvent(new CustomEvent('jarvi:subscription_required'));
  });
  await reloadA;
  await page.getByRole('button', { name: 'Pular' }).first().waitFor();
  assert.equal(await page.getByText('Seus 7 dias de Pro acabaram').count(), 0);
  onboarded = true;
  state = 'pending';
  await page.goto(app + '/tasks?plano=pro');
  // Ordinary accounts also subscribe on the page that refuses debit, never on a Payment Link.
  checkout = undefined;
  await page.getByRole('button', { name: 'Assinar o Pro' }).first().click();
  await page.getByText('Assinatura confirmada. O Pro é liberado em instantes.').waitFor();
  assert.deepEqual(checkout, { plan: 'annual' });
  assert.equal(checkoutToken, 'Bearer changed-control');
  const shot = async (name) => {
    if (process.env.SHOTS) await page.screenshot({ path: resolve(process.env.SHOTS, name + '.png') });
  };
  const openPayments = async () => {
    await page.goto(app + '/tasks');
    await page.locator('[class*=expandedPanel] button[aria-haspopup=menu]').first().click();
    await page.getByText('Minha Conta', { exact: true }).click();
    await page.getByRole('dialog').getByText('Pagamentos', { exact: true }).first().click();
  };
  const paying = { offerVariant: 'A', status: 'active', isActive: true, plan: 'pro', planType: 'monthly', currentPeriodEnd: '2027-01-24T12:00:00.000Z' };
  billing = paying;
  await openPayments();
  await page.getByRole('button', { name: 'Trocar cartão' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Assinar', exact: true }).count(), 0);
  await shot('pagamentos-ativo');
  await page.getByRole('button', { name: 'Trocar cartão' }).click();
  await page.getByText('Cartão recebido. Ele será usado nas próximas cobranças.').waitFor();
  await openPayments();
  await page.getByRole('button', { name: 'Gerenciar Plano' }).click();
  await page.getByRole('button', { name: 'Gerenciar Plano' }).waitFor({ state: 'hidden' });
  await openPayments();
  await page.getByRole('button', { name: 'Trocar de plano' }).click();
  await page.getByRole('button', { name: 'Trocar de plano' }).waitFor({ state: 'hidden' });
  assert.deepEqual(opened, ['card', 'portal', 'portalplan']);
  // A failed charge asks for another card. It never offers a second subscription.
  billing = { ...paying, status: 'past_due', isActive: false, plan: 'free' };
  await openPayments();
  await page.getByText(/a cobrança em aberto é paga na hora/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Assinar', exact: true }).count(), 0);
  await shot('pagamentos-pendente');
  await page.goto(app + '/tasks?plano=pro');
  await page.getByRole('dialog').getByRole('button', { name: 'Trocar cartão' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Assinar o Pro' }).count(), 0);
  if (process.env.SHOTS) await page.waitForTimeout(600); // Opening animation.
  await shot('upgrade-pendente');
  billing = undefined;
  // Only the reviewed annual quote can show the qualified grocery comparison.
  annual = 29880;
  for (variant of ['B', 'C']) {
    await page.context().clearCookies();
    await page.goto(site + '/' + query);
    for (const selector of ['#planos', 'main > header']) {
      if (selector !== '#planos') await page.goto(site + '/precos');
      const area = page.locator(selector);
      await area.getByText(/pode custar menos que uma caixa de bombons e um refrigerante de 2\sL/).waitFor();
      await area.getByText('O preço do conjunto varia por loja e promoção.').waitFor();
      const card = area.getByRole('article');
      assert.match(await card.innerText(), /24,90/);
      assert.match(await card.innerText(), /298,80 por ano/);
    }
    await page.getByRole('radio', { name: 'Mensal' }).click();
    await page.getByText('Cobrado todo mês').waitFor();
    assert.equal(await page.getByText(/caixa de bombons|preço do conjunto/).count(), 0);
    await page.getByRole('radio', { name: 'Anual' }).click();
    await page.getByText(/caixa de bombons/).waitFor();
  }

  variant = 'A';
  await page.context().clearCookies();
  await page.goto(site + '/' + query);
  assert.equal(await page.locator('#planos-title').innerText(), 'Seu ritmo, seu plano.');
  assert.equal(await page.locator('#planos article').count(), 2);
  await page.goto(site + '/precos');
  assert.equal(await page.locator('h1').innerText(), 'Seu ritmo, seu plano.');
  assert.equal(await page.getByText(/caixa de bombons/).count(), 0);
  await page.context().clearCookies();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.context().addCookies([{ name: 'jarvi_locale', value: 'en-US', url: site }]);
  await page.goto(site + '/' + query);
  assert.equal(new URL(page.url()).pathname, '/en');
  assert.equal(new URL(page.url()).searchParams.get('oppref'), 'synthetic-click');
  await page.getByText('Start for free').first().waitFor();
  assert.equal(await page.locator('#planos-title').innerText(), 'Your pace, your plan.');
  assert.equal(await page.locator('#planos article').count(), 2);
  await page.goto(site + '/en/pricing');
  assert.equal(await page.locator('h1').innerText(), 'Your pace, your plan.');
  assert.equal(await page.locator('header article').count(), 2);
  await page.getByText('How does the Free plan work?').waitFor();
  assert.deepEqual(errors, []);
  console.log('OK: organic, A/B/C, account over cookie, prices, cookie, UTM/oppref, signup, pending checkout, trial and cancellation');
} finally {
  await browser?.close();
  next.kill();
  api.close();
}
