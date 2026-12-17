import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';

/**
 * Stripe webhooks, end to end on a local database: a plan must not swing
 * between Grátis and Pro while the user pays (report "plano da conta demo
 * mudou de Grátis para Pro Mensal e depois Grátis", 2026-12). Events are
 * signed here with a test secret; nothing reaches Stripe.
 */

const dir = mkdtempSync(path.join(tmpdir(), 'jarvi-webhook-'));
const SECRET = 'whsec_local_test';
process.env.DATABASE_URL = `sqlite:${path.join(dir, 'test.db')}`;
process.env.STRIPE_SECRET_KEY = 'sk_test_local_only';
process.env.STRIPE_WEBHOOK_SECRET = SECRET;
delete process.env.JARVI_FORCE_PLAN;

// Nothing leaves this machine: any HTTPS request (Stripe's API) fails the test.
/* eslint-disable @typescript-eslint/no-var-requires */
const https = require('node:https');
const outbound: string[] = [];
https.request = (...args: unknown[]) => {
  outbound.push(String((args[0] as { hostname?: string; host?: string })?.hostname ?? args[0]));
  throw new Error('network blocked in this test');
};

// Loaded after the env above: stripeService reads it when it is first imported.
const express = require('express');
const Stripe = require('stripe');
const { getDatabase, initializeDatabase } = require('../database');
const stripeService = require('../services/stripeService');
const { getUserPlan } = require('../services/planService');
const webhookRoutes = require('./webhookRoutes').default;
/* eslint-enable @typescript-eslint/no-var-requires */

const signer = new Stripe('sk_test_local_only');
let server: Server;
let url = '';
let seq = 0;

/** Live subscriptions Stripe would list for the customer (stands in for the API). */
let stripeLive: Array<{ id: string; status: string; created: number }> = [];

async function send(type: string, object: Record<string, unknown>): Promise<number> {
  seq += 1;
  const payload = JSON.stringify({
    id: `evt_local_${seq}`,
    object: 'event',
    type,
    created: Math.floor(Date.now() / 1000),
    data: { object },
  });
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  const res = await fetch(`${url}/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': header },
    body: payload,
  });
  return res.status;
}

const sub = (id: string, status: string) => ({ id, object: 'subscription', customer: 'cus_demo', status, metadata: {} });
const invoice = (subscription: string | null) => ({ id: `in_${seq + 1}`, object: 'invoice', customer: 'cus_demo', subscription });

async function row(): Promise<{ stripe_subscription_id: string | null; subscription_status: string }> {
  return getDatabase().get('SELECT stripe_subscription_id, subscription_status FROM users WHERE id = ?', ['demo']);
}

async function setRow(subscriptionId: string | null, status: string): Promise<void> {
  await getDatabase().run('UPDATE users SET stripe_subscription_id = ?, subscription_status = ? WHERE id = ?', [
    subscriptionId,
    status,
    'demo',
  ]);
}

describe('Stripe webhooks keep a paying user on Pro', () => {
  before(async () => {
    await initializeDatabase();
    const now = new Date().toISOString();
    await getDatabase().run(
      `INSERT INTO users (id, email, name, password, email_verified, stripe_customer_id, subscription_status, created_at, updated_at)
       VALUES ('demo', 'demo@jarvi.test', 'Demo', 'x', 1, 'cus_demo', 'active', ?, ?)`,
      [now, now],
    );
    // The only Stripe call these handlers may make: which subscriptions are live.
    stripeService.findLiveSubscription = async (_customer: string, exclude: string) =>
      stripeService.pickLiveSubscription(stripeLive, exclude);
    // getUserPlan re-reads a non-Pro linked subscription from Stripe: no Stripe here.
    stripeService.syncSubscriptionFromStripe = async () => null;
    const app = express();
    app.use('/webhooks', express.raw({ type: 'application/json' }), webhookRoutes);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    stripeLive = [];
  });

  after(() => {
    assert.deepEqual(outbound, [], 'no request may reach Stripe');
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('two live subscriptions: canceling the linked one keeps the other one, and Pro', async () => {
    // A double purchase left two monthly subscriptions on the customer.
    await setRow('sub_a', 'active');
    stripeLive = [{ id: 'sub_b', status: 'active', created: 2 }];
    assert.equal(await send('customer.subscription.updated', sub('sub_b', 'active')), 200);
    assert.equal((await row()).stripe_subscription_id, 'sub_b');
    stripeLive = [{ id: 'sub_a', status: 'active', created: 1 }];
    // The user cancels sub_b in the portal; sub_a is still paid.
    assert.equal(await send('customer.subscription.deleted', sub('sub_b', 'canceled')), 200);
    assert.deepEqual(await row(), { stripe_subscription_id: 'sub_a', subscription_status: 'active' });
    assert.equal((await getUserPlan('demo')).plan, 'pro');
  });

  it('a payment for another subscription after the linked one ended links the paid one', async () => {
    // Linked sub_old ended (canceled); sub_new is being paid.
    await setRow('sub_old', 'canceled');
    assert.equal(await send('invoice.payment_succeeded', invoice('sub_new')), 200);
    // Before: status active but sub_old still linked, so the next sync with
    // Stripe (GET /status reads the linked subscription) turned it back to Grátis.
    assert.deepEqual(await row(), { stripe_subscription_id: 'sub_new', subscription_status: 'active' });
  });

  it('a payment for another subscription does not touch a live one', async () => {
    await setRow('sub_live', 'active');
    assert.equal(await send('invoice.payment_succeeded', invoice('sub_other')), 200);
    assert.deepEqual(await row(), { stripe_subscription_id: 'sub_live', subscription_status: 'active' });
  });

  it('the last live subscription ending still cancels', async () => {
    await setRow('sub_only', 'active');
    assert.equal(await send('customer.subscription.deleted', sub('sub_only', 'canceled')), 200);
    assert.equal((await row()).subscription_status, 'canceled');
    assert.equal((await getUserPlan('demo')).plan, 'free');
  });

  it('a one-off invoice (no subscription) still counts, as before', async () => {
    await setRow(null, 'none');
    assert.equal(await send('invoice.payment_succeeded', invoice(null)), 200);
    assert.equal((await row()).subscription_status, 'active');
  });
});

describe('pickLiveSubscription', () => {
  it('keeps the best live subscription, newest first among equals, never the excluded one', () => {
    const subs = [
      { id: 'old_active', status: 'active', created: 1 },
      { id: 'new_active', status: 'active', created: 5 },
      { id: 'owed', status: 'past_due', created: 9 },
      { id: 'dead', status: 'canceled', created: 10 },
    ];
    assert.deepEqual(stripeService.pickLiveSubscription(subs, 'x'), { id: 'new_active', status: 'active' });
    assert.deepEqual(stripeService.pickLiveSubscription(subs, 'new_active'), { id: 'old_active', status: 'active' });
    assert.deepEqual(stripeService.pickLiveSubscription(subs.slice(2), 'x'), { id: 'owed', status: 'past_due' });
    assert.equal(stripeService.pickLiveSubscription([{ id: 'dead', status: 'incomplete_expired', created: 1 }], 'x'), null);
  });
});
