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
// Other amounts, and reais on every page: Stripe without the prices in dollars.
const repricedApi = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ id: 'official:C', variant: 'C', currency: 'BRL', monthly: 3990, annual: 35880 }));
});
for (const server of [api, standardApi, repricedApi]) {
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
  const [site, offline, standard, repriced] = await Promise.all([
    startSite(39191, 'http://127.0.0.1:' + api.address().port),
    startSite(39192, 'http://127.0.0.1:9'), // Nothing listens here.
    startSite(39193, 'http://127.0.0.1:' + standardApi.address().port),
    startSite(39194, 'http://127.0.0.1:' + repricedApi.address().port),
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
  let checkouts = 0;
  let checkoutDown = false;
  let onboarded = null;
  let entryDown = false;
  const completions = [];
  let account = { offerState: 'pending', status: 'none' };
  const prices = [
    { plan: 'monthly', amount: 3490, currency: 'BRL', interval: 'month' },
    { plan: 'annual', amount: 29880, currency: 'BRL', interval: 'year' },
  ];
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if ([site, offline, standard, repriced].includes(url.origin) && !path.startsWith('/ingest')) return route.continue();
    if (path.startsWith('/api/')) {
      if (path === '/api/subscriptions/official-offer') {
        const en = url.searchParams.get('locale') === 'en-US';
        const quote = en ? { currency: 'USD', monthly: 600, annual: 4800 } : { currency: 'BRL', monthly: 3490, annual: 29880 };
        return official ? route.fulfill({ json: { ...quote, ...official } }) : route.fulfill({ status: 204 });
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
        checkouts++;
        if (checkoutDown) return route.fulfill({ status: 503, json: {} });
        checkout = req.postDataJSON();
        return route.fulfill({ json: { url: app + '/stripe-stand-in' } });
      }
      if (path === '/api/onboarding/complete') {
        completions.push(req.postDataJSON());
        if (entryDown) return route.fulfill({ status: 503, json: {} });
        onboarded = new Date().toISOString();
        return route.fulfill({ json: { onboardingCompletedAt: onboarded } });
      }
      const fixtures = {
        '/api/auth/profile': { id: 'synthetic', name: 'Ana', authProvider: 'email', hasOffer: true, locale: 'pt-BR', onboardingCompletedAt: onboarded },
        '/api/subscriptions/status': { offerVariant: 'C', trialEndsAt: null, isActive: false, ...account },
        '/api/subscriptions/prices': { currency: 'BRL', prices },
      };
      return route.fulfill({ json: fixtures[path] ?? [] });
    }
    if (url.origin !== app) return route.abort();
    if (path === '/stripe-stand-in') return route.fulfill({ contentType: 'text/html', body: '<h1>Stripe</h1>' });
    if (req.isNavigationRequest()) return route.fulfill({ path: resolve('packages/web/dist/index.html') });
    if (path.startsWith('/assets/')) return route.fulfill({ path: resolve('packages/web/dist' + path) });
    return route.abort();
  });

  async function checkCard(area) {
    const card = area.getByRole('article');
    await card.getByRole('heading', { name: 'Pro', exact: true }).waitFor();
    assert.equal(await card.count(), 1);
    const copy = (await card.innerText()).replace(/\s+/g, ' ');
    // Monthly is the default plan. The card also gives the annual rate and its total.
    assert.match(copy, /R\$ 34,90 ?\/mês Cobrado todo mês/);
    assert.match(copy, /Ou R\$ 24,90 por mês no anual \(R\$ 298,80 por ano\)/);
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

  const checkV3 = async () => {
    await page.getByText(/Cadastre seu cartão e teste por 7\s?dias sem\s?pagar\s?nada/).waitFor();
    assert.equal(await page.locator('#planos').count(), 0);
    assert.doesNotMatch(await page.locator('main').innerText(), /Começar grátis|Para sempre|Plano Grátis|sem cartão/i);
    assert.equal(await page.locator('meta[name="robots"]').count(), 0, 'the home page stays in search');
  };

  // Every origin sees the same offer: direct, an old experiment visit, any campaign.
  for (const [width, from] of [[390, '/'], [1280, '/?utm_source=chatgpt&utm_medium=cpc&utm_campaign=synthetic']]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 1280) await page.context().addCookies([{ name: COOKIE, value: visit + '.A.synthetic', url: site }]);
    // The home page is v3, whose copy says that the trial takes a card.
    await page.goto(site + from);
    await checkV3();
    await shot('home-v3-' + width);
    // The previous one keeps its own address and shows the same offer.
    await page.goto(site + from.replace('/', '/home-v2'));
    const card = await checkCard(page.locator('#planos'));
    await noFreePlan();
    await page.getByRole('link', { name: /Veja tudo o que vem no Pro/ }).waitFor();
    const footer = page.locator('section[aria-labelledby="cta-title"]');
    await footer.getByText(/Teste o Pro por 7 dias com cartão de crédito/).waitFor();
    await shot('home-planos-' + width, page.locator('#planos'));
    await shot('home-cta-' + width, footer);
    await card.waitFor();
    assert.ok(!(await page.context().cookies(site)).some(cookie => cookie.name === COOKIE), 'no experiment cookie');
    // The pricing page leads to the price on the home page, keeping the link's parameters.
    await page.goto(site + '/precos?utm_source=synthetic');
    await page.waitForURL(site + '/?utm_source=synthetic#v3-pricing');
    await page.locator('#v3-pricing').getByText('Esqueceu de cancelar? É só escrever que a gente devolve.').waitFor();
    await page.waitForFunction(() => Math.abs(document.querySelector('#v3-pricing').getBoundingClientRect().top) < 140);
  }
  assert.ok(paths.length > 0 && paths.every(path => path.startsWith('GET /api/subscriptions/official-offer')));
  assert.ok(paths.length <= 2, 'the quote is cached');
  for (const [from, to] of [['/precos', '/#v3-pricing'], ['/en/pricing', '/en#v3-pricing']]) {
    const response = await page.request.get(site + from, { maxRedirects: 0 });
    assert.equal(response.status(), 308);
    assert.equal(response.headers()['cache-control'], 'no-store');
    assert.equal(new URL(response.headers().location, site).href, site + to);
  }
  assert.doesNotMatch(await (await page.request.get(site + '/sitemap.xml')).text(), /precos|pricing/);

  // API down: same offer from the price table. API says Grátis/Pro: the standard site.
  await page.goto(offline + '/');
  await checkV3();
  await page.goto(offline + '/home-v2');
  await checkCard(page.locator('#planos'));
  await page.goto(standard + '/');
  await page.getByText('Começar grátis').first().waitFor();
  assert.equal(await page.getByText(/Cadastre seu cartão/).count(), 0, 'v3 is not the home page without the card offer');
  assert.equal(await page.locator('#planos article').count(), 2);
  await page.getByText(/Cobrado R\$\s298,80 por ano/).first().waitFor();
  await page.goto(standard + '/precos');
  await page.getByText('Para sempre').first().waitFor();
  await page.getByText('Como funciona o plano Grátis?').waitFor();
  assert.match(await page.locator('meta[name="robots"]').getAttribute('content'), /noindex/);
  assert.equal(await page.locator('link[rel="canonical"]').count(), 0);
  assert.equal(await page.getByRole('radio', { name: 'Anual' }).getAttribute('aria-checked'), 'true');

  // The new home page shows what Stripe charges today, in its currency.
  const plan = page.locator('#v3-pricing');
  const reads = async expected => {
    const copy = (await plan.innerText()).replace(/\s+/g, ' ');
    for (const text of expected) assert.ok(copy.includes(text), text + ' not in: ' + copy);
  };
  await page.goto(repriced + '/en');
  await reads(['Yearly, 25% off', 'R$29.90 /month', 'Billed yearly at R$358.80, or R$39.90 on the monthly plan.', 'R$29.90/month']);
  await plan.getByRole('button', { name: 'Monthly' }).click();
  await reads(['R$39.90 /month', 'On the yearly plan, it is R$29.90 a month.']);
  await page.goto(repriced + '/');
  await reads(['Anual, 25% a menos', 'R$ 29,90 /mês', 'Cobrança anual de R$ 358,80 ou R$ 39,90 no plano mensal.']);
  await page.goto(site + '/en');
  await reads(['Yearly, 33% off', '$4 /month', 'Billed yearly at $48, or $6 on the monthly plan.']);
  // With no answer, and at its own address, the published table.
  for (const address of [offline + '/', standard + '/v3']) {
    await page.goto(address);
    await reads(['Anual, 29% a menos', 'R$ 24,90 /mês', 'Cobrança anual de R$ 298,80 ou R$ 34,90 no plano mensal.']);
  }

  // The menu changes the language, on a computer and on a phone, at the top and after scrolling.
  for (const [width, path, other] of [[1280, '/', 'English'], [320, '/', 'English'], [390, '/en', 'Português'], [820, '/en', 'Português']]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(site + path);
    const link = page.locator('nav').getByRole('link', { name: other });
    const menu = page.getByRole('button', { name: /Abrir menu|Open menu/ });
    assert.equal(await menu.isVisible(), width <= 820);
    for (const top of [0, 900]) {
      await page.evaluate(y => scrollTo(0, y), top);
      await page.waitForTimeout(700);
      if (await menu.isVisible()) await menu.click();
      const box = await link.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y < 300, path + ' ' + width);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await link.click();
    await page.waitForURL(site + (path === '/' ? '/en' : '/'));
    // The choice stays for the next visit to the home page.
    await page.goto(site + '/');
    assert.equal(new URL(page.url()).pathname, path === '/' ? '/en' : '/');
    await page.context().clearCookies();
  }

  // Both pages have the same menu, on a computer and on a phone.
  for (const [width, menu] of [[1280, false], [390, true]]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of ['/', '/manifesto']) {
      await page.goto(site + path);
      const nav = page.locator('nav').first();
      if (menu) await nav.getByRole('button', { name: 'Abrir menu' }).click();
      for (const name of ['Preço', 'Entrar', 'Testar 7 dias grátis', 'English']) {
        await nav.getByRole('link', { name, exact: true }).filter({ visible: true }).first().waitFor();
      }
      assert.equal(await nav.getByRole('link', { name: /Manifesto|Login|Criar conta/ }).count(), 0, path);
    }
  }
  await page.goto(site + '/manifesto');
  await page.getByText('Anote suas tarefas em segundos, organize com calma. Teste 7 dias grátis.').waitFor();
  await page.getByRole('button', { name: 'Abrir menu' }).click();
  await page.locator('nav').getByRole('link', { name: 'Preço' }).click();
  await page.waitForURL(site + '/#v3-pricing');

  // The plan on screen goes with the links of the pricing section.
  for (const [button, value] of [['Mensal', 'monthly'], ['Anual, 29% a menos', 'annual']]) {
    await page.goto(site + '/');
    await plan.getByRole('button', { name: button }).click();
    const link = await plan.getByRole('link', { name: 'Testar 7 dias grátis' }).getAttribute('href');
    assert.equal(new URL(link).searchParams.get('plan'), value);
  }
  assert.equal(await plan.getByRole('link', { name: /Veja tudo/ }).count(), 0);
  // The refund has its own question, with the address to write to.
  await page.getByText('Esqueci de cancelar. E agora?').click();
  await page.getByRole('link', { name: 'hello@jarvi.life' }).first().waitFor();
  assert.equal(await page.getByRole('link', { name: 'hello@jarvi.life' }).first().getAttribute('href'), 'mailto:hello@jarvi.life');

  // The example is not the person's: with nothing written, the field asks for a task.
  await page.goto(site + '/');
  await page.getByRole('button', { name: 'Tirar da cabeça' }).click();
  await page.waitForFunction(() => document.activeElement?.id === 'v3-field');
  assert.equal(await page.getByRole('link', { name: 'Guardar na Jarvi' }).count(), 0);

  // What was written in the opening goes with the sign-up link, in the fragment only:
  // not in the address that servers and analytics read, and not with the sign-in link.
  // A poster adds its own task.
  const poster = 'Começar com a tarefa: Comprar ração';
  for (const [cta, tasks] of [['Guardar na Jarvi', ['Pagar a luz & água', 'Dentista']], ['Entrar', []],
    [poster, ['Pagar a luz & água', 'Dentista', 'Comprar ração']]]) {
    await page.goto(site + '/?utm_source=synthetic');
    for (const text of ['Pagar a luz & água', 'Dentista']) {
      await page.locator('#v3-field').fill(text);
      await page.locator('#v3-field').press('Enter');
    }
    const link = page.getByRole('link', { name: cta, exact: true }).first();
    assert.ok(!(await link.getAttribute('href')).includes('#'));
    // The app of the build is another address: a blank page stands in for it.
    const href = new URL(await link.getAttribute('href'));
    const blank = route => route.fulfill({ contentType: 'text/html', body: '' });
    await page.route(href.origin + '/**', blank);
    // The middle button opens the same address in a new tab.
    await page.context().route(href.origin + '/**', blank);
    const [tab] = await Promise.all([page.context().waitForEvent('page'), link.click({ button: 'middle' })]);
    await tab.waitForURL(target => target.origin === href.origin);
    assert.ok(!(await link.getAttribute('href')).includes('#'));
    await link.click();
    await page.waitForURL(target => target.origin === href.origin);
    assert.equal(tab.url(), page.url());
    await tab.close();
    await page.context().unroute(href.origin + '/**', blank);
    const url = new URL(page.url());
    assert.equal(url.pathname, href.pathname);
    await page.unroute(href.origin + '/**', blank);
    assert.equal(url.searchParams.get('utm_source'), 'synthetic');
    assert.doesNotMatch(url.search, /luz|Dentista/);
    assert.deepEqual(new URLSearchParams(url.hash.slice(1)).getAll('task'), tasks);
  }

  // Both home pages answer at their own addresses, out of search.
  for (const path of ['/v3', '/en/v3', '/home-v2', '/en/home-v2']) {
    const response = await page.goto(standard + path);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['x-robots-tag'], 'noindex, nofollow');
    assert.match(await page.locator('meta[name="robots"]').getAttribute('content'), /noindex/);
    assert.equal(await page.locator('link[rel="canonical"]').count(), 0);
  }

  // Sign-up opened directly, with no link or cookie from the site.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().clearCookies();
  const cardTerms = page.getByText(/teste de 7 dias exige cartão de crédito/);
  // The language can be changed on every account screen, on any window.
  const language = page.getByRole('button', { name: 'Português (Brasil)', exact: true });
  const checkLanguage = async () => {
    for (const viewport of [{ width: 1280, height: 640 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
      await page.setViewportSize(viewport);
      const box = await language.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height && box.x >= 0 && box.x + box.width <= viewport.width);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    // Going on accepts the Terms, one tap away.
    const accept = page.getByText('Ao continuar, você concorda com os Termos de Uso e com a Política de Privacidade.');
    const box = await accept.boundingBox();
    assert.ok(box && box.y + box.height <= 844);
    assert.equal(await accept.getByRole('link', { name: 'Termos de Uso' }).getAttribute('href'), 'https://jarvi.life/termos-de-uso');
    assert.equal(await accept.getByRole('link', { name: 'Política de Privacidade' }).getAttribute('href'), 'https://jarvi.life/politica-de-privacidade');
  };
  // Signing in is not buying: the terms wait until the API says there is no account.
  for (const path of ['/login', '/login/whatsapp']) {
    const quote = page.waitForResponse('**/official-offer*');
    await page.goto(app + path);
    await (await quote).finished();
    await checkLanguage();
    assert.equal(await cardTerms.count(), 0);
  }
  await page.locator('#whatsapp-phone').fill('11999990000');
  await page.locator('form button[type="submit"]').click();
  await page.locator('input[autocomplete="one-time-code"]').first().click();
  await page.keyboard.type('123456');
  await page.getByText(/Ainda não existe conta com esse acesso/).waitFor();
  await cardTerms.waitFor();
  assert.equal(whatsapp.offerVisit, undefined, 'terms that were not on screen');
  await shot('entrar-sem-conta-390');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.waitForFunction(() => localStorage.getItem('jarvi_token'));
  assert.deepEqual([whatsapp.offerVisit, whatsapp.code], ['official:C', '123456']);
  // A new account goes straight to Stripe, monthly when the site chose nothing.
  await page.waitForURL('**/stripe-stand-in');
  assert.deepEqual([checkout, checkouts], [prices[0], 1]);
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  // With an account, signing in never brings up the terms.
  newUser = false;
  await page.goto(app + '/login/whatsapp');
  await page.locator('#whatsapp-phone').fill('11999990000');
  await page.locator('form button[type="submit"]').click();
  await page.locator('input[autocomplete="one-time-code"]').first().click();
  await page.keyboard.type('123456');
  await page.waitForFunction(() => localStorage.getItem('jarvi_token'));
  assert.equal(whatsapp.offerVisit, undefined);
  await page.waitForURL('**/stripe-stand-in');
  newUser = true;
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });

  // The card terms are on the Stripe page that opens next, not on the form.
  const noTerms = async () => {
    await page.locator('#account-email').waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal(await page.getByText(/Oferta apenas do Pro|exige cartão de crédito|Depois do teste|requires a credit card/).count(), 0);
  };
  await page.goto(app + '/criar-conta');
  await noTerms();
  // The router takes this spelling of the address too.
  await page.goto(app + '/Criar-Conta/?plan=monthly#task=Regar+plantas');
  await page.getByText('“Regar plantas” está guardada.').waitFor();
  assert.ok(!page.url().includes('#'));
  await page.goto(app + '/criar-conta?plan=annual#task=Comprar+ra%C3%A7%C3%A3o');
  await page.getByText('“Comprar ração” está guardada.').waitFor();
  assert.ok(!page.url().includes('#'));
  assert.equal(await page.getByRole('link', { name: 'Jarvi – ir para o site' }).getAttribute('href'), 'https://jarvi.life/');
  await noTerms();
  await checkLanguage();
  await shot('criar-conta-390');
  // The choice changes the page right away and stays for the next visit.
  await language.click();
  await page.getByRole('option', { name: 'English (US)' }).click();
  await page.getByText('It will be on your list.').waitFor();
  await noTerms();
  assert.equal(await page.getByRole('link', { name: 'Terms of Use' }).getAttribute('href'), 'https://jarvi.life/en/terms');
  await page.goto(app + '/login');
  await page.getByRole('button', { name: 'English (US)', exact: true }).click();
  await page.getByRole('option', { name: 'Português (Brasil)' }).click();
  await page.goto(app + '/criar-conta');
  await noTerms();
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
  await noTerms();
  await submit('new@jarvi.test');
  await page.waitForURL('**/verify-pending*');
  assert.equal(registration.offerVisit, 'official:C');
  // Without the amounts on screen, the plan chosen on the site still gets to the plan screen.
  await page.evaluate(() => sessionStorage.clear());
  official = { id: 'official:C', variant: 'C', monthly: undefined, annual: undefined };
  await page.goto(app + '/criar-conta?plan=annual#task=Regar+plantas&task=Pagar+a+luz');
  await noTerms();
  await page.getByText('2 tarefas estão guardadas.').waitFor();
  await submit('plan@jarvi.test');
  await page.waitForURL('**/verify-pending*');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('jarvi:signup-plan')), 'annual');
  // The offer is turned on while the form is open: no account under another offer.
  official = null;
  await page.goto(app + '/criar-conta');
  await page.locator('#account-email').waitFor();
  await page.waitForLoadState('networkidle');
  official = { id: 'official:C', variant: 'C' };
  await submit('early@jarvi.test');
  await page.getByText(/A oferta mudou/).first().waitFor();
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
  await page.waitForURL('**/stripe-stand-in');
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
  await page.waitForURL('**/stripe-stand-in');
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

  // The whole way: sign-up with the annual plan and two tasks, Stripe, back, and the app with no questions.
  const signIn = (flags = {}) => page.evaluate(values => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('jarvi_token', 'local-test');
    for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value);
  }, flags);
  official = { id: 'official:C', variant: 'C' };
  await page.goto(app + '/criar-conta?plan=annual#task=Regar+plantas&task=Pagar+a+luz');
  await noTerms();
  await submit('whole@jarvi.test');
  await page.waitForURL('**/verify-pending*');
  await page.evaluate(() => localStorage.setItem('jarvi_token', 'local-test'));
  checkout = undefined;
  checkouts = 0;
  await page.goto(app + '/');
  await page.waitForURL('**/stripe-stand-in');
  assert.deepEqual([checkout, checkouts], [prices[1], 1]);
  assert.equal(completions.length, 0, 'nothing before the card');
  await page.goto(app + '/?checkout=success');
  await page.getByText('Liberando seu acesso à Jarvi…').waitFor();
  assert.equal(await page.getByRole('button').count(), 0);
  await shot('liberando-390');
  account = { offerState: 'current', status: 'trialing', isActive: true, trialEndsAt: new Date(Date.now() + 604800000).toISOString() };
  await page.waitForURL(app + '/');
  assert.equal(completions.length, 1);
  assert.equal(completions[0].interviewHidden, true);
  assert.deepEqual(completions[0].firstTasks, [{ title: 'Regar plantas' }, { title: 'Pagar a luz' }]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1200);
  assert.equal(await page.getByRole('button', { name: /^(Pular|Gerenciar Plano)$/ }).count(), 0);
  assert.equal(checkouts, 1);
  await shot('app-390');
  // The app does not open: the person who confirmed the card can still cancel.
  onboarded = null;
  entryDown = true;
  await page.goto(app + '/');
  await page.getByRole('alert').waitFor();
  await shot('falha-ao-entrar-390');
  await page.getByRole('button', { name: 'Gerenciar Plano' }).click();
  await page.getByRole('button', { name: 'Cancelar teste' }).waitFor();
  await page.getByRole('button', { name: 'Voltar', exact: true }).click();
  entryDown = false;
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  await page.getByText('Nenhuma tarefa', { exact: true }).waitFor();
  account = { offerState: 'pending', status: 'none' };
  onboarded = null;

  // Stripe does not answer: the plans, with the notice, and no second try by itself.
  checkoutDown = true;
  checkouts = 0;
  await signIn();
  await page.goto(app + '/');
  await page.getByRole('button', { name: 'Continuar no Stripe' }).first().waitFor();
  await page.getByRole('alert').waitFor();
  assert.equal(checkouts, 1);
  checkoutDown = false;
  // Gave up on the Stripe page: the plans, to choose, and not Stripe again.
  await signIn();
  await page.goto(app + '/');
  await page.waitForURL('**/stripe-stand-in');
  checkouts = 0;
  for (const address of ['/?checkout=cancel', '/']) {
    await page.goto(app + address);
    await page.getByRole('button', { name: 'Continuar no Stripe' }).first().waitFor();
  }
  await page.waitForTimeout(500);
  assert.equal(checkouts, 0);
  // The back button of the browser does not go to Stripe again either.
  await signIn();
  await page.goto(app + '/');
  await page.waitForURL('**/stripe-stand-in');
  await page.goBack();
  await page.getByRole('button', { name: 'Continuar no Stripe' }).first().waitFor();

  // Back from Stripe without the card: both periods, exact amounts, then Stripe.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(app + '/tasks');
    await page.getByText(/R\$\s34,90 por mês/).waitFor();
    await page.getByText(/R\$\s298,80 por ano/).waitFor();
    await page.getByText(/Equivale a R\$\s24,90 por mês/).waitFor();
    await page.getByText(/escreva para hello@jarvi\.life e devolvemos o valor/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot('checkout-' + width);
  }
  // The plan chosen on the site comes first; the other stays there to choose.
  const order = async () => (await page.locator('main').innerText()).match(/por (mês|ano)$/gm).slice(0, 2);
  await page.evaluate(() => sessionStorage.removeItem('jarvi:signup-plan'));
  await page.reload();
  await page.getByText(/R\$\s298,80 por ano/).waitFor();
  assert.deepEqual(await order(), ['por mês', 'por ano']);
  await page.evaluate(() => sessionStorage.setItem('jarvi:signup-plan', 'annual'));
  await page.reload();
  await page.getByText(/R\$\s298,80 por ano/).waitFor();
  assert.deepEqual(await order(), ['por ano', 'por mês']);
  await page.getByRole('button', { name: 'Continuar no Stripe' }).first().click();
  await page.waitForURL('**/stripe-stand-in');
  assert.deepEqual(checkout, prices[1]);
  // The confirmation takes too long: the plans and the notice come back.
  await page.goto(app + '/?checkout=success');
  await page.getByText(/Aguardando confirmação/).waitFor({ timeout: 30000 });
  await page.evaluate(() => sessionStorage.removeItem('jarvi:signup-plan'));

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
  await page.waitForURL('**/stripe-stand-in');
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
  repricedApi.close();
}
