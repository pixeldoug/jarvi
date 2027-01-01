import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { it } from 'node:test';
import type { Request, Response } from 'express';
import Stripe from 'stripe';
import { initializeDatabase, getDatabase } from '../database';
import { accountOffer, checkoutEnabled, visitForSubscription, enrolling, expose, officialVariant } from './chatgptOffer';

const day = 86400_000;
const browser = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1';
const iphoneApp = 'Jarvi/12 CFNetwork/3860.100.1 Darwin/25.0.0';

it('gives every new web account the official offer, with no draw, and can be swapped', async (t) => {
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', JWT_SECRET: 'local-synthetic',
    JARVI_EMIT_EXTERNAL_INTEGRATIONS: 'false', RESEND_API_KEY: 're_local', GOOGLE_CLIENT_ID: 'local',
    STRIPE_WEBHOOK_SECRET: 'whsec_local', STRIPE_SECRET_KEY: 'sk_test_local',
    STRIPE_PRICE_ID: 'price_month,price_old', STRIPE_PRICE_ID_ANNUAL: 'price_year',
    APP_URL: 'https://app.jarvi.test', JARVI_CHATGPT_TERMS_V2_APPROVED: 'true',
    JARVI_CHATGPT_CREDIT_ONLY_VERIFIED: 'true',
    // Everything the experiment needs, to prove the official offer turns it off.
    JARVI_CHATGPT_OFFER_V2: 'running', JARVI_CHATGPT_CAMPAIGN: 'synthetic', JARVI_CHATGPT_PROXY_KEY: 'local-test',
  });
  delete process.env.OPENAI_API_KEY;
  delete process.env.JARVI_OFFICIAL_OFFER;
  await initializeDatabase();
  const db = getDatabase();
  t.after(() => db.close());
  t.mock.method(console, 'error', () => {});

  const click = { source: 'chatgpt', medium: 'cpc', campaign: 'synthetic' };
  assert.equal(officialVariant(), undefined);
  assert.equal(enrolling(), true);
  const drawn = (await expose(click))!;
  process.env.JARVI_OFFICIAL_OFFER = 'C';
  assert.equal(officialVariant(), 'C');
  assert.equal(enrolling(), false);
  assert.equal(await expose(click), undefined);
  assert.equal(await expose({ ...click, visit: drawn.id }), undefined);
  // The launch locks still apply: without them nobody is sent to a closed checkout.
  for (const name of ['JARVI_CHATGPT_TERMS_V2_APPROVED', 'JARVI_CHATGPT_CREDIT_ONLY_VERIFIED', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_ID_ANNUAL', 'APP_URL']) {
    const value = process.env[name];
    delete process.env[name];
    assert.equal(officialVariant(), undefined, name);
    assert.equal(enrolling(), false, name);
    process.env[name] = value;
  }
  for (const value of ['', 'D', 'c']) {
    process.env.JARVI_OFFICIAL_OFFER = value;
    assert.equal(officialVariant(), undefined);
  }
  process.env.JARVI_OFFICIAL_OFFER = 'C';
  delete process.env.JARVI_CHATGPT_OFFER_V2; // Not needed by the official offer.
  assert.equal(officialVariant(), 'C');

  const sdk = new Stripe('sk_test_local');
  let pricesDown = false;
  t.mock.method(Object.getPrototypeOf(sdk.prices), 'retrieve', async (id: string) => {
    if (pricesDown) throw new Error('synthetic outage');
    return {
      id, currency: 'brl', active: true, unit_amount: id === 'price_month' ? 3490 : 29880,
      recurring: { interval: id === 'price_month' ? 'month' : 'year', interval_count: 1, usage_type: 'licensed' },
    };
  });
  let request!: Stripe.Checkout.SessionCreateParams;
  let options: Stripe.RequestOptions | undefined;
  let sessions = 0;
  const create = t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'create', async (params: Stripe.Checkout.SessionCreateParams, opts?: Stripe.RequestOptions) => {
    request = params;
    options = opts;
    return { id: 'cs_' + ++sessions, url: 'https://example.test/checkout' };
  });
  // Stripe itself refuses debit and prepaid, on the first purchase and on the way back.
  const creditOnly = () => {
    assert.deepEqual(request.payment_method_options, { card: { restrictions: { funding_types_blocked: ['debit', 'prepaid'] } } });
    assert.deepEqual(request.wallet_options, { link: { display: 'never' } });
    assert.equal(options?.apiVersion, '2026-08-26.dahlia');
  };
  let current: Record<string, unknown> = {};
  t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'retrieve', async () => current);
  const canceled = t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'cancel', async (id: string) => ({ id, status: 'canceled' }));
  let lastSession: Record<string, unknown> = {};
  t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'retrieve', async () => lastSession);
  const expired = t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'expire', async () => ({}));
  t.mock.method(await import('./emailService'), 'sendVerificationEmail', async () => {});
  const meta = t.mock.method(await import('./metaCapiService'), 'sendMetaEvent', async () => true);
  const openAiTrial = t.mock.method(await import('./openaiCapiService'), 'sendOpenAiTrialStarted', async () => true);
  const slackTrial = t.mock.method(await import('./slackApprovalService'), 'postTrialStartedNotification', async () => { throw new Error('slack down'); });
  const captured = t.mock.method(await import('./posthogService'), 'captureServer', () => {});
  t.mock.method(await import('./openaiCapiService'), 'sendOpenAiRegistrationCompleted', async () => {});
  t.mock.method(await import('../controllers/earlyAccessController'), 'notifyNewAccountCreated', async () => {});
  t.mock.method(await import('./agent/core/memory'), 'triggerMemoryReconciliation', () => {});
  t.mock.method(await import('./whatsappService'), 'sendOnboardingWelcomeTemplate', async () => {});
  const { register, googleAuth, sessionUser } = await import('../controllers/authController');
  const { verifyOnboardingWhatsapp } = await import('../controllers/onboardingController');
  const { authenticateToken, generateToken } = await import('../middleware/auth');
  const { cancelSubscription, cancelSubscriptionForDeletion, createCheckoutSession, createPortalSession } = await import('./stripeService');
  const { createCheckoutReference } = await import('./checkoutReference');
  const { isProUser } = await import('./planService');
  const { default: routes } = await import('../routes/subscriptionRoutes');
  const { default: webhook } = await import('../routes/webhookRoutes');

  // Public quote for the site and the sign-up forms.
  const publicOffer = (locale = 'pt-BR') => new Promise<unknown>((resolve, reject) => {
    const req = { method: 'GET', url: '/official-offer', query: { locale }, headers: {} } as unknown as Request;
    const res = { setHeader() {}, sendStatus: resolve, json: resolve } as unknown as Response;
    routes(req, res, reject);
  });
  pricesDown = true;
  assert.deepEqual(await publicOffer(), { id: 'official:C', variant: 'C', currency: undefined, monthly: undefined, annual: undefined });
  pricesDown = false;
  assert.deepEqual(await publicOffer(), { id: 'official:C', variant: 'C', currency: 'BRL', monthly: 3490, annual: 29880 });

  async function signup(email: string, extra: Record<string, unknown> = {}, status = 201, userAgent = browser) {
    let result = 0;
    const res = { status(code: number) { result = code; return this; }, json() {} };
    await register({
      headers: { 'user-agent': userAgent }, locale: 'pt-BR',
      body: { email, password: 'Isolated-Signup-342!z', ...extra },
    } as unknown as Request, res as unknown as Response);
    assert.equal(result, status, email);
    return db.get('SELECT * FROM users WHERE email = ?', [email]);
  }
  const access = (row: { id: string; email: string; name: string }, path = '/tasks') => new Promise<number>((resolve, reject) => {
    const req = { headers: { authorization: 'Bearer ' + generateToken(row) }, localeSource: 'header',
      locale: 'pt-BR', baseUrl: '/api', path, method: 'GET' } as unknown as Request;
    const res = { status(code: number) { resolve(code); return this; }, json() {} };
    authenticateToken(req, res as unknown as Response, err => err ? reject(err) : resolve(200));
  });

  // Any origin gets it, once the form showed the terms: direct or another campaign.
  const terms = { offerVisit: 'official:C' };
  const direct = await signup('direct@jarvi.test', terms);
  const other = await signup('other@jarvi.test', { ...terms, utmSource: 'instagram', utmMedium: 'paid', utmCampaign: 'stories' });
  const named = await signup('named@jarvi.test', terms);
  for (const row of [direct, other, named]) {
    assert.equal(row.subscription_status, 'none');
    assert.equal(row.trial_ends_at, null);
    assert.equal((await accountOffer(row.id))?.variant, 'C');
    assert.equal(await isProUser(row.id), false);
    assert.equal('hasOffer' in await sessionUser(row), true);
    assert.equal(await access(row), 403);
    assert.equal(await access(row, '/subscriptions/checkout'), 200);
    assert.equal(await access(row, '/subscriptions/card'), 200);
    assert.equal(await access(row, '/subscriptions/extend-trial'), 403);
  }
  assert.equal((await db.get("SELECT COUNT(DISTINCT offer_v2_visit_id) AS n FROM users")).n, 3);
  // Terms the person did not see never open an account.
  assert.equal(await signup('open-before-the-offer@jarvi.test', {}, 409), undefined);
  assert.equal(await signup('stale-b@jarvi.test', { offerVisit: 'official:B' }, 409), undefined);
  assert.equal(await signup('stale-visit@jarvi.test', { offerVisit: drawn.id }, 409), undefined);
  assert.equal(await signup('forged@jarvi.test', { offerVisit: randomUUID() }, 409), undefined);
  // The apps have no way to add a card.
  for (const [email, ua] of [['iphone@jarvi.test', iphoneApp], ['android@jarvi.test', 'okhttp/4.12.0']]) {
    const native = await signup(email, {}, 201, ua);
    assert.equal(native.offer_v2_visit_id, null);
    assert.equal(native.subscription_status, 'trialing');
    assert.equal(await access(native), 200);
  }

  const { OAuth2Client } = await import('google-auth-library');
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
    getPayload: () => ({ email: 'google@jarvi.test', email_verified: true, name: 'Teste' }),
  }));
  const reply = () => {
    const result = { status: 200, code: undefined as string | undefined };
    const res = { status(code: number) { result.status = code; return this; }, json(body: { code?: string }) { result.code = body.code; } };
    return { result, res: res as unknown as Response };
  };
  const google = async (extra: Record<string, unknown> = {}) => {
    const { result, res } = reply();
    await googleAuth({ headers: { 'user-agent': browser }, body: { idToken: 'local', ...extra } } as unknown as Request, res);
    return result;
  };
  assert.deepEqual(await google(), { status: 409, code: 'OFFER_CHANGED' });
  assert.equal(await db.get("SELECT id FROM users WHERE email = 'google@jarvi.test'"), undefined);
  await google(terms);
  const provider = await db.get("SELECT * FROM users WHERE email = 'google@jarvi.test'");
  assert.equal((await accountOffer(provider.id))?.variant, 'C');
  assert.equal((await google()).status, 200); // Signing in again asks and changes nothing.
  assert.equal((await db.get("SELECT offer_v2_visit_id AS id FROM users WHERE email = 'google@jarvi.test'")).id, provider.offer_v2_visit_id);
  const phone = '+15550108888';
  const now = new Date().toISOString();
  const sendCode = () => db.run(`INSERT INTO onboarding_whatsapp_otps
    (phone, code, expires_at, attempt_count, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)`,
    [phone, '123456', new Date(Date.now() + 60000).toISOString(), now, now]);
  const whatsapp = async (extra: Record<string, unknown> = {}) => {
    const { result, res } = reply();
    await verifyOnboardingWhatsapp({ body: { phone, code: '123456', ...extra }, headers: { 'user-agent': browser } } as unknown as Request, res);
    return result;
  };
  await sendCode();
  // Refused for the terms, not for the code: the same code works after confirming.
  assert.deepEqual(await whatsapp({ offerVisit: 'official:B' }), { status: 409, code: 'OFFER_CHANGED' });
  assert.deepEqual(await whatsapp(), { status: 409, code: 'OFFER_CHANGED' });
  assert.equal(await db.get('SELECT id FROM users WHERE whatsapp_phone = ?', [phone]), undefined);
  assert.equal((await whatsapp(terms)).status, 200);
  // Used once, for the new account and for the next sign-in.
  assert.deepEqual(await whatsapp(terms), { status: 400, code: 'CODE_NOT_FOUND' });
  await sendCode();
  assert.equal((await whatsapp()).status, 200);
  assert.equal((await whatsapp()).code, 'CODE_NOT_FOUND');
  const wa = await db.get('SELECT * FROM users WHERE whatsapp_phone = ?', [phone]);
  assert.equal((await accountOffer(wa.id))?.variant, 'C');
  assert.equal(await access(wa), 403);

  // Both billing periods: card required, 7 days, nothing due today.
  const checkout = (row: { id: string }, plan: 'monthly' | 'annual', amount: number) => createCheckoutSession({
    userId: row.id, plan, uiLocale: 'pt-BR', clientReferenceId: createCheckoutReference(row.id),
    quote: { amount, currency: 'BRL' }, userAgent: browser, successUrl: 'https://app.jarvi.test/', cancelUrl: 'https://app.jarvi.test/',
  });
  await assert.rejects(checkout(direct, 'monthly', 2490));
  for (const [row, plan, amount, price] of [[other, 'annual', 29880, 'price_year'], [direct, 'monthly', 3490, 'price_month']] as const) {
    await checkout(row, plan, amount);
    assert.equal(request.line_items?.[0].price, price);
    assert.equal(request.currency, 'brl');
    assert.deepEqual(request.payment_method_types, ['card']);
    assert.equal(request.payment_method_collection, 'always');
    creditOnly();
    assert.equal(request.subscription_data?.trial_period_days, 7);
  }
  const stamp = Math.ceil(Date.now() / 1000);
  const session = { ...request, id: 'cs_' + sessions, created: stamp, status: 'complete', amount_total: 0, customer: 'cus_1', subscription: 'sub_1' };
  current = {
    id: 'sub_1', customer: 'cus_1', status: 'trialing', metadata: request.metadata, trial_start: stamp, trial_end: stamp + 7 * 86400,
    items: { data: [{ price: { id: 'price_month' } }] }, default_payment_method: { type: 'card', card: { funding: 'credit' } },
  };
  const deliver = (id: string, type: string, object: Record<string, unknown>) => {
    const body = JSON.stringify({ id, type, created: stamp, object: 'event', data: { object } });
    const mac = createHmac('sha256', 'whsec_local').update(stamp + '.' + body).digest('hex');
    const req = { method: 'POST', url: '/stripe', body: Buffer.from(body),
      headers: { 'stripe-signature': 't=' + stamp + ',v1=' + mac } } as unknown as Request;
    return new Promise<number>((resolve, reject) => {
      let status = 200;
      const res = { status(code: number) { status = code; return this; }, json() { resolve(status); } };
      webhook(req, res as unknown as Response, reject);
    });
  };
  assert.equal(await deliver('evt_1', 'checkout.session.completed', session), 200);
  assert.equal(await access(direct), 200);
  assert.equal(await isProUser(direct.id), true);
  // One conversion per account, sent to everyone even when Slack is down.
  const reported = async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
    return {
      meta: meta.mock.calls.map(call => (call.arguments as unknown as [Record<string, any>])[0]).filter(event => event.eventName === 'StartTrial'),
      openAi: openAiTrial.mock.calls.map(call => (call.arguments as unknown as [Record<string, any>])[0]),
      slack: slackTrial.mock.calls.map(call => (call.arguments as unknown as [Record<string, any>])[0]),
      posthog: captured.mock.calls.map(call => call.arguments as unknown as [string, string, Record<string, any>]).filter(([, name]) => name === 'trial_started'),
    };
  };
  let seen = await reported();
  assert.deepEqual([seen.meta.length, seen.openAi.length, seen.slack.length, seen.posthog.length], [1, 1, 1, 1]);
  assert.equal(seen.meta[0].eventId, 'trial_' + direct.id);
  assert.equal(seen.meta[0].userData.clientUserAgent, browser);
  assert.ok(seen.meta[0].eventSourceUrl);
  assert.equal(seen.meta[0].eventTime, stamp);
  assert.deepEqual(seen.meta[0].customData, { value: 0, currency: 'BRL', content_name: 'monthly' });
  assert.equal(seen.openAi[0].planId, 'monthly');
  assert.match(seen.slack[0].planLabel, /^Mensal · R\$\s34,90$/);
  assert.equal(seen.posthog[0][2].price, 34.9);
  assert.equal(seen.posthog[0][2].platform, 'iOS web');
  assert.equal(await deliver('evt_1_again', 'checkout.session.completed', session), 200);
  assert.equal((await reported()).slack.length, 1);

  // The Stripe page lets the person move from monthly to annual before confirming.
  const signupTrial = { session, current };
  const upgraded = await signup('upgraded@jarvi.test', { ...terms, utmSource: 'instagram', utmMedium: 'paid', utmCampaign: 'stories' });
  await checkout(upgraded, 'monthly', 3490);
  assert.equal(request.metadata?.userAgent, browser);
  assert.equal(request.subscription_data?.metadata?.userAgent, undefined);
  const yearly = { ...request, id: 'cs_' + sessions, created: stamp, status: 'complete', currency: 'brl', amount_total: 0, customer: 'cus_up', subscription: 'sub_up' };
  current = { ...current, id: 'sub_up', customer: 'cus_up', metadata: request.subscription_data?.metadata, items: { data: [{ price: { id: 'price_unknown' } }] } };
  assert.equal(await deliver('evt_up_unknown', 'checkout.session.completed', yearly), 500);
  assert.equal(await access(upgraded), 403);
  current = { ...current, items: { data: [{ price: { id: 'price_year' } }] } };
  // The prices changed while the page was open: the earlier ids are still listed.
  const { STRIPE_PRICE_ID: monthlyIds, STRIPE_PRICE_ID_ANNUAL: annualIds } = process.env;
  Object.assign(process.env, { STRIPE_PRICE_ID: 'price_month_new,' + monthlyIds, STRIPE_PRICE_ID_ANNUAL: 'price_year_new,' + annualIds });
  assert.equal(await deliver('evt_up', 'checkout.session.completed', yearly), 200);
  Object.assign(process.env, { STRIPE_PRICE_ID: monthlyIds, STRIPE_PRICE_ID_ANNUAL: annualIds });
  assert.equal(await access(upgraded), 200);
  seen = await reported();
  assert.equal(seen.slack.length, 2);
  assert.match(seen.slack[1].planLabel, /^Anual · R\$\s298,80$/);
  assert.deepEqual([seen.slack[1].utmSource, seen.slack[1].utmCampaign], ['instagram', 'stories']);
  assert.equal(seen.posthog[1][2].utm_campaign, 'stories');

  // Without a browser on record, ad networks hear nothing; the team and PostHog still do.
  const quiet = await signup('quiet@jarvi.test', terms);
  await createCheckoutSession({ userId: quiet.id, plan: 'monthly', uiLocale: 'pt-BR', clientReferenceId: createCheckoutReference(quiet.id),
    quote: { amount: 3490, currency: 'BRL' }, successUrl: 'https://app.jarvi.test/', cancelUrl: 'https://app.jarvi.test/' });
  current = { ...current, id: 'sub_quiet', customer: 'cus_quiet', metadata: request.subscription_data?.metadata, items: { data: [{ price: { id: 'price_month' } }] } };
  assert.equal(await deliver('evt_quiet', 'checkout.session.completed',
    { ...request, id: 'cs_' + sessions, created: stamp, status: 'complete', amount_total: 0, customer: 'cus_quiet', subscription: 'sub_quiet' }), 200);
  seen = await reported();
  assert.deepEqual([seen.meta.length, seen.openAi.length, seen.slack.length, seen.posthog.length], [2, 2, 3, 3]);
  current = signupTrial.current;
  const trial = (await accountOffer(direct.id))!;
  assert.ok(Math.abs(new Date(trial.trial_ends_at!).getTime() - Date.now() - 7 * day) < 60_000);

  // Whoever cancels can subscribe again, paying at once: one free trial per account.
  const statusOf = (id: string) => accountOffer(id).then(offer => new Promise<Record<string, unknown>>((resolve, reject) => {
    const token = generateToken({ id, email: 'direct@jarvi.test', name: 'Teste', offer_v2_visit_id: offer!.id });
    const req = { method: 'GET', url: '/status', baseUrl: '/api/subscriptions', path: '/status', localeSource: 'header', locale: 'pt-BR',
      headers: { authorization: 'Bearer ' + token } } as unknown as Request;
    const res = { setHeader() {}, status(code: number) { reject(new Error('status ' + code)); return this; }, json: resolve } as unknown as Response;
    routes(req, res, reject);
  }));
  const again = (plan: 'monthly' | 'annual' = 'annual') => checkout(direct, plan, plan === 'annual' ? 29880 : 3490);
  assert.equal((await statusOf(direct.id)).offerState, 'current');
  await assert.rejects(again()); // Still in the trial.
  await cancelSubscription(direct.id, true);
  assert.equal(await access(direct), 403);
  current = { ...current, status: 'canceled' };
  assert.equal((await statusOf(direct.id)).offerState, 'inactive');
  assert.equal((await statusOf(direct.id)).canResubscribe, true);
  // An unpaid subscription still exists: it is settled in the Portal, never doubled.
  for (const status of ['past_due', 'unpaid', 'paused', 'incomplete']) {
    await db.run('UPDATE users SET subscription_status = ? WHERE id = ?', [status, direct.id]);
    await assert.rejects(again(), /Offer checkout unavailable/);
    current = { ...current, status };
    assert.equal((await statusOf(direct.id)).canResubscribe, undefined);
  }
  current = { ...current, status: 'canceled' };
  await db.run("UPDATE users SET subscription_status = 'canceled' WHERE id = ?", [direct.id]);
  delete process.env.JARVI_CHATGPT_CREDIT_ONLY_VERIFIED;
  assert.equal((await statusOf(direct.id)).canResubscribe, undefined);
  await assert.rejects(again());
  process.env.JARVI_CHATGPT_CREDIT_ONLY_VERIFIED = 'true';

  lastSession = session; // The one that started the trial.
  const attempts = await Promise.allSettled([again('monthly'), again('monthly')]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  const paidSession = () => ({ ...request, id: 'cs_' + sessions, created: stamp, currency: 'brl', url: 'https://example.test/checkout' });
  lastSession = { ...paidSession(), status: 'open' };
  const before = sessions;
  await again('monthly'); // The same open page.
  assert.equal(sessions, before);
  await again('annual');
  assert.equal(expired.mock.calls.at(-1)?.arguments[0], 'cs_' + before);
  assert.equal(request.line_items?.[0].price, 'price_year');
  assert.equal(request.customer, 'cus_1');
  assert.equal(request.customer_email, undefined);
  assert.deepEqual(request.payment_method_types, ['card']);
  creditOnly();
  assert.equal(request.subscription_data?.trial_period_days, undefined);
  assert.equal(request.metadata?.resubscribe, 'true');

  const second = { ...paidSession(), status: 'complete', payment_status: 'paid', amount_total: 29880, customer: 'cus_1', subscription: 'sub_2' };
  const invoice = { id: 'in_2', customer: 'cus_1', parent: { subscription_details: { subscription: 'sub_2' } },
    currency: 'brl', amount_paid: 29880, livemode: true, status_transitions: { paid_at: stamp } };
  current = { id: 'sub_2', customer: 'cus_1', status: 'active', metadata: request.metadata,
    items: { data: [{ price: { id: 'price_year' } }] }, default_payment_method: { type: 'card', card: { funding: 'credit' } } };
  // Stripe may deliver these before the Checkout that links them.
  assert.equal(await deliver('evt_sub_2', 'customer.subscription.created', current), 200);
  assert.equal(await deliver('evt_in_2', 'invoice.payment_succeeded', invoice), 500);
  assert.equal(await access(direct), 403);
  lastSession = second;
  await assert.rejects(again('monthly'), /Waiting for checkout/); // Never a second charge while it waits.
  // Terms that are not a paid comeback open nothing.
  assert.equal(await deliver('evt_free', 'checkout.session.completed', { ...second, amount_total: 0 }), 500);
  assert.equal(await deliver('evt_plain', 'checkout.session.completed', { ...second, metadata: { ...second.metadata, resubscribe: undefined } }), 500);
  const bought = current;
  current = { ...bought, items: { data: [{ price: { id: 'price_month' } }] } };
  assert.equal(await deliver('evt_other_price', 'checkout.session.completed', second), 500);
  current = bought;
  assert.equal(await access(direct), 403);
  assert.equal(await deliver('evt_2', 'checkout.session.completed', second), 200);
  assert.equal(await access(direct), 200);
  assert.equal((await statusOf(direct.id)).offerState, 'current');
  assert.equal((await statusOf(direct.id)).canResubscribe, undefined);
  assert.equal(await deliver('evt_in_2', 'invoice.payment_succeeded', invoice), 200);
  assert.equal(await deliver('evt_2_replay', 'checkout.session.completed', second), 200);
  await assert.rejects(again());

  // Jarvi has its own portal. Switching plans there keeps the access, even if the first Checkout is delivered again.
  const portal = t.mock.method(Object.getPrototypeOf(sdk.billingPortal.sessions), 'create',
    async (_params: Stripe.BillingPortal.SessionCreateParams) => ({ url: 'https://example.test/portal' }));
  const opened = async () => {
    assert.deepEqual(await createPortalSession(direct.id, 'https://app.jarvi.test/', 'pt-BR'), { url: 'https://example.test/portal' });
    return portal.mock.calls.at(-1)?.arguments[0];
  };
  const standardPortal = { customer: 'cus_1', return_url: 'https://app.jarvi.test/', locale: 'pt-BR' };
  delete process.env.STRIPE_PORTAL_CONFIGURATION_ID;
  assert.deepEqual(await opened(), standardPortal);
  process.env.STRIPE_PORTAL_CONFIGURATION_ID = ' ';
  assert.deepEqual(await opened(), standardPortal);
  process.env.STRIPE_PORTAL_CONFIGURATION_ID = 'bpc_jarvi';
  assert.deepEqual(await opened(), { ...standardPortal, configuration: 'bpc_jarvi' });
  // Switching plans opens only that page: the portal that allows it also accepts debit on its card form.
  const switchPlan = () => createPortalSession(direct.id, 'https://app.jarvi.test/', 'pt-BR', true);
  await switchPlan();
  assert.deepEqual(portal.mock.calls.at(-1)?.arguments[0], { ...standardPortal, configuration: 'bpc_jarvi' });
  process.env.STRIPE_PORTAL_PLAN_CONFIGURATION_ID = 'bpc_plan';
  await switchPlan();
  const planPage = portal.mock.calls.at(-1)?.arguments[0];
  assert.equal(planPage?.configuration, 'bpc_plan');
  assert.equal(planPage?.flow_data?.type, 'subscription_update');
  assert.equal(planPage?.flow_data?.subscription_update?.subscription, 'sub_2');
  // With a change already scheduled, Stripe refuses that page: the main portal opens instead.
  portal.mock.mockImplementationOnce(async () => { throw Object.assign(new Error('scheduled'), { type: 'StripeInvalidRequestError' }); });
  await switchPlan();
  assert.deepEqual(portal.mock.calls.at(-1)?.arguments[0], { ...standardPortal, configuration: 'bpc_jarvi' });
  await opened();
  delete process.env.STRIPE_PORTAL_PLAN_CONFIGURATION_ID;
  delete process.env.STRIPE_PORTAL_CONFIGURATION_ID;
  assert.equal((await statusOf(direct.id)).planType, 'annual');
  current = { ...bought, items: { data: [{ price: { id: 'price_month' } }] } };
  assert.equal(await deliver('evt_switch', 'customer.subscription.updated', current), 200);
  assert.equal(await deliver('evt_2_after_switch', 'checkout.session.completed', second), 200);
  assert.equal(await access(direct), 200);
  assert.equal((await statusOf(direct.id)).planType, 'monthly');

  const count = async (kind: string) => (await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id = ? AND kind = ?',
    [direct.offer_v2_visit_id, kind])).n;
  assert.deepEqual([await count('trial_started'), await count('payment'), await count('checkout_completed')], [1, 1, 2]);
  // A late end of the first subscription does not close the new one.
  assert.equal(await deliver('evt_old_end', 'customer.subscription.deleted', { id: 'sub_1', customer: 'cus_1', metadata: session.metadata }), 200);
  assert.equal(await access(direct), 200);

  // A charge that already happened is honored even if the card block in Stripe failed.
  const warned = t.mock.method(console, 'warn', () => {});
  current = { ...current, status: 'canceled' };
  assert.equal(await deliver('evt_end_2', 'customer.subscription.deleted', current), 200);
  assert.equal(await access(direct), 403);
  await again('monthly');
  const third = { ...paidSession(), status: 'complete', payment_status: 'paid', amount_total: 3490, customer: 'cus_1', subscription: 'sub_3' };
  current = { ...current, id: 'sub_3', status: 'active', metadata: request.metadata,
    items: { data: [{ price: { id: 'price_month' } }] }, default_payment_method: { type: 'card', card: { funding: 'debit' } } };
  const cancellations = canceled.mock.callCount();
  assert.equal(await deliver('evt_3', 'checkout.session.completed', third), 200);
  assert.equal(await access(direct), 200);
  assert.equal(canceled.mock.callCount(), cancellations);
  assert.equal(warned.mock.callCount(), 1);

  // Deleting the account closes a comeback page left open, and cancels it if it was just paid.
  lastSession = third;
  current = { ...current, status: 'canceled' };
  assert.equal(await deliver('evt_end_3', 'customer.subscription.deleted', current), 200);
  await again('annual');
  lastSession = { ...paidSession(), status: 'open' };
  await cancelSubscriptionForDeletion(direct.id, true);
  assert.equal(expired.mock.calls.at(-1)?.arguments[0], 'cs_' + sessions);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_cleanup')).n, 0);
  lastSession = { ...lastSession, status: 'complete', payment_status: 'paid', amount_total: 29880, customer: 'cus_1', subscription: 'sub_4' };
  current = { ...current, id: 'sub_4', created: stamp, status: 'active', metadata: request.metadata, items: { data: [{ price: { id: 'price_year' } }] } };
  await cancelSubscriptionForDeletion(direct.id, true);
  assert.equal(canceled.mock.calls.at(-1)?.arguments[0], 'sub_4');
  assert.equal((await visitForSubscription('sub_4'))?.id, direct.offer_v2_visit_id);
  await assert.rejects(again()); // Fenced by the deletion.

  // Stripe made the session but its answer was lost. Choosing the other plan
  // reuses the attempt, so Stripe refuses it: the lost page is found and replaced.
  const lost = await signup('lost@jarvi.test', terms);
  const visitOf = () => db.get('SELECT * FROM chatgpt_offer_v2_visits WHERE id = ?', [lost.offer_v2_visit_id]);
  create.mock.mockImplementationOnce(async (params: Stripe.Checkout.SessionCreateParams) => { request = params; throw new Error('Connection lost'); });
  await assert.rejects(checkout(lost, 'monthly', 3490), /Connection lost/);
  assert.equal((await visitOf()).checkout_session, null);
  lastSession = { ...paidSession(), id: 'cs_lost', status: 'open' };
  const refusal = Object.assign(new Error('Keys for idempotent requests'), { type: 'StripeIdempotencyError' });
  create.mock.mockImplementationOnce(async () => { throw refusal; });
  let listed: unknown[] = [{ id: 'cs_someone', client_reference_id: createCheckoutReference(other.id) }];
  t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'list', async function* () { yield* listed; });
  await assert.rejects(checkout(lost, 'annual', 29880), refusal);
  create.mock.mockImplementationOnce(async () => { throw refusal; });
  listed = [...listed, lastSession];
  await checkout(lost, 'annual', 29880);
  assert.equal(expired.mock.calls.at(-1)?.arguments[0], 'cs_lost');
  assert.equal(request.line_items?.[0].price, 'price_year');
  assert.equal((await visitOf()).checkout_session, 'cs_' + sessions);

  const offers = await import('./chatgptOffer');
  const link = (id: string, status: string) => db.run(
    "UPDATE users SET stripe_customer_id = 'cus_race', stripe_subscription_id = ?, subscription_status = ? WHERE id = ?", [id, status, lost.id]);
  // The end of a subscription, while the next one is being linked, does not close the next one.
  await link('sub_race', 'active');
  const { recordOfferEvent, fenceDeletion } = offers;
  await recordOfferEvent(lost.offer_v2_visit_id, 'checkout_completed', 'sub_race', Date.now());
  const record = t.mock.method(offers, 'recordOfferEvent', async (...args: Parameters<typeof recordOfferEvent>) => {
    await link('sub_next', 'active');
    return recordOfferEvent(...args);
  });
  assert.equal(await deliver('evt_race', 'customer.subscription.deleted', { id: 'sub_race', customer: 'cus_race', metadata: request.metadata }), 200);
  record.mock.restore();
  assert.equal((await accountOffer(lost.id))?.subscription_status, 'active');

  // Another tab cancels and opens a new checkout just before the deletion: that page is closed too.
  const fence = t.mock.method(offers, 'fenceDeletion', async (visit: string) => {
    await link('sub_next', 'canceled');
    await db.run("UPDATE chatgpt_offer_v2_visits SET checkout_session = 'cs_other_tab' WHERE id = ?", [visit]);
    return fenceDeletion(visit);
  });
  lastSession = { ...paidSession(), id: 'cs_other_tab', status: 'open' };
  await cancelSubscriptionForDeletion(lost.id, true);
  fence.mock.restore();
  assert.equal(expired.mock.calls.at(-1)?.arguments[0], 'cs_other_tab');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_cleanup')).n, 0);

  // Swap to B, then to A: only the next accounts change.
  process.env.JARVI_OFFICIAL_OFFER = 'B';
  assert.equal((await publicOffer() as { id: string }).id, 'official:B');
  const noCard = await signup('no-card@jarvi.test', { offerVisit: 'official:B' });
  assert.equal(noCard.subscription_status, 'trialing');
  assert.equal(await access(noCard), 200);
  process.env.JARVI_OFFICIAL_OFFER = 'A';
  assert.equal(await publicOffer(), 204);
  assert.equal(enrolling(), false);
  const standard = await signup('standard@jarvi.test');
  assert.equal(standard.offer_v2_visit_id, null);
  assert.equal(standard.subscription_status, 'trialing');
  assert.equal(await signup('stale-c@jarvi.test', { offerVisit: 'official:C' }, 409), undefined);
  // C accounts still need the card, and their checkout stays open.
  assert.equal(await access(named), 403);
  assert.equal(checkoutEnabled(), true);
  await checkout(named, 'annual', 29880);
  assert.equal(request.subscription_data?.trial_period_days, 7);
});
