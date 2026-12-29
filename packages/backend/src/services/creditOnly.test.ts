import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import type { Request, Response } from 'express';
import Stripe from 'stripe';
import { getDatabase, initializeDatabase } from '../database';

const BLOCK = { card: { restrictions: { funding_types_blocked: ['debit', 'prepaid'] } } };

// Accounts from before the single offer: subscribing and changing the card also refuse debit.
test('every way to put a card on Stripe is credit only', async (t) => {
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', JWT_SECRET: 'local-synthetic', APP_URL: 'https://app.jarvi.test',
    JARVI_EMIT_EXTERNAL_INTEGRATIONS: 'false', RESEND_API_KEY: 're_local', GOOGLE_CLIENT_ID: 'local',
    STRIPE_SECRET_KEY: 'sk_test_local', STRIPE_WEBHOOK_SECRET: 'whsec_local',
    STRIPE_PRICE_ID: 'price_month', STRIPE_PRICE_ID_ANNUAL: 'price_year',
  });
  await initializeDatabase();
  const db = getDatabase();
  t.after(() => db.close());
  t.mock.method(console, 'error', () => {});
  const warned = t.mock.method(console, 'warn', () => {});
  await db.run(`INSERT INTO users (id, email, name, password, subscription_status) VALUES ('free', 'free@jarvi.test', 'Teste', 'x', 'none')`);

  const sdk = new Stripe('sk_test_local');
  const create = t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'create',
    async (_params: Stripe.Checkout.SessionCreateParams, _options?: Stripe.RequestOptions) => ({ id: 'cs_1', url: 'https://example.test/stripe' }));
  let method: unknown = { id: 'pm_new', type: 'card', card: { funding: 'credit' } };
  let sub: Record<string, unknown> = { id: 'sub_1', status: 'active', latest_invoice: { id: 'in_1', status: 'paid' } };
  t.mock.method(Object.getPrototypeOf(sdk.setupIntents), 'retrieve', async () => ({ id: 'seti_1', payment_method: method }));
  t.mock.method(Object.getPrototypeOf(sdk.paymentMethods), 'retrieve', async () => method);
  t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'retrieve', async () => sub);
  const customers = t.mock.method(Object.getPrototypeOf(sdk.customers), 'create', async () => ({ id: 'cus_direct' }));
  const update = t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'update', async (_id: string, params: { metadata?: object }) => {
    sub = { ...sub, metadata: { ...(sub.metadata as object), ...params.metadata } };
    return sub;
  });
  let decline: { statusCode: number } | undefined;
  const pay = t.mock.method(Object.getPrototypeOf(sdk.invoices), 'pay', async (_id: string, _params: unknown) => {
    if (decline) throw Object.assign(new Error('synthetic decline'), decline);
    return {};
  });

  const { createCardSession, createCheckoutSession, createCustomerWithSubscription } = await import('./stripeService');
  const { default: webhook } = await import('../routes/webhookRoutes');
  let events = 0;
  const deliver = (session: Record<string, unknown>, id = 'evt_' + ++events, type = 'checkout.session.completed', created = 1) => new Promise<number>((resolve, reject) => {
    const body = JSON.stringify({ id, object: 'event', type, created, data: { object: session } });
    const stamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', 'whsec_local').update(stamp + '.' + body).digest('hex');
    const req = { method: 'POST', url: '/stripe', headers: { 'stripe-signature': `t=${stamp},v1=${signature}` }, body: Buffer.from(body) };
    let code = 200;
    const res = { status(value: number) { code = value; return this; }, json() { resolve(code); } };
    webhook(req as unknown as Request, res as unknown as Response, reject);
  });
  const last = () => create.mock.calls.at(-1)!.arguments;

  // Subscribing.
  const checkout = { userId: 'free', plan: 'annual' as const, clientReferenceId: 'signed', uiLocale: 'pt-BR',
    successUrl: 'https://app.jarvi.test/', cancelUrl: 'https://app.jarvi.test/' };
  assert.equal((await createCheckoutSession(checkout)).url, 'https://example.test/stripe');
  assert.deepEqual(last()[0].payment_method_options, BLOCK);
  assert.deepEqual(last()[0].wallet_options, { link: { display: 'never' } });
  assert.equal(last()[0].subscription_data?.trial_period_days, undefined);
  assert.equal(last()[1]?.apiVersion, '2026-08-26.dahlia');
  const page = { successUrl: 'https://app.jarvi.test/?checkout=card', cancelUrl: 'https://app.jarvi.test/', uiLocale: 'pt-BR' };
  await assert.rejects(createCardSession('free', page), /no subscription/);

  // The old route that receives a card collected by the app.
  const direct = { userId: 'free', email: 'free@jarvi.test', name: 'Teste', paymentMethodId: 'pm_new' };
  for (const funding of ['debit', 'prepaid', 'unknown']) {
    method = { id: 'pm_new', type: 'card', card: { funding } };
    await assert.rejects(createCustomerWithSubscription(direct), /Only credit cards/);
  }
  assert.equal(customers.mock.callCount(), 0);

  // A subscription that Stripe still charges is never doubled.
  for (const status of ['active', 'past_due', 'unpaid']) {
    await db.run(`UPDATE users SET stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', subscription_status = ? WHERE id = 'free'`, [status]);
    await assert.rejects(createCheckoutSession(checkout), /Already subscribed/);
  }

  // Changing the card.
  await createCardSession('free', page);
  const setup = last()[0];
  assert.equal(setup.mode, 'setup');
  assert.equal(setup.customer, 'cus_1');
  assert.deepEqual(setup.payment_method_options, BLOCK);
  assert.deepEqual(setup.wallet_options, { link: { display: 'never' } });
  assert.equal(last()[1]?.apiVersion, '2026-08-26.dahlia');
  const done = { id: 'cs_1', mode: 'setup', customer: 'cus_1', setup_intent: 'seti_1', metadata: setup.metadata };

  // `method` still holds a card of unknown type: ignored, and Stripe does not retry.
  assert.equal(await deliver(done), 200);
  assert.equal(update.mock.callCount(), 0);
  assert.equal(warned.mock.callCount(), 1);

  method = { id: 'pm_new', type: 'card', card: { funding: 'credit' } };
  assert.equal(await deliver(done, 'evt_card'), 200);
  assert.equal(await deliver(done, 'evt_card'), 200); // The same notice twice.
  assert.equal(update.mock.callCount(), 1);
  assert.deepEqual(update.mock.calls[0].arguments.slice(0, 2), ['sub_1', { default_payment_method: 'pm_new', metadata: { card_saved_at: '1' } }]);
  assert.equal(pay.mock.callCount(), 0);

  // Past due: the open charge is paid with the new card. A decline is an answer, an outage is retried.
  sub = { id: 'sub_1', status: 'past_due', latest_invoice: { id: 'in_2', status: 'open' } };
  assert.equal(await deliver(done), 200);
  assert.deepEqual(pay.mock.calls[0].arguments.slice(0, 2), ['in_2', { payment_method: 'pm_new' }]);
  decline = { statusCode: 402 };
  assert.equal(await deliver(done), 200);
  decline = { statusCode: 500 };
  assert.equal(await deliver(done, 'evt_old'), 500);

  // Another card is saved before that retry: it stays, and pays the open charge.
  decline = undefined;
  method = { id: 'pm_newer', type: 'card', card: { funding: 'credit' } };
  assert.equal(await deliver({ ...done, id: 'cs_2' }, 'evt_newer', undefined, 2), 200);
  assert.deepEqual(pay.mock.calls.at(-1)!.arguments.slice(0, 2), ['in_2', { payment_method: 'pm_newer' }]);
  const [saved, paid] = [update.mock.callCount(), pay.mock.callCount()];
  method = { id: 'pm_new', type: 'card', card: { funding: 'credit' } };
  assert.equal(await deliver(done, 'evt_old'), 200);
  assert.deepEqual([update.mock.callCount(), pay.mock.callCount()], [saved, paid]);

  // A failed plan switch does not take away the plan already paid; a failed renewal does.
  const status = async () => (await db.get("SELECT subscription_status AS s FROM users WHERE id = 'free'")).s;
  const failed = { customer: 'cus_1', parent: { subscription_details: { subscription: 'sub_1' } } };
  for (const now of ['active', 'past_due']) {
    sub = { id: 'sub_1', customer: 'cus_1', status: now, items: { data: [{ price: { id: 'price_month' } }] } };
    assert.equal(await deliver(failed, undefined, 'invoice.payment_failed'), 200);
    assert.equal(await status(), now);
  }

  // Not this account's customer, another subscription, or one that ended: nothing changes.
  const changes = update.mock.callCount();
  assert.equal(await deliver({ ...done, customer: 'cus_2' }), 200);
  assert.equal(await deliver({ ...done, metadata: { ...setup.metadata, card_for: 'sub_0' } }), 200);
  sub = { id: 'sub_1', status: 'canceled' };
  assert.equal(await deliver(done), 200);
  assert.equal(update.mock.callCount(), changes);

  // After it ends, the account can subscribe again.
  await db.run(`UPDATE users SET subscription_status = 'canceled' WHERE id = 'free'`);
  await assert.rejects(createCardSession('free', page), /no subscription/);
  await createCheckoutSession(checkout);
  assert.equal(last()[0].customer, 'cus_1');
});
