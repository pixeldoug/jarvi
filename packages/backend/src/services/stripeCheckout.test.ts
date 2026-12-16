import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { billingCurrencyFor, buildCheckoutSessionParams, resolvePriceId } from './stripeService';

/**
 * The QA case of 2026-12-15: in English the paywall showed US$ 6 / US$ 48 and
 * the checkout charged in reais. The server checkout must bill the price and
 * the currency `GET /prices` shows (the stored users.locale), never the one
 * Stripe would guess from the buyer's country.
 */

const ENV_KEYS = [
  'STRIPE_PRICE_ID',
  'STRIPE_PRICE_ID_ANNUAL',
  'STRIPE_PRICE_ID_USD',
  'STRIPE_PRICE_ID_ANNUAL_USD',
] as const;
let saved: Record<string, string | undefined>;

// Production shape since 2026-12-15: one multi-currency price per plan, in
// both the BRL and the USD variable, followed by older ids.
const MULTI = {
  STRIPE_PRICE_ID: 'price_month_new, price_month_2490',
  STRIPE_PRICE_ID_ANNUAL: 'price_year_new,price_year_249',
  STRIPE_PRICE_ID_USD: 'price_month_new,price_month_usd_old',
  STRIPE_PRICE_ID_ANNUAL_USD: 'price_year_new',
};

function setEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string>>): void {
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}

const input = (plan: 'monthly' | 'annual', uiLocale = 'pt-BR') => ({
  userId: 'user-1',
  plan,
  clientReferenceId: 'ref',
  customerEmail: 'qa@jarvi.test',
  uiLocale,
  successUrl: 'https://app.jarvi.life/?checkout=success',
  cancelUrl: 'https://app.jarvi.life/',
});

describe('checkout price and currency', () => {
  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    setEnv(MULTI);
  });
  afterEach(() => setEnv(saved));

  it('bills an en-US account in USD, with the price /prices shows', () => {
    const { sessionParams, currency } = buildCheckoutSessionParams(input('monthly', 'en-US'), {
      locale: 'en-US',
      stripe_customer_id: null,
    });
    assert.equal(currency, 'USD');
    assert.equal(sessionParams.currency, 'usd');
    assert.deepEqual(sessionParams.line_items, [{ price: 'price_month_new', quantity: 1 }]);
    assert.equal(sessionParams.locale, 'en');
    assert.equal(resolvePriceId('monthly', 'en-US').priceId, 'price_month_new');
  });

  it('bills the annual plan in USD too', () => {
    const { sessionParams } = buildCheckoutSessionParams(input('annual', 'en-US'), {
      locale: 'en-US',
      stripe_customer_id: null,
    });
    assert.equal(sessionParams.currency, 'usd');
    assert.deepEqual(sessionParams.line_items, [{ price: 'price_year_new', quantity: 1 }]);
  });

  it('bills a pt-BR account in BRL, whatever language the page was in', () => {
    const { sessionParams, currency } = buildCheckoutSessionParams(input('annual', 'en-US'), {
      locale: 'pt-BR',
      stripe_customer_id: 'cus_1',
    });
    assert.equal(currency, 'BRL');
    assert.equal(sessionParams.currency, 'brl');
    assert.equal(sessionParams.customer, 'cus_1');
    assert.equal(sessionParams.customer_email, undefined);
  });

  it('follows the stored locale, not the UI language of the request', () => {
    // Same rule as GET /prices (getUserLocale): the account's language decides.
    const { currency } = buildCheckoutSessionParams(input('monthly', 'pt-BR'), {
      locale: 'en-US',
      stripe_customer_id: null,
    });
    assert.equal(currency, 'USD');
  });

  it('stays in BRL for en-US when no USD price is configured', () => {
    setEnv({ STRIPE_PRICE_ID: MULTI.STRIPE_PRICE_ID, STRIPE_PRICE_ID_ANNUAL: MULTI.STRIPE_PRICE_ID_ANNUAL });
    assert.equal(billingCurrencyFor('en-US'), 'BRL');
    const { sessionParams } = buildCheckoutSessionParams(input('monthly', 'en-US'), {
      locale: 'en-US',
      stripe_customer_id: null,
    });
    assert.equal(sessionParams.currency, 'brl');
  });

  it('refuses a plan without a price id', () => {
    setEnv({ STRIPE_PRICE_ID: MULTI.STRIPE_PRICE_ID });
    assert.throws(() => buildCheckoutSessionParams(input('annual'), { locale: 'pt-BR', stripe_customer_id: null }));
  });

  it('starts no trial: the 7 days are the sign-up trial, not a checkout trial', () => {
    const { sessionParams } = buildCheckoutSessionParams(input('monthly'), { locale: 'pt-BR', stripe_customer_id: null });
    assert.equal(sessionParams.subscription_data?.trial_period_days, undefined);
    assert.equal(sessionParams.subscription_data?.trial_end, undefined);
  });
});
