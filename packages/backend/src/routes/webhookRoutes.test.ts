import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { it } from 'node:test';
import type { Request, Response } from 'express';
import { getDatabase, initializeDatabase } from '../database';

it('only counts positive subscription payments, once per Stripe delivery', async (t) => {
  process.env.DATABASE_URL = 'sqlite::memory:';
  process.env.JARVI_EMIT_EXTERNAL_INTEGRATIONS = 'false';
  process.env.STRIPE_SECRET_KEY = 'sk_test_local';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_local';
  await initializeDatabase();
  const db = getDatabase();
  t.after(() => db.close());
  await db.run(`INSERT INTO users (id, email, name, password, stripe_customer_id, stripe_subscription_id, subscription_status)
    VALUES ('paid', 'paid@jarvi.test', 'Teste', 'test', 'cus_local', 'sub_local', 'trialing')`);
  const plan = async () => (await db.get("SELECT subscription_status FROM users WHERE id = 'paid'")).subscription_status;
  const stripe = await import('../services/stripeService');
  let currentStatus: string | null = 'trialing';
  const sync = t.mock.method(stripe, 'syncSubscriptionFromStripe', async (userId: string, subscriptionId: string) => {
    if (currentStatus) await stripe.updateUserSubscription(userId, {
      subscriptionStatus: currentStatus, expectedSubscriptionId: subscriptionId,
    });
    return currentStatus;
  });
  const telemetry = await import('../services/posthogService');
  const capture = t.mock.method(telemetry, 'captureServer', () => {});
  const { default: router } = await import('./webhookRoutes');

  // Exercise the signature check, idempotency guard and SQLite user lookup in process.
  async function deliver(id: string, invoice: Record<string, unknown>) {
    const body = JSON.stringify({
      id, object: 'event', type: 'invoice.payment_succeeded',
      data: { object: { customer: 'cus_local', amount_paid: 100, livemode: true, ...invoice } },
    });
    const stamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', 'whsec_local').update(stamp + '.' + body).digest('hex');
    const req: Partial<Request> = {
      method: 'POST', url: '/stripe', headers: { 'stripe-signature': `t=${stamp},v1=${signature}` },
      body: Buffer.from(body),
    };
    await new Promise<void>((resolve, reject) => {
      const res = { status: (code: number) => { reject(new Error('Unexpected ' + code)); return res; }, json: () => resolve() };
      router(req as Request, res as Response, reject);
    });
  }

  const subscription = { parent: { subscription_details: { subscription: 'sub_local' } } };
  await deliver('trial', { ...subscription, amount_paid: 0 });
  await deliver('test', { ...subscription, livemode: false });
  await deliver('unrelated', {});
  assert.equal(capture.mock.callCount(), 0);
  assert.equal(sync.mock.callCount(), 0);
  assert.equal(await plan(), 'trialing');
  // A modern invoice can arrive before checkout has linked the Stripe customer.
  await db.run("UPDATE users SET stripe_customer_id = NULL WHERE id = 'paid'");
  await assert.rejects(deliver('first', subscription), /Unexpected 500/);
  assert.equal(capture.mock.callCount(), 0);
  assert.equal(await db.get("SELECT event_id FROM processed_webhook_events WHERE event_id = 'first'"), undefined);
  await db.run("UPDATE users SET stripe_customer_id = 'cus_local', stripe_subscription_id = NULL WHERE id = 'paid'");
  await assert.rejects(deliver('first', subscription), /Unexpected 500/);
  assert.equal(capture.mock.callCount(), 0);
  await db.run("UPDATE users SET stripe_subscription_id = 'sub_local' WHERE id = 'paid'");
  currentStatus = null;
  await assert.rejects(deliver('first', subscription), /Unexpected 500/);
  assert.equal(await plan(), 'trialing');
  assert.equal(capture.mock.callCount(), 0);
  currentStatus = 'active';
  await deliver('first', subscription);
  assert.equal(await plan(), 'active');
  await deliver('first', subscription);
  assert.equal(sync.mock.callCount(), 2);
  assert.equal(capture.mock.callCount(), 1);
  assert.deepEqual(capture.mock.calls[0].arguments, [
    'paid', 'subscription_payment_succeeded', { source: 'backend' }, 'paid@jarvi.test',
  ]);
  currentStatus = 'trialing';
  await deliver('paid-in-trial', { parent: { subscription_details: { subscription: { id: 'sub_local' } } } });
  assert.equal(await plan(), 'trialing');
  assert.equal(capture.mock.callCount(), 2);
  currentStatus = 'canceled';
  await deliver('renewal', { subscription: 'sub_local' });
  assert.equal(await plan(), 'canceled');
  assert.equal(capture.mock.callCount(), 3);

  await db.run("UPDATE users SET stripe_subscription_id = 'sub_new' WHERE id = 'paid'");
  await stripe.updateUserSubscription('paid', { subscriptionStatus: 'active', expectedSubscriptionId: 'sub_local' });
  currentStatus = 'active';
  await deliver('older', subscription);
  assert.equal(sync.mock.callCount(), 4);
  assert.equal(capture.mock.callCount(), 4);
  assert.equal(await plan(), 'canceled');
  await deliver('free', { ...subscription, amount_paid: 0 });
  assert.equal(await plan(), 'canceled');
});
