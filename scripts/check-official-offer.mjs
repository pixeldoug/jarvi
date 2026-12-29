// Run from repo root after both builds, like check-chatgpt-offer.mjs. Checks the
// site and the sign-up when JARVI_OFFICIAL_OFFER is set: one offer for everyone.
// Next and the API fixture use loopback only; other browser requests are fulfilled or aborted.
// SHOTS=<folder> also saves screenshots.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const COOKIE = 'jarvi_chatgpt_pro_v2';
const visit = '00000000-aaaa-4444-bbbb-000000000000';
const paths = [];
const api = createServer((req, res) => {
  paths.push(req.method + ' ' + req.url);
  const english = req.url.includes('en-US');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ id: 'official:C', variant: 'C',
    ...(english ? { currency: 'USD', monthly: 600, annual: 4800 } : { currency: 'BRL', monthly: 3490, annual: 29880 }) }));
});
const standardApi = createServer((_req, res) => res.writeHead(204).end());
for (const server of [api, standardApi]) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}

const children = [];
async function startSite(port, origin) {
  const child = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'start', '-H', 'localhost', '-p', String(port)], {
    cwd: resolve('packages/marketing'), stdio: ['ignore', 'pipe', 'pipe'],
    // The experiment is left on, to prove that the official offer replaces it.
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', JARVI_OFFICIAL_OFFER: 'C', JARVI_CHATGPT_OFFER_V2: 'running',
      JARVI_CHATGPT_PROXY_KEY: 'local-only', JARVI_CHATGPT_API_ORIGIN: origin },
  });
  children.push(child);
  await new Promise((done, reject) => {
    child.stdout.on('data', chunk => { if (String(chunk).includes('Ready')) done(); });
    child.once('exit', () => reject(new Error('Next stopped')));
  });
  return 'http://localhost:' + port;
}

