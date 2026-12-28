import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Request, Response } from 'express';
import Stripe from 'stripe';
import { getDatabase, initializeDatabase } from '../database';

const user = { id: '00000000-aaaa-4444-bbbb-000000000001', email: 'pays@jarvi.test', name: 'Ana' };

before(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', JWT_SECRET: 'local-synthetic',
    JARVI_EMIT_EXTERNAL_INTEGRATIONS: 'false', RESEND_API_KEY: 're_local', GOOGLE_CLIENT_ID: 'local',
    STRIPE_SECRET_KEY: 'sk_test_local', STRIPE_PRICE_ID: 'price_month', STRIPE_PRICE_ID_ANNUAL: 'price_year',
  });
  delete process.env.APP_URL;
  delete process.env.JARVI_OFFICIAL_OFFER;
  delete process.env.JARVI_CHATGPT_OFFER_V2;
  await initializeDatabase();
  await getDatabase().run(
    "INSERT INTO users (id, email, name, password, stripe_customer_id) VALUES (?, ?, ?, 'test', 'cus_1')",
    [user.id, user.email, user.name],
  );
});
after(async () => { await getDatabase().close(); });

async function post(url: string, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const { default: routes } = await import('./subscriptionRoutes');
  const { generateToken } = await import('../middleware/auth');
  const all: Record<string, string> = { authorization: 'Bearer ' + generateToken(user), ...headers };
  return new Promise<{ status: number; body?: Record<string, unknown> }>((resolve, reject) => {
    let status = 200;
    const req = {
      method: 'POST', url, body, headers: all, get: (name: string) => all[name.toLowerCase()],
      locale: 'pt-BR', localeSource: 'header', baseUrl: '/api/subscriptions', path: url,
    } as unknown as Request;
    const res = {
      setHeader() {}, status(code: number) { status = code; return this; },
      json: (value: Record<string, unknown>) => resolve({ status, body: value }),
      sendStatus: (code: number) => resolve({ status: code }),
    } as unknown as Response;
    routes(req, res, reject);
  });
}

it('never sends someone who pays back to localhost', async (t) => {
  t.mock.method(console, 'error', () => {});
  const sdk = new Stripe('sk_test_local');
  const created: Stripe.Checkout.SessionCreateParams[] = [];
  t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'create', async (params: Stripe.Checkout.SessionCreateParams) => {
    created.push(params);
    return { id: 'cs_1', url: 'https://example.test/checkout' };
  });
  const portals: Stripe.BillingPortal.SessionCreateParams[] = [];
  t.mock.method(Object.getPrototypeOf(sdk.billingPortal.sessions), 'create', async (params: Stripe.BillingPortal.SessionCreateParams) => {
    portals.push(params);
    return { url: 'https://example.test/portal' };
  });
  t.mock.method(Object.getPrototypeOf(sdk.prices), 'retrieve', async (id: string) => ({
    id, currency: 'brl', active: true, unit_amount: 3490, recurring: { interval: id === 'price_month' ? 'month' : 'year', interval_count: 1 },
  }));
  const back = async (env: Record<string, string | undefined>, body: Record<string, unknown> = {}) => {
    const saved = { NODE_ENV: process.env.NODE_ENV, APP_URL: process.env.APP_URL };
    for (const [name, value] of Object.entries(env)) value === undefined ? delete process.env[name] : process.env[name] = value;
    created.length = portals.length = 0;
    try {
      const pay = await post('/checkout', { plan: 'monthly', ...body });
      const portal = await post('/portal', body);
      assert.equal(pay.status, portal.status);
      return { status: pay.status, url: created[0]?.success_url, cancel: created[0]?.cancel_url, portal: portals[0]?.return_url };
    } finally {
      for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : process.env[name] = value;
    }
  };

  const published = { status: 200, url: 'https://app.jarvi.life/?checkout=success', cancel: 'https://app.jarvi.life/?checkout=cancel', portal: 'https://app.jarvi.life/' };
  assert.deepEqual(await back({ NODE_ENV: 'production', APP_URL: undefined }), published);
  assert.deepEqual(await back({ NODE_ENV: 'production', APP_URL: '' }), published);
  assert.equal((await back({ NODE_ENV: 'production', APP_URL: 'https://staging.jarvi.test' })).url, 'https://staging.jarvi.test/?checkout=success');
  // Wrong address: refused before Stripe, so nobody pays and gets lost.
  for (const APP_URL of ['app.jarvi.life', 'http://app.jarvi.life', 'http://localhost:3000']) {
    assert.deepEqual(await back({ NODE_ENV: 'production', APP_URL }), { status: 500, url: undefined, cancel: undefined, portal: undefined }, APP_URL);
  }
  // Another site's address in the request is ignored.
  const elsewhere = { successUrl: 'https://evil.test/', cancelUrl: 'https://evil.test/', returnUrl: 'https://evil.test/' };
  assert.deepEqual(await back({ NODE_ENV: 'production', APP_URL: undefined }, elsewhere), published);
  assert.equal((await back({ APP_URL: undefined })).url, 'http://localhost:3000/?checkout=success');
});

it('opens the experiment only with the whole proxy key', async (t) => {
  t.after(() => { for (const name of ['JARVI_CHATGPT_OFFER_V2', 'JARVI_CHATGPT_CAMPAIGN', 'JARVI_CHATGPT_PROXY_KEY']) delete process.env[name]; });
  Object.assign(process.env, {
    APP_URL: 'https://app.jarvi.test', STRIPE_WEBHOOK_SECRET: 'whsec_local', JARVI_CHATGPT_TERMS_V2_APPROVED: 'true',
    JARVI_CHATGPT_CREDIT_ONLY_VERIFIED: 'true', JARVI_CHATGPT_OFFER_V2: 'running', JARVI_CHATGPT_CAMPAIGN: 'synthetic',
    JARVI_CHATGPT_PROXY_KEY: 'local-test',
  });
  const ask = async (authorization: string) => (await post('/offer', { locale: 'xx' }, { authorization })).status;
  assert.equal(await ask('Bearer local-test'), 400); // Past the key, refused for the language.
  for (const wrong of ['', 'Bearer ', 'Bearer local-tes', 'Bearer local-test1', 'local-test']) assert.equal(await ask(wrong), 404, wrong);
});
