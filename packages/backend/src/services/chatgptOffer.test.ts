import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import type { Request, Response } from 'express';
import Stripe from 'stripe';
import { initializeDatabase, getDatabase } from '../database';
import { accountOffer, expose, needsSubscription, recordOfferEvent, signupOffer, type Visit } from './chatgptOffer';

const day = 86400_000;
const input = { source: 'chatgpt', medium: 'cpc', campaign: 'synthetic' };

it('isolates new accounts, gates C on verified checkout and reports mature exposures only', async (t) => {
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', JWT_SECRET: 'local-synthetic',
    JARVI_EMIT_EXTERNAL_INTEGRATIONS: 'false', RESEND_API_KEY: 're_local', GOOGLE_CLIENT_ID: 'local',
    STRIPE_WEBHOOK_SECRET: 'whsec_local', STRIPE_SECRET_KEY: 'sk_test_local',
    STRIPE_PRICE_ID: 'price_month,price_old', STRIPE_PRICE_ID_ANNUAL: 'price_year',
    APP_URL: 'https://app.jarvi.test', JARVI_CHATGPT_CAMPAIGN: input.campaign,
    JARVI_CHATGPT_PROXY_KEY: 'local-test', JARVI_CHATGPT_TERMS_V2_APPROVED: 'true',
  });
  delete process.env.OPENAI_API_KEY;
  delete process.env.JARVI_CHATGPT_OFFER_V2;
  await initializeDatabase();
  const db = getDatabase();
  t.after(() => db.close());

  assert.equal(await expose(input), undefined);
  process.env.JARVI_CHATGPT_OFFER_V2 = 'running';
  delete process.env.JARVI_CHATGPT_CREDIT_ONLY_VERIFIED;
  assert.equal(await expose(input), undefined);
  process.env.JARVI_CHATGPT_CREDIT_ONLY_VERIFIED = 'true';
  process.env.JARVI_CHATGPT_TERMS_V2_APPROVED = 'false';
  assert.equal(await expose(input), undefined);
  process.env.JARVI_CHATGPT_TERMS_V2_APPROVED = 'true';
  for (const change of [{ source: 'elsewhere' }, { medium: 'organic' }, { campaign: '{campaign_id}' }, { campaign: 'other' }]) {
    assert.equal(await expose({ ...input, ...change }), undefined);
  }
  await assert.rejects(signupOffer(randomUUID(), 'end'), { name: 'Error' });
  const visitors: Visit[] = [];
  for (let i = 0; i < 256; i++) visitors.push((await expose(input))!);
  const a = visitors.filter(v => v.variant === 'A');
  const c = visitors.filter(v => v.variant === 'C');
  const b = visitors.filter(v => v.variant === 'B');
  assert.ok([a, b, c].every(group => group.length > 35));
  assert.deepEqual(await expose({ visit: b[0].id }), b[0]);
  assert.deepEqual(await expose({ visit: c[0].id }), c[0]);
  assert.deepEqual(await expose({ ...input, visit: a[0].id }), a[0]);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_visits')).n, 256);

  // Stub SDK resources before importing the services. The real signature parser runs locally.
  const sdk = new Stripe('sk_test_local');
  t.mock.method(Object.getPrototypeOf(sdk.prices), 'retrieve', async (id: string) => ({
    id, currency: 'brl', active: true, unit_amount: id === 'price_month' ? 100 : 900,
    recurring: { interval: id === 'price_month' ? 'month' : 'year', interval_count: 1, usage_type: 'licensed' },
  }));
  let newSession = 'cs_local';
  let request!: Stripe.Checkout.SessionCreateParams;
  const create = t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'create', async (params: Stripe.Checkout.SessionCreateParams) => {
    request = params;
    return { id: newSession, url: 'https://example.test/checkout' };
  });
  let pendingDeletion: Record<string, unknown> | undefined;
  const expire = t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'expire', async () => ({}));
  t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'retrieve', async (id: string) => pendingDeletion ?? ({
    id,
    status: 'open', currency: 'brl', metadata: request.metadata, url: 'https://example.test/checkout',
  }));
  let current: Record<string, unknown> = {};
  let unavailable = false;
  const cancel = t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'cancel', async (id: string) => {
    if (unavailable) throw new Error('synthetic connection failure');
    return { id, status: 'canceled' };
  });
  t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'retrieve', async () => current);
  t.mock.method(await import('./emailService'), 'sendVerificationEmail', async () => {});
  t.mock.method(await import('./metaCapiService'), 'sendMetaEvent', async () => {});
  t.mock.method(await import('./openaiCapiService'), 'sendOpenAiRegistrationCompleted', async () => {});
  t.mock.method(await import('../controllers/earlyAccessController'), 'notifyNewAccountCreated', async () => {});
  t.mock.method(await import('./agent/core/memory'), 'triggerMemoryReconciliation', () => {});
  const { register, googleAuth, sessionUser } = await import('../controllers/authController');
  const { createCheckoutReference } = await import('./checkoutReference');
  const { authenticateToken, generateToken } = await import('../middleware/auth');
  const { createCheckoutSession, cancelSubscription } = await import('./stripeService');
  const { default: webhook } = await import('../routes/webhookRoutes');
  const { getUserPlan } = await import('./planService');

  const { default: routes } = await import('../routes/subscriptionRoutes');
  async function landing(key: string) {
    const req = { method: 'POST', url: '/offer', body: { ...input, visit: c[0].id, locale: 'pt-BR' },
      get: () => 'Bearer ' + key } as unknown as Request;
    return new Promise<unknown>((resolve, reject) => {
      const res = { setHeader() {}, sendStatus: resolve, json: resolve } as unknown as Response;
      routes(req, res, reject);
    });
  }
  assert.equal(await landing('browser'), 404);
  const annual = process.env.STRIPE_PRICE_ID_ANNUAL;
  delete process.env.STRIPE_PRICE_ID_ANNUAL;
  assert.equal(await landing('local-test'), 404);
  process.env.STRIPE_PRICE_ID_ANNUAL = annual;
  assert.deepEqual(await landing('local-test'), { ...c[0], campaign: input.campaign, monthly: 100, annual: 900, currency: 'BRL' });

  async function signup(email: string, visit?: Visit, status = 201) {
    const body = {
      email, password: 'Isolated-Signup-342!z', offerVisit: visit?.id, variant: 'C',
      oppref: 'synthetic-click', utmSource: input.source, utmMedium: input.medium, utmCampaign: input.campaign,
    };
    let result = 0;
    const res = { status(code: number) { result = code; return this; }, json() {} };
    await register({ headers: {}, body, locale: 'pt-BR' } as Request, res as Response);
    assert.equal(result, status);
    return db.get('SELECT * FROM users WHERE email = ?', [email]);
  }
  const legacy = await signup('existing@jarvi.test');
  assert.equal(legacy.offer_v2_visit_id, null);
  assert.equal(legacy.subscription_status, 'trialing');
  assert.deepEqual(await signup(legacy.email, c[0], 400), legacy);
  const control = await signup('a@jarvi.test', a[0]);
  const internal = await signup('b@jarvi.test', b[0]);
  assert.equal(internal.subscription_status, 'trialing');
  assert.ok(Math.abs(Date.parse(internal.trial_ends_at) - Date.now() - 7 * day) < 60000);
  assert.equal((await getUserPlan(internal.id)).plan, 'pro');
  assert.equal((await accountOffer(internal.id))?.variant, 'B');
  const card = await signup('c@jarvi.test', c[0]);
  assert.equal(control.subscription_status, 'trialing');
  assert.ok(Math.abs(Date.parse(control.trial_ends_at) - Date.now() - 7 * day) < 60000);
  assert.equal(card.subscription_status, 'none');
  assert.equal(card.trial_ends_at, null);
  assert.equal(card.openai_oppref, 'synthetic-click');
  assert.equal(JSON.parse(card.signup_attribution_json).utmCampaign, input.campaign);
  await assert.rejects(signupOffer(c[0].id, 'end'), { name: 'Error' });
  assert.equal((await getUserPlan(control.id)).plan, 'pro');
  assert.equal('hasOffer' in await sessionUser(control), false);
  assert.equal('hasOffer' in await sessionUser(card), true);
  assert.equal(await expose({ ...input, visit: card.offer_v2_visit_id }), undefined);
  assert.equal(await signup('duplicate@jarvi.test', c[0], 409), undefined);
  await assert.rejects(signupOffer(c[4].id, 'end', { utmCampaign: 'other', utmSource: 'chatgpt', utmMedium: 'cpc' }));
  assert.equal((await signupOffer(c[4].id, 'end')).status, 'none');
  assert.equal(needsSubscription((await accountOffer(card.id))!), true);

  const { OAuth2Client } = await import('google-auth-library');
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
    getPayload: () => ({ email: 'google@jarvi.test', email_verified: true, name: 'Teste' }),
  }));
  let token = '';
  const google = async (visit: Visit) => googleAuth({
    headers: {}, body: { idToken: 'local', offerVisit: visit.id },
  } as Request, { json(data: { token: string }) { token = data.token; } } as Response);
  await google(c[1]);
  await google(a[1]); // Existing provider account cannot switch arms.
  const provider = await db.get("SELECT * FROM users WHERE email='google@jarvi.test'");
  assert.equal(provider.offer_v2_visit_id, c[1].id);
  assert.equal(provider.trial_ends_at, null);
  const { verifyOnboardingWhatsapp } = await import('../controllers/onboardingController');
  t.mock.method(await import('./whatsappService'), 'sendOnboardingWelcomeTemplate', async () => {});
  const phone = '+15550109999';
  const now = new Date().toISOString();
  await db.run(`INSERT INTO onboarding_whatsapp_otps
    (phone, code, expires_at, attempt_count, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)`,
    [phone, '123456', new Date(Date.now() + 60000).toISOString(), now, now]);
  let waToken = '';
  await verifyOnboardingWhatsapp({ body: { phone, code: '123456', offerVisit: c[3].id }, headers: {} } as Request,
    { json(data: { token: string }) { waToken = data.token; } } as Response);
  assert.ok(waToken);
  const wa = await db.get('SELECT * FROM users WHERE whatsapp_phone = ?', [phone]);
  assert.equal(wa.offer_v2_visit_id, c[3].id);
  assert.equal(wa.subscription_status, 'none');

  function access(path: string, jwt = generateToken(card), method = 'GET') {
    return new Promise<number>((resolve, reject) => {
      const req = { headers: { authorization: 'Bearer ' + jwt }, localeSource: 'header',
        locale: 'pt-BR', baseUrl: '/api', path, method } as Request;
      const res = { status(code: number) { resolve(code); return this; }, json() {} };
      authenticateToken(req, res as Response, err => err ? reject(err) : resolve(200));
    });
  }
  for (const path of ['/tasks', '/onboarding/complete', '/subscriptions/create', '/subscriptions/extend-trial', '/subscriptions/checkout-reference']) {
    assert.equal(await access(path), 403);
  }
  assert.equal(await access('/tasks', token), 403);
  assert.equal(await access('/tasks', waToken), 403);
  assert.equal(await access('/subscriptions/checkout'), 200);
  for (const service of ['gmail', 'google-calendar']) {
    assert.equal(await access('/' + service + '/disconnect', undefined, 'DELETE'), 200);
    assert.equal(await access('/' + service + '/sync', undefined, 'POST'), 403);
  }
  const { offerBlocksSync } = await import('./chatgptOffer');
  assert.equal(await offerBlocksSync(card.id), true);
  assert.equal(await offerBlocksSync(legacy.id), false);
  assert.equal(await access('/tasks', generateToken(control)), 200);
  assert.equal(await access('/tasks', generateToken(legacy)), 200);
  async function statusFor(row: typeof card) {
    const req = { headers: { authorization: 'Bearer ' + generateToken(row) }, localeSource: 'header',
      locale: 'pt-BR', baseUrl: '/api/subscriptions', path: '/status', method: 'GET', url: '/status' } as Request;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const res = { setHeader() {}, json: resolve, status(code: number) { reject(new Error(String(code))); return this; } };
      routes(req, res as unknown as Response, reject);
    });
  }
  assert.equal((await statusFor(legacy)).offerVariant, undefined);
  assert.equal((await statusFor(control)).offerVariant, 'A');
  assert.equal((await statusFor(card)).offerVariant, 'C');
  assert.equal((await statusFor(card)).offerState, 'pending');
  assert.equal((await statusFor(internal)).offerState, 'current');
  const internalToken = generateToken(internal);
  assert.equal(await access('/tasks', internalToken), 200);
  assert.equal(await access('/subscriptions/extend-trial', internalToken), 403);
  const checkout = {
    userId: card.id, plan: 'monthly' as const, uiLocale: 'pt-BR',
    clientReferenceId: createCheckoutReference(card.id), quote: { amount: 100, currency: 'BRL' },
    successUrl: 'https://app.jarvi.test/', cancelUrl: 'https://app.jarvi.test/',
  };
  const paidCheckout = { ...checkout, userId: internal.id, clientReferenceId: createCheckoutReference(internal.id) };
  await assert.rejects(createCheckoutSession(paidCheckout));
  await assert.rejects(createCheckoutSession({ ...checkout, quote: { amount: 1, currency: 'BRL' } }));
  delete process.env.JARVI_CHATGPT_OFFER_V2;
  await assert.rejects(createCheckoutSession(checkout));
  process.env.JARVI_CHATGPT_OFFER_V2 = 'drain';
  assert.equal(await expose(input), undefined);
  assert.equal(create.mock.callCount(), 0);
  await createCheckoutSession(checkout);
  await createCheckoutSession(checkout);
  assert.equal(create.mock.callCount(), 1);
  assert.deepEqual(request.payment_method_types, ['card']);
  assert.equal(request.payment_method_collection, 'always');
  assert.equal(request.subscription_data?.trial_period_days, 7);
  assert.equal(request.line_items?.[0].price, 'price_month');
  assert.equal(request.metadata?.userId, card.id);
  assert.ok(!JSON.stringify(request).includes('synthetic-click'));
  const stamp = Math.ceil(Date.now() / 1000);
  async function deliver(id: string, type: string, object: Record<string, unknown>, signed = true, created = stamp) {
    const body = JSON.stringify({ id, type, created, object: 'event', data: { object } });
    const mac = createHmac('sha256', signed ? 'whsec_local' : 'invalid').update(stamp + '.' + body).digest('hex');
    const req = { method: 'POST', url: '/stripe', body: Buffer.from(body),
      headers: { 'stripe-signature': 't=' + stamp + ',v1=' + mac } } as unknown as Request;
    return new Promise<number>((resolve, reject) => {
      let status = 200;
      const res = { status(code: number) { status = code; return this; }, json() { resolve(status); } };
      webhook(req, res as Response, reject);
    });
  }
  const session = {
    ...request, id: 'cs_local', created: stamp, status: 'complete', amount_total: 0,
    customer: 'cus_card', subscription: 'sub_card', customer_email: card.email,
  };
  current = {
    customer: session.customer, id: session.subscription, status: 'trialing', metadata: request.metadata,
    trial_start: stamp, trial_end: stamp + 7 * 86400, items: { data: [{ price: { id: 'price_month' } }] },
  };
  const completed = 'checkout.session.completed';
  assert.equal(await deliver('bad', completed, session, false), 400);
  assert.equal(await deliver('early', 'customer.subscription.created', current), 500);
  assert.equal(await deliver('forged', completed, { ...session, client_reference_id: card.id }), 200);
  const { retryOfferCleanup } = await import('./stripeService');
  for (const [i, funding] of ['debit', 'prepaid', 'unknown', undefined, 'missing'].entries()) {
    const subscription = 'sub_rejected_' + i;
    current.id = subscription;
    current.default_payment_method = funding === 'missing' ? null : { type: 'card', card: { funding } };
    const rejected = { ...session, ...request, id: newSession, subscription };
    unavailable = i === 0;
    assert.equal(await deliver('reject' + i, completed, rejected), 200);
    assert.equal(await access('/tasks'), 403);
    if (unavailable) {
      assert.equal((await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_cleanup')).n, 1);
      unavailable = false;
      await db.run('UPDATE chatgpt_offer_v2_cleanup SET retry_ms = 0');
      await retryOfferCleanup();
    }
    assert.equal(cancel.mock.calls.at(-1)?.arguments[0], subscription);
    assert.equal((await statusFor(card)).checkoutRejected, true);
    assert.equal((await accountOffer(card.id))?.checkout_session, null);
    const count = cancel.mock.callCount();
    assert.equal(await deliver('replay' + i, completed, rejected), 200);
    assert.equal(await deliver('end' + i, 'customer.subscription.deleted', current), 200);
    assert.equal(cancel.mock.callCount(), count);
    newSession = 'cs_retry_' + i;
    await createCheckoutSession(checkout);
  }
  Object.assign(session, request, { id: newSession });
  current.id = session.subscription;
  current.default_payment_method = { type: 'card', card: { funding: 'credit' } };
  assert.equal(await deliver('card', completed, session), 200);
  assert.equal(await deliver('card', completed, session), 200);
  assert.equal(await deliver('early', 'customer.subscription.created', current), 200);
  assert.equal(await access('/tasks'), 200);
  assert.equal(await access('/subscriptions/extend-trial'), 403);
  assert.equal(await access('/subscriptions/create'), 403);
  await assert.rejects(createCheckoutSession(checkout));

  const invoice = {
    id: 'in_card', customer: session.customer, parent: { subscription_details: { subscription: session.subscription } },
    currency: 'brl', amount_paid: 100, livemode: true, status_transitions: { paid_at: stamp + 7 * 86400 },
  };
  const paid = 'invoice.payment_succeeded';
  await deliver('free', paid, { ...invoice, id: 'free', amount_paid: 0 });
  await deliver('sandbox', paid, { ...invoice, id: 'test', livemode: false });
  await deliver('oneoff', paid, { ...invoice, id: 'oneoff', parent: null });
  await deliver('other', paid, { ...invoice, id: 'other', parent: null, subscription: 'sub_other' });
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE kind='payment'")).n, 0);
  await deliver('failed', 'invoice.payment_failed', { ...invoice, created: stamp - 86400 });
  await deliver('outside', 'invoice.payment_failed', { ...invoice, id: 'late_failure', created: stamp }, true, stamp + 15 * 86400);
  assert.equal((await db.get("SELECT occurred_ms FROM chatgpt_offer_v2_events WHERE source_id='late_failure'")).occurred_ms,
    (stamp + 15 * 86400) * 1000);
  current.status = 'active';
  await assert.rejects(cancelSubscription(card.id, true), /Trial has ended/);
  for (const id of ['paid', 'paid', 'dup']) assert.equal(await deliver(id, paid, invoice), 200);
  await deliver('late', paid, { ...invoice, id: 'late', status_transitions: { paid_at: stamp + 15 * 86400 } });
  await deliver('scheduled', 'customer.subscription.updated', { ...current, cancel_at_period_end: true });
  current.status = 'canceled';
  await deliver('cancel', 'customer.subscription.deleted', current);
  await deliver('cancel2', 'customer.subscription.deleted', current);
  assert.equal(await access('/tasks'), 403);

  // A uses the original signed Payment Link, without a server-created trial.
  current = { status: 'active', id: 'sub_a', customer: 'cus_a' };
  await deliver('control', completed, { ...session, id: 'cs_a', metadata: {}, subscription: 'sub_a', customer: 'cus_a',
    client_reference_id: createCheckoutReference(control.id) });
  await deliver('control-paid', paid, { ...invoice, id: 'in_a', currency: 'usd', amount_paid: 25,
    customer: 'cus_a', parent: null, subscription: 'sub_a' });
  await recordOfferEvent(a[0].id, 'payment', 'in_second', stamp * 1000 + day, 25, 'USD');

  // A and B both start without a card. Only A continues on Grátis.
  await db.run('UPDATE users SET trial_ends_at = ? WHERE id IN (?, ?)',
    [new Date(Date.now() - day).toISOString(), internal.id, legacy.id]);
  // The signed control checkout above is active, so simulate expiration
  // independently with a fresh A account.
  process.env.JARVI_CHATGPT_OFFER_V2 = 'running';
  const freeA = await signup('free@jarvi.test', a[1]);
  process.env.JARVI_CHATGPT_OFFER_V2 = 'drain';
  await db.run('UPDATE users SET trial_ends_at = ? WHERE id = ?', [new Date(Date.now() - day).toISOString(), freeA.id]);
  assert.equal((await statusFor(freeA)).plan, 'free');
  assert.equal((await statusFor(freeA)).offerState, undefined);
  assert.equal(await access('/tasks', generateToken(freeA)), 200);
  assert.equal((await statusFor(legacy)).plan, 'free');
  assert.equal(await access('/tasks', generateToken(legacy)), 200);
  assert.equal(await access('/tasks', internalToken), 403);
  const expired = await statusFor(internal);
  assert.equal(expired.offerState, 'pending');
  assert.equal(expired.plan, undefined);
  assert.equal(expired.offerVariant, 'B');
  assert.equal(await offerBlocksSync(internal.id), true);
  newSession = 'cs_failed';
  await createCheckoutSession(paidCheckout);
  pendingDeletion = { ...request, id: newSession, created: stamp, payment_status: 'unpaid', status: 'complete',
    subscription: 'sub_failed', customer: 'cus_failed', livemode: true };
  current = { status: 'incomplete', id: 'sub_failed', customer: 'cus_failed', metadata: request.metadata,
    items: { data: [{ price: { id: 'price_month' } }] } };
  assert.equal(await deliver('unpaid', completed, pendingDeletion), 200);
  await assert.rejects(createCheckoutSession(paidCheckout));
  // If writing the failure fails, retry must still be able to record it.
  await db.exec(`CREATE TEMP TRIGGER reject_failure BEFORE INSERT ON chatgpt_offer_v2_events
    WHEN NEW.kind = 'payment_failed' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
  assert.equal(await deliver('failure', 'checkout.session.async_payment_failed', pendingDeletion), 500);
  await db.exec('DROP TRIGGER reject_failure');
  assert.equal(await deliver('failure', 'checkout.session.async_payment_failed', pendingDeletion), 200);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE kind='payment_failed' AND source_id='cs_failed'")).n, 1);
  assert.equal(cancel.mock.calls.at(-1)?.arguments[0], 'sub_failed');
  assert.equal((await statusFor(internal)).checkoutRejected, true);
  pendingDeletion = undefined;
  newSession = 'cs_b';
  await createCheckoutSession(paidCheckout);
  assert.equal(request.metadata?.variant, 'B');
  assert.equal(request.subscription_data?.trial_period_days, undefined);
  assert.equal(request.payment_method_collection, 'always');
  const sessionB = {
    ...request, id: 'cs_b', created: stamp, status: 'complete', amount_total: 100, payment_status: 'paid',
    customer: 'cus_b', subscription: 'sub_b',
  };
  current = { status: 'active', id: 'sub_b', customer: 'cus_b', metadata: request.metadata,
    items: { data: [{ price: { id: 'price_month' } }] } };
  assert.equal(await deliver('wrong-arm', completed, { ...sessionB, metadata: session.metadata }), 500);
  assert.equal(await deliver('unsettled', completed, { ...sessionB, payment_status: 'unpaid' }), 200);
  assert.equal(await deliver('zero', completed, { ...sessionB, amount_total: 0 }), 500);
  assert.equal(await access('/tasks', internalToken), 403);
  assert.equal(await deliver('b-checkout', completed, sessionB), 200);
  assert.equal(await deliver('async-b', 'checkout.session.async_payment_succeeded', sessionB), 200);
  assert.equal((await statusFor(internal)).offerState, 'current');
  assert.equal(await access('/tasks', internalToken), 200);
  assert.equal(await deliver('b-payment', paid, { ...invoice, id: 'in_b', customer: 'cus_b', parent: null, subscription: 'sub_b' }), 200);
  current.status = 'canceled';
  await deliver('b-end', 'customer.subscription.deleted', current);
  assert.equal(await access('/tasks', internalToken), 403);
  assert.equal((await statusFor(internal)).offerState, 'inactive');
  // Coming back is allowed (officialOffer.test.ts), except while another completed checkout waits for its webhook.
  assert.equal((await statusFor(internal)).canResubscribe, true);
  pendingDeletion = { ...sessionB, subscription: 'sub_waiting' };
  await assert.rejects(createCheckoutSession(paidCheckout), /Waiting for checkout/);
  pendingDeletion = undefined;

  const sql = readFileSync(resolve(__dirname, '../../scripts/chatgpt-offer.sql'), 'utf8');
  const cut = Date.now() + 14 * day;
  await db.run('UPDATE chatgpt_offer_v2_visits SET exposed_ms = ? WHERE id = ?', [Date.now() + day, c[2].id]);
  assert.deepEqual(await db.all(sql, { ':as_of_ms': cut - 2 * day }), []);
  const [A, B, C] = await db.all(sql, { ':as_of_ms': cut });
  assert.deepEqual([A.visitors, A.payers, A.trials_started, A.gross_usd_minor], [a.length, 1, 2, 50]);
  assert.deepEqual([B.visitors, B.payers, B.trials_started, B.gross_brl_minor, B.cancellations], [b.length, 1, 1, 100, 1]);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='trial_started'", [b[0].id])).n, 1);
  assert.deepEqual([C.visitors, C.payers, C.trials_started, C.gross_brl_minor, C.cancellations,
    C.scheduled_cancellations, C.payers_per_visitor], [c.length - 1, 1, 1, 100, 1, 1, 1 / (c.length - 1)]);
  assert.equal(C.payment_failures, 1);
  assert.equal(B.payment_failures, 1);
  // The official offer only has rows of accounts: no visitors, so no rate per visitor.
  await db.run("INSERT INTO chatgpt_offer_v2_visits (id, campaign, variant, exposed_ms) VALUES ('official-row', 'official', 'C', ?)", [Date.now() - 1000]);
  await recordOfferEvent('official-row', 'payment', 'in_official', Date.now(), 3490, 'BRL');
  const official = (await db.all(sql, { ':as_of_ms': cut })).find((row) => row.campaign === 'official');
  assert.deepEqual([official.visitors, official.payers_per_visitor, official.brl_minor_per_visitor], [null, null, null]);
  assert.deepEqual([official.payers, official.gross_brl_minor], [1, 3490]);
  await db.run("DELETE FROM chatgpt_offer_v2_events WHERE visit_id = 'official-row'");
  await db.run("DELETE FROM chatgpt_offer_v2_visits WHERE id = 'official-row'");
  // A second C account cancels during the trial. The existing cancellation
  // method acts immediately. The account can come back, paying at once, but cannot restart the trial.
  const { updateUserSubscription } = await import('./stripeService');
  current = { id: 'sub_early', status: 'trialing', trial_end: stamp + 7 * 86400 };
  await updateUserSubscription(provider.id, {
    stripeSubscriptionId: 'sub_early', stripeCustomerId: 'cus_early', subscriptionStatus: 'trialing',
    trialEndsAt: new Date(Date.now() + 7 * day),
  });
  assert.equal(await access('/tasks', token), 200);
  await cancelSubscription(provider.id, true);
  assert.equal(cancel.mock.calls.at(-1)?.arguments[0], 'sub_early');
  assert.equal(await access('/tasks', token), 403);
  assert.equal(create.mock.callCount(), 8);
  newSession = 'cs_again';
  await createCheckoutSession({ ...checkout, userId: provider.id });
  assert.equal(create.mock.callCount(), 9);
  assert.equal(request.subscription_data?.trial_period_days, undefined);
  assert.equal(request.customer, 'cus_early');
  const { cancelSubscriptionForDeletion } = await import('./stripeService');
  await db.run('UPDATE chatgpt_offer_v2_visits SET checkout_session = ? WHERE id = ?', ['cs_pending', c[3].id]);
  pendingDeletion = { ...session, id: 'cs_pending', status: 'open', client_reference_id: createCheckoutReference(wa.id),
    metadata: { ...session.metadata, userId: wa.id } };
  await cancelSubscriptionForDeletion(wa.id, true);
  assert.equal(expire.mock.calls[0].arguments[0], 'cs_pending');
  pendingDeletion = { ...pendingDeletion, status: 'complete', subscription: 'sub_pending' };
  current = { id: 'sub_pending', created: stamp, status: 'trialing', customer: session.customer, metadata: pendingDeletion.metadata,
    trial_start: stamp, trial_end: stamp + 7 * 86400, items: { data: [{ price: { id: 'price_month' } }] },
    default_payment_method: { type: 'card', card: { funding: 'credit' } } };
  unavailable = true;
  await cancelSubscriptionForDeletion(wa.id, true);
  await assert.rejects(createCheckoutSession({ ...checkout, userId: wa.id }));
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_cleanup')).n, 1);
  await db.run('DELETE FROM users WHERE id = ?', [wa.id]);
  await db.run('UPDATE chatgpt_offer_v2_cleanup SET retry_ms = 0');
  unavailable = false;
  await retryOfferCleanup();
  assert.equal(cancel.mock.calls.at(-1)?.arguments[0], 'sub_pending');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_cleanup')).n, 0);
  await assert.rejects(createCheckoutSession({ ...checkout, userId: wa.id, expectedVisit: c[3].id }));
  const { visitForSubscription } = await import('./chatgptOffer');
  assert.equal((await visitForSubscription('sub_pending'))?.id, c[3].id);
  assert.equal(await deliver('cancel-deleted', 'customer.subscription.deleted', current), 200);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='canceled'", [c[3].id])).n, 1);
  process.env.JARVI_CHATGPT_OFFER_V2 = 'running';
  assert.equal(await expose({ ...input, visit: c[3].id }), undefined);

  // A subscription event can link the customer before the signed checkout.
  const earlyA = await signup('early-a@jarvi.test', a[3]);
  current = { status: 'active', id: 'sub_early_a', customer: 'cus_early_a', metadata: { userId: earlyA.id } };
  const earlyInvoice = { ...invoice, id: 'in_early_a', customer: current.customer, parent: null, subscription: current.id };
  assert.equal(await deliver('first_a', 'customer.subscription.created', current), 200);
  assert.equal(await deliver('failed_a', 'invoice.payment_failed', earlyInvoice), 500);
  assert.equal(await deliver('paid_a', paid, earlyInvoice), 500);
  assert.equal(await deliver('signed_a', completed, { ...session, id: 'cs_early_a', metadata: {},
    customer: current.customer, subscription: current.id, client_reference_id: createCheckoutReference(earlyA.id) }), 200);
  assert.equal(await deliver('paid_a', paid, earlyInvoice), 200);
  assert.equal(await deliver('failed_a', 'invoice.payment_failed', earlyInvoice), 200);
  assert.equal((await accountOffer(earlyA.id))?.subscription_status, 'active');
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='payment_failed'", [a[3].id])).n, 1);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='payment'", [a[3].id])).n, 1);

  // Keep legacy email fallback, but don't retry or attribute it as a signed sale.
  const unsigned = await signup('unsigned@jarvi.test', a[4]);
  await db.run('UPDATE users SET email_verified = TRUE WHERE id = ?', [unsigned.id]);
  current = { status: 'active', id: 'sub_unsigned', customer: 'cus_unsigned' };
  assert.equal(await deliver('unsigned', completed, { ...session, metadata: {}, id: 'cs_unsigned',
    customer: current.customer, subscription: current.id, customer_email: unsigned.email, client_reference_id: null }), 200);
  assert.equal(await deliver('unsigned_invoice', paid, { ...earlyInvoice, id: 'in_unsigned',
    customer: current.customer, subscription: current.id }), 200);
  assert.equal(await visitForSubscription('sub_unsigned'), undefined);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='payment'", [a[4].id])).n, 0);

  // The original authenticated direct purchase does not emit a Checkout Session.
  const directA = await signup('direct-a@jarvi.test', a[5]);
  const { createCustomerWithSubscription } = await import('./stripeService');
  current = { id: 'sub_direct', status: 'active', customer: 'cus_direct', created: stamp };
  const customerCreate = t.mock.method(Object.getPrototypeOf(sdk.customers), 'create', async () => ({ id: 'cus_direct' }));
  t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'create', async () => current);
  t.mock.method(Object.getPrototypeOf(sdk.paymentMethods), 'retrieve', async () => ({ type: 'card', card: { funding: 'credit' } }));
  const direct = { userId: directA.id, email: directA.email, name: 'Synthetic', paymentMethodId: 'pm_synthetic' };
  await assert.rejects(createCustomerWithSubscription({ ...direct, userId: internal.id }));
  await createCustomerWithSubscription(direct);
  assert.equal(customerCreate.mock.callCount(), 1);
  assert.equal((await visitForSubscription('sub_direct'))?.id, a[5].id);
  assert.equal(await deliver('direct_invoice', paid, { ...earlyInvoice, id: 'in_direct',
    customer: current.customer, subscription: current.id }), 200);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='payment'", [a[5].id])).n, 1);

  // A delayed payment can settle before either the cleanup retry or its webhook.
  for (const [i, first] of ['worker', 'webhook', 'deletion', 'linked'].entries()) {
    const visit = b[i + 1];
    const delayed = await signup(first + '@jarvi.test', visit);
    await db.run('UPDATE users SET trial_ends_at = ? WHERE id = ?', [new Date(Date.now() - day).toISOString(), delayed.id]);
    newSession = 'cs_' + first;
    pendingDeletion = undefined;
    await createCheckoutSession({ ...paidCheckout, userId: delayed.id, expectedVisit: visit.id,
      clientReferenceId: createCheckoutReference(delayed.id) });
    const subscription = 'sub_' + first;
    const customer = 'cus_' + first;
    current = { status: 'incomplete', id: subscription, customer, metadata: request.metadata, created: stamp,
      items: { data: [{ price: { id: 'price_month' } }] } };
    const unpaid = { ...request, id: newSession, created: stamp, status: 'complete', amount_total: 100,
      payment_status: 'unpaid', customer, subscription, livemode: true };
    pendingDeletion = unpaid;
    const settled = { ...unpaid, payment_status: 'paid' };
    if (first === 'worker' || first === 'webhook') {
      unavailable = true;
      assert.equal(await deliver('failed_' + first, 'checkout.session.async_payment_failed', unpaid), 200);
      unavailable = false;
      const attempts = cancel.mock.callCount();
      current.status = 'active';
      pendingDeletion = settled;
      if (first === 'webhook') {
        assert.equal(await deliver('success_' + first, 'checkout.session.async_payment_succeeded', settled), 200);
      }
      await db.run('UPDATE chatgpt_offer_v2_cleanup SET retry_ms = 0');
      await retryOfferCleanup();
      assert.equal(await deliver('replay_failed_' + first, 'checkout.session.async_payment_failed', unpaid), 200);
      assert.equal((await statusFor(delayed)).offerState, 'current');
      assert.equal(cancel.mock.callCount(), attempts);
    } else {
      current.status = 'active';
      pendingDeletion = settled;
      if (first === 'linked') {
        // Simulate a deletion between linking the subscription and writing its event.
        await updateUserSubscription(delayed.id, {
          stripeCustomerId: customer, stripeSubscriptionId: subscription, subscriptionStatus: 'active',
        });
      }
      await cancelSubscriptionForDeletion(delayed.id, true);
      await db.run('DELETE FROM users WHERE id = ?', [delayed.id]);
      assert.equal(cancel.mock.calls.at(-1)?.arguments[0], subscription);
      const failure = { ...invoice, id: 'in_failed_' + first, customer, parent: null, subscription };
      assert.equal(await deliver('late_fail_' + first, 'invoice.payment_failed', failure), 200);
      assert.equal(await deliver('retry_fail_' + first, 'invoice.payment_failed', failure), 200);
      assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='payment_failed'", [visit.id])).n, 1);
      assert.equal(await deliver('late_' + first, paid, { ...invoice, id: 'in_' + first, customer, parent: null, subscription }), 200);
      assert.equal((await db.get("SELECT COUNT(*) AS n FROM chatgpt_offer_v2_events WHERE visit_id=? AND kind='payment'", [visit.id])).n, 1);
    }
    assert.equal((await visitForSubscription(subscription))?.id, visit.id);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM chatgpt_offer_v2_cleanup')).n, 0);
  }
  delete process.env.JARVI_CHATGPT_OFFER_V2;
  assert.equal(await expose(input), undefined);
  await assert.rejects(signupOffer(a[2].id, 'end'), { name: 'Error' });
});