const app = 'http://localhost:39198';
let browser;
try {
  const [site, offline, standard] = await Promise.all([
    startSite(39191, 'http://127.0.0.1:' + api.address().port),
    startSite(39192, 'http://127.0.0.1:9'), // Nothing listens here.
    startSite(39193, 'http://127.0.0.1:' + standardApi.address().port),
  ]);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', socket => socket.close());
  const shot = async (name, target = page, options = {}) => {
    if (process.env.SHOTS) await target.screenshot({ path: join(process.env.SHOTS, name + '.png'), ...options });
  };

  let official = { id: 'official:C', variant: 'C' };
  let registration;
  let whatsapp;
  let newUser = true;
  // Like the API: new accounts need the terms of today, and none when there are none.
  const refused = body => newUser && (official ? body.offerVisit !== official.id : !!body.offerVisit);
  const changed = { status: 409, json: { code: 'OFFER_CHANGED', error: 'A oferta mudou. Confira as condições e tente de novo.' } };
  let checkout;
  let account = { offerState: 'pending', status: 'none' };
  const prices = [
    { plan: 'monthly', amount: 3490, currency: 'BRL', interval: 'month' },
    { plan: 'annual', amount: 29880, currency: 'BRL', interval: 'year' },
  ];
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if ([site, offline, standard].includes(url.origin) && !path.startsWith('/ingest')) return route.continue();
    if (path.startsWith('/api/')) {
      if (path === '/api/subscriptions/official-offer') {
        return official ? route.fulfill({ json: official }) : route.fulfill({ status: 204 });
      }
      if (path === '/api/auth/register') {
        registration = req.postDataJSON();
        return route.fulfill(refused(registration) ? changed : { json: { pendingVerification: true } });
      }
      if (path === '/api/onboarding/whatsapp/request') return route.fulfill({ json: { success: true } });
      if (path === '/api/onboarding/whatsapp/verify') {
        whatsapp = req.postDataJSON();
        return route.fulfill(refused(whatsapp) ? changed
          : { json: { token: 'local-test', isNewUser: newUser, user: { id: 'synthetic', name: 'Ana', authProvider: 'whatsapp', hasOffer: true, locale: 'pt-BR' } } });
      }
      if (path === '/api/subscriptions/checkout') {
        checkout = req.postDataJSON();
        return route.fulfill({ json: { url: app + '/?checkout=success' } });
      }
      const fixtures = {
        '/api/auth/profile': { id: 'synthetic', name: 'Ana', authProvider: 'email', hasOffer: true, locale: 'pt-BR', onboardingCompletedAt: null },
        '/api/subscriptions/status': { offerVariant: 'C', trialEndsAt: null, isActive: false, ...account },
        '/api/subscriptions/prices': { currency: 'BRL', prices },
      };
      return route.fulfill({ json: fixtures[path] ?? [] });
    }
    if (url.origin !== app) return route.abort();
    if (req.isNavigationRequest()) return route.fulfill({ path: resolve('packages/web/dist/index.html') });
    if (path.startsWith('/assets/')) return route.fulfill({ path: resolve('packages/web/dist' + path) });
    return route.abort();
  });

  async function checkCard(area, { home }) {
    const card = area.getByRole('article');
    await card.getByRole('heading', { name: 'Pro', exact: true }).waitFor();
    assert.equal(await card.count(), 1);
    const copy = (await card.innerText()).replace(/\s+/g, ' ');
    // Monthly is the default plan. The home card also gives the annual rate and its total.
    assert.match(copy, /R\$ 34,90 ?\/mês Cobrado todo mês/);
    if (home) assert.match(copy, /Ou R\$ 24,90 por mês no anual \(R\$ 298,80 por ano\)/);
    assert.match(copy, /Cartão de crédito obrigatório/);
    assert.match(copy, /7 dias grátis ao confirmar o cartão/);
    assert.match(copy, /Cobrança e renovação automáticas após o teste/);
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth));
    return card;
  }
  const noFreePlan = async () => {
    const text = await page.locator('main').innerText();
    assert.doesNotMatch(text, /Começar grátis|Para sempre|Plano Grátis|de graça|sem pagar|Baixar na App Store/i);
  };

  // Every origin sees the same offer: direct, an old experiment visit, any campaign.
  for (const [width, from] of [[390, '/'], [1280, '/?utm_source=chatgpt&utm_medium=cpc&utm_campaign=synthetic']]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 1280) await page.context().addCookies([{ name: COOKIE, value: visit + '.A.synthetic', url: site }]);
    await page.goto(site + from);
    const card = await checkCard(page.locator('#planos'), { home: true });
    await noFreePlan();
    await page.getByRole('link', { name: /Veja tudo o que vem no Pro/ }).waitFor();
    const footer = page.locator('section[aria-labelledby="cta-title"]');
    await footer.getByText(/Teste o Pro por 7 dias com cartão de crédito/).waitFor();
    await shot('home-planos-' + width, page.locator('#planos'));
    await shot('home-cta-' + width, footer);
    await card.waitFor();
    assert.ok(!(await page.context().cookies(site)).some(cookie => cookie.name === COOKIE), 'no experiment cookie');
    await page.goto(site + '/precos');
    const header = page.locator('main > header');
    await checkCard(header, { home: false });
    await noFreePlan();
    assert.deepEqual(await header.getByRole('radio').allInnerTexts(), ['Mensal', 'Anual']);
    assert.equal(await page.getByRole('radio', { name: 'Mensal' }).getAttribute('aria-checked'), 'true');
    await shot('precos-mensal-' + width, page, { fullPage: true });
    await page.getByRole('radio', { name: 'Anual' }).click();
    await header.getByText(/Cobrado R\$\s298,80 por ano/).waitFor();
    assert.match(await header.getByRole('article').innerText(), /R\$\s24,90/);
    assert.match(await page.locator('meta[name="description"]').getAttribute('content'), /7 dias com cartão de crédito/);
    await shot('precos-anual-' + width, header);
  }
  assert.ok(paths.length > 0 && paths.every(path => path.startsWith('GET /api/subscriptions/official-offer')));
  assert.ok(paths.length <= 2, 'the quote is cached');
  await page.goto(site + '/en/pricing');
  await page.getByText('Billed monthly').waitFor();
  await page.getByRole('radio', { name: 'Yearly' }).click();
  await page.getByText('$48 per year').first().waitFor();
  await page.getByText('Credit card required').waitFor();

  // API down: same offer from the price table. API says Grátis/Pro: the standard site.
  await page.goto(offline + '/');
  await checkCard(page.locator('#planos'), { home: true });
  await page.goto(standard + '/');
  await page.getByText('Começar grátis').first().waitFor();
  assert.equal(await page.locator('#planos article').count(), 2);
  await page.getByText(/Cobrado R\$\s298,80 por ano/).first().waitFor();
  await page.goto(standard + '/precos');
  await page.getByText('Para sempre').first().waitFor();
  await page.getByText('Como funciona o plano Grátis?').waitFor();
  assert.equal(await page.getByRole('radio', { name: 'Anual' }).getAttribute('aria-checked'), 'true');

  // Sign-up opened directly, with no link or cookie from the site.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().clearCookies();
  for (const path of ['/login', '/login/whatsapp']) {
    await page.goto(app + path);
    await page.getByText('Para contas novas').waitFor();
    await page.getByText(/teste de 7 dias exige cartão de crédito/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.goto(app + '/criar-conta');
  await page.getByText(/teste de 7 dias exige cartão de crédito/).waitFor();
  await shot('criar-conta-390');
  const submit = async email => {
    await page.locator('#account-email').fill(email);
    await page.locator('#account-password').fill('Synthetic-test-435!z');
    await page.locator('form button[type="submit"]').click();
  };
  // The offer is swapped while the form is open: the person sees the new terms first.
  official = { id: 'official:B', variant: 'B' };
  await submit('swap@jarvi.test');
  await page.getByText(/A oferta mudou/).first().waitFor();
  assert.equal(registration.offerVisit, 'official:C');
  await page.getByText(/sem cartão e sem cobrança automática/).waitFor();
  official = { id: 'official:C', variant: 'C' };
  await page.reload();
  await page.getByText(/teste de 7 dias exige cartão de crédito/).waitFor();
  await submit('new@jarvi.test');
  await page.waitForURL('**/verify-pending*');
  assert.equal(registration.offerVisit, 'official:C');
  // The offer is turned on while the form is open: no account before the terms show.
  official = null;
  await page.goto(app + '/criar-conta');
  await page.locator('#account-email').waitFor();
  await page.waitForLoadState('networkidle');
  official = { id: 'official:C', variant: 'C' };
  await submit('early@jarvi.test');
  await page.getByText(/teste de 7 dias exige cartão de crédito/).waitFor();
  assert.equal(registration.offerVisit, undefined);
  await submit('early@jarvi.test');
  await page.waitForURL('**/verify-pending*');
  assert.equal(registration.offerVisit, 'official:C');
  // Same on WhatsApp, where the code on screen goes again without asking for another.
  official = null;
  await page.goto(app + '/login/whatsapp');
  await page.locator('#whatsapp-phone').fill('11999990000');
  await page.waitForLoadState('networkidle');
  await page.locator('form button[type="submit"]').click();
  const digit = page.locator('input[autocomplete="one-time-code"]').first();
  await digit.waitFor();
  official = { id: 'official:C', variant: 'C' };
  await digit.click();
  await page.keyboard.type('123456');
  await page.getByText(/teste de 7 dias exige cartão de crédito/).waitFor();
  assert.equal(whatsapp.offerVisit, undefined);
  await shot('whatsapp-condicoes-390');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.waitForFunction(() => localStorage.getItem('jarvi_token'));
  assert.deepEqual([whatsapp.offerVisit, whatsapp.code], ['official:C', '123456']);
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  // Someone who already has an account signs in even if the visit was used in another tab.
  official = null;
  newUser = false;
  await page.context().addCookies([{ name: COOKIE, value: visit + '.C.synthetic', url: app }]);
  await page.goto(app + '/login/whatsapp?utm_source=chatgpt&utm_medium=cpc&utm_campaign=synthetic');
  await page.getByText(/teste de 7 dias exige cartão de crédito/).waitFor();
  await page.locator('#whatsapp-phone').fill('11999990000');
  await page.locator('form button[type="submit"]').click();
  await digit.waitFor();
  await page.context().addCookies([{ name: COOKIE, value: visit + '.paused', url: app }]);
  await digit.click();
  await page.keyboard.type('123456');
  await page.waitForFunction(() => localStorage.getItem('jarvi_token'));
  assert.equal(whatsapp.offerVisit, visit, 'the terms on screen');
  newUser = true;
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.context().clearCookies();
  // Grátis/Pro again: no card terms on the form.
  await page.goto(app + '/criar-conta');
  await page.locator('#account-email').waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(await page.getByText(/exige cartão de crédito/).count(), 0);
  await submit('standard@jarvi.test');
  await page.waitForURL('**/verify-pending*');
  assert.equal(registration.offerVisit, undefined);

  // Signed in, before the card: both periods, exact amounts, then Stripe.
  await page.evaluate(() => localStorage.setItem('jarvi_token', 'local-test'));
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(app + '/tasks');
    await page.getByText(/R\$\s34,90 por mês/).waitFor();
    await page.getByText(/R\$\s298,80 por ano/).waitFor();
    await page.getByText(/Equivale a R\$\s24,90 por mês/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot('checkout-' + width);
  }
  await page.getByRole('button', { name: 'Continuar no Stripe' }).nth(1).click();
  await page.getByText(/Aguardando confirmação/).waitFor();
  assert.deepEqual(checkout, prices[1]);

  // The trial ends for this clock before the server's: the app asks again until it closes.
  account = { offerState: 'current', status: 'trialing', isActive: true, trialEndsAt: new Date(Date.now() + 2500).toISOString() };
  let asked = 0;
  const count = req => { if (req.url().endsWith('/api/subscriptions/status')) asked++; };
  await page.goto(app + '/tasks');
  await page.getByText(/Continuar no Stripe|Assinar no Stripe/).first().waitFor({ state: 'detached' });
  page.on('request', count);
  while (asked < 2) await page.waitForRequest('**/api/subscriptions/status', { timeout: 12000 });
  account = { offerState: 'inactive', status: 'none', canResubscribe: true };
  await page.getByRole('heading', { name: 'Assine o Pro de novo' }).waitFor({ timeout: 12000 });
  page.off('request', count);

  // Canceled: the same account can subscribe again, told that it pays today.
  account = { offerState: 'inactive', status: 'canceled', canResubscribe: true };
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(app + '/tasks');
    await page.getByRole('heading', { name: 'Assine o Pro de novo' }).waitFor();
    await page.getByText(/Seu teste grátis já foi usado.*você paga hoje.*Aceitamos somente cartão de crédito/).waitFor();
    await page.getByText(/R\$\s298,80 por ano/).waitFor();
    await page.getByRole('button', { name: 'Ver cobranças no Stripe' }).waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /7 dias|não há cobrança/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot('voltar-' + width, page, { fullPage: true });
  }
  checkout = undefined;
  await page.getByRole('button', { name: 'Assinar no Stripe' }).first().click();
  await page.getByText(/Aguardando confirmação do pagamento/).waitFor();
  assert.deepEqual(checkout, prices[0]);
  // An unpaid subscription is only settled in the Portal.
  account = { offerState: 'inactive', status: 'past_due' };
  await page.goto(app + '/tasks');
  await page.getByText('Sua assinatura está inativa. Consulte os detalhes no Stripe.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Assinar no Stripe' }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('OK: one official offer on every path, prices, outage, swap, direct sign-up, checkout and coming back');
} finally {
  await browser?.close();
  for (const child of children) child.kill();
  api.close();
  standardApi.close();
}
