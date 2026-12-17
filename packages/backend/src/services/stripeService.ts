import Stripe from 'stripe';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { DEFAULT_LOCALE, localeCurrency, matchLocale, type Locale } from '../i18n/locale';

if (!process.env.STRIPE_SECRET_KEY) {
  console.warn('⚠️ STRIPE_SECRET_KEY not set - Stripe features will not work');
}

const stripe = process.env.STRIPE_SECRET_KEY 
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;

interface CreateSubscriptionParams {
  userId: string;
  email: string;
  name: string;
  paymentMethodId: string;
}

interface SubscriptionResult {
  customerId: string;
  subscriptionId: string;
  status: string;
  trialEndsAt: Date | null;
  clientSecret?: string | null;
}


// ============================================================================
// PRICES BY CURRENCY (docs/decisions/0005-i18n.md, docs/STRIPE_SETUP.md)
// ============================================================================

export type BillingPlan = 'monthly' | 'annual' | 'lifetime';
export type BillingCurrency = 'BRL' | 'USD';

/**
 * Env var holding each plan's Stripe price id per currency. BRL is the
 * original set; USD ones are optional. Without them, en-US users keep paying
 * in BRL.
 */
const PRICE_ID_ENV: Record<BillingPlan, Record<BillingCurrency, string>> = {
  monthly: { BRL: 'STRIPE_PRICE_ID', USD: 'STRIPE_PRICE_ID_USD' },
  annual: { BRL: 'STRIPE_PRICE_ID_ANNUAL', USD: 'STRIPE_PRICE_ID_ANNUAL_USD' },
  lifetime: { BRL: 'STRIPE_PRICE_ID_LIFETIME', USD: 'STRIPE_PRICE_ID_LIFETIME_USD' },
};

const BILLING_PLANS: BillingPlan[] = ['monthly', 'annual', 'lifetime'];

/**
 * Price ids in a plan's env var. It may list several, separated by commas:
 * the current price first, then older ones whose subscribers must still be
 * recognized (e.g. R$ 24,90 before R$ 34,90). A price with both BRL and USD
 * (Stripe currency options) can sit in both the BRL and the USD variable.
 */
const envPriceIds = (plan: BillingPlan, currency: BillingCurrency): string[] =>
  (process.env[PRICE_ID_ENV[plan][currency]] ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

/** The price new purchases use: the first id of the env var. */
const envPriceId = (plan: BillingPlan, currency: BillingCurrency): string | undefined =>
  envPriceIds(plan, currency)[0];

const toLocale = (locale: string | null | undefined): Locale => matchLocale(locale) ?? DEFAULT_LOCALE;

/**
 * Currency a user is billed in: USD for en-US when the USD monthly price is
 * configured, else BRL. Use the user's stored locale (users.locale), not the
 * request header: currency is a market decision, not a UI language.
 */
export function billingCurrencyFor(locale: string | null | undefined): BillingCurrency {
  return localeCurrency(toLocale(locale)) === 'USD' && envPriceId('monthly', 'USD') ? 'USD' : 'BRL';
}

/** Price id for `plan` in the user's billing currency (BRL fallback per plan). */
export function resolvePriceId(
  plan: BillingPlan,
  locale: string | null | undefined,
): { priceId: string | undefined; currency: BillingCurrency } {
  const currency = billingCurrencyFor(locale);
  if (currency === 'USD') {
    const usd = envPriceId(plan, 'USD');
    if (usd) return { priceId: usd, currency: 'USD' };
  }
  return { priceId: envPriceId(plan, 'BRL'), currency: 'BRL' };
}

/** Stripe-hosted pages (Checkout, Billing Portal) language. */
export function stripeLocaleFor(locale: string | null | undefined): 'pt-BR' | 'en' {
  return toLocale(locale) === 'pt-BR' ? 'pt-BR' : 'en';
}

export interface PublicPrice {
  plan: BillingPlan;
  /** Minor units (cents), as Stripe stores it. */
  amount: number;
  /** ISO 4217, upper case (`BRL`, `USD`). */
  currency: string;
  /** `month` / `year` for subscriptions, null for one-time (lifetime). */
  interval: Stripe.Price.Recurring.Interval | null;
}

const PRICE_CACHE_TTL_MS = 10 * 60 * 1000;
const priceCache = new Map<string, { price: Stripe.Price; expiresAt: number }>();

async function retrievePriceCached(priceId: string): Promise<Stripe.Price | null> {
  if (!stripe) return null;
  const cached = priceCache.get(priceId);
  if (cached && cached.expiresAt > Date.now()) return cached.price;
  const price = await stripe.prices.retrieve(priceId, { expand: ['currency_options'] });
  priceCache.set(priceId, { price, expiresAt: Date.now() + PRICE_CACHE_TTL_MS });
  return price;
}

const warnedPrices = new Set<string>();

/** One log line per problem and process: /prices is asked for on every paywall. */
function warnPriceOnce(key: string, message: string): void {
  if (warnedPrices.has(key)) return;
  warnedPrices.add(key);
  console.warn(`[stripe] ${message}: the plan is left out of /api/subscriptions/prices`);
}

/**
 * Prices to show a user, read from Stripe (amount and currency are the real
 * `price` values, never hard-coded). Cached 10 minutes per price id. Empty
 * `prices` when Stripe is not configured; a plan whose price id is missing or
 * fails to load is left out.
 */
export async function getPublicPrices(
  locale: string | null | undefined,
): Promise<{ currency: BillingCurrency; prices: PublicPrice[] }> {
  const currency = billingCurrencyFor(locale);
  if (!stripe) return { currency, prices: [] };

  const prices: PublicPrice[] = [];
  for (const plan of BILLING_PLANS) {
    const { priceId, currency: planCurrency } = resolvePriceId(plan, locale);
    if (!priceId) {
      // Lifetime is optional; without monthly or annual the web shows its fallback.
      if (plan !== 'lifetime') {
        warnPriceOnce(`${plan}:missing`, `No Stripe price id for the ${plan} plan (${PRICE_ID_ENV[plan].BRL} is empty)`);
      }
      continue;
    }
    try {
      const price = await retrievePriceCached(priceId);
      if (!price || price.unit_amount == null || price.active === false) {
        if (plan !== 'lifetime') {
          warnPriceOnce(`${priceId}:unusable`, `Stripe price ${priceId} (${plan}) is archived or has no amount`);
        }
        continue;
      }
      // A multi-currency price: the amount in the user's currency when it has one.
      const option = price.currency_options?.[planCurrency.toLowerCase()];
      const inOption = option?.unit_amount != null && price.currency.toUpperCase() !== planCurrency;
      prices.push({
        plan,
        amount: inOption ? (option.unit_amount as number) : price.unit_amount,
        currency: inOption ? planCurrency : price.currency.toUpperCase(),
        interval: price.recurring?.interval ?? null,
      });
    } catch (error) {
      console.error(`[stripe] Failed to load price for ${plan}:`, {
        priceId,
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
  return { currency, prices };
}

/**
 * Stripe Checkout (subscription mode) for a monthly or annual plan, in the
 * user's billing currency and language. `client_reference_id` is the same
 * signed reference the Payment Links use, so checkout.session.completed links
 * it to the user exactly like a Payment Link purchase.
 */
export interface CheckoutSessionInput {
  userId: string;
  plan: Exclude<BillingPlan, 'lifetime'>;
  clientReferenceId: string;
  customerEmail?: string;
  /** UI language of the request (Stripe page language). */
  uiLocale: string | null | undefined;
  successUrl: string;
  cancelUrl: string;
}

/**
 * The Stripe Checkout parameters for a user: the same price id and currency
 * `GET /prices` shows them (resolvePriceId on the stored users.locale).
 * Pure, so the price/currency rule can be tested without Stripe.
 */
export function buildCheckoutSessionParams(
  params: CheckoutSessionInput,
  user: Pick<UserWithStripeInfo, 'locale' | 'stripe_customer_id'> | null,
): { sessionParams: Stripe.Checkout.SessionCreateParams; currency: BillingCurrency } {
  const { priceId, currency } = resolvePriceId(params.plan, user?.locale);
  if (!priceId) {
    throw new Error(`No Stripe price configured for plan "${params.plan}"`);
  }
  return {
    currency,
    sessionParams: {
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      // Explicit, so a multi-currency price bills in the user's currency
      // whatever country Stripe sees. A Payment Link can't do this: it picks
      // the currency from the buyer's location (a US$ card shown in Brazil
      // was charged in R$).
      currency: currency.toLowerCase(),
      client_reference_id: params.clientReferenceId,
      locale: stripeLocaleFor(params.uiLocale),
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
      ...(user?.stripe_customer_id
        ? { customer: user.stripe_customer_id }
        : params.customerEmail
          ? { customer_email: params.customerEmail }
          : {}),
      subscription_data: { metadata: { userId: params.userId } },
      metadata: { userId: params.userId },
    },
  };
}

export async function createCheckoutSession(
  params: CheckoutSessionInput,
): Promise<{ url: string; currency: BillingCurrency }> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const user = await getUserById(params.userId);
  const { sessionParams, currency } = buildCheckoutSessionParams(params, user);
  const session = await stripe.checkout.sessions.create(sessionParams);

  if (!session.url) {
    throw new Error('Stripe did not return a checkout URL');
  }
  return { url: session.url, currency };
}

/**
 * Create a Stripe customer and subscription.
 *
 * If the user is currently in an internal trial (`subscription_status=trialing`)
 * and `trial_ends_at` is in the future, we mirror that end date into Stripe by
 * setting `trial_end` (so we don't grant extra trial time).
 */
export async function createCustomerWithSubscription(
  params: CreateSubscriptionParams
): Promise<SubscriptionResult> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const existingUser = await getUserById(params.userId);
  // USD for en-US users when STRIPE_PRICE_ID_USD is set, else the BRL price.
  const { priceId, currency } = resolvePriceId('monthly', existingUser?.locale);
  if (!priceId) {
    throw new Error('STRIPE_PRICE_ID not configured');
  }
  const internalTrialEndsAt =
    existingUser?.subscription_status === 'trialing' && existingUser.trial_ends_at
      ? new Date(existingUser.trial_ends_at)
      : null;

  const shouldUseInternalTrialEnd =
    internalTrialEndsAt &&
    !Number.isNaN(internalTrialEndsAt.getTime()) &&
    internalTrialEndsAt.getTime() > Date.now();

  // 1. Create Stripe Customer
  const customer = await stripe.customers.create({
    email: params.email,
    name: params.name,
    payment_method: params.paymentMethodId,
    invoice_settings: {
      default_payment_method: params.paymentMethodId,
    },
    metadata: {
      userId: params.userId,
    },
    // Language of Stripe e-mails/receipts for this customer.
    preferred_locales: [stripeLocaleFor(existingUser?.locale)],
  });

  // 2. Create Subscription (mirror internal trial end if applicable)
  const subscriptionParams: Stripe.SubscriptionCreateParams = {
    customer: customer.id,
    items: [{ price: priceId }],
    // The price may carry several currencies: bill in the user's.
    currency: currency.toLowerCase(),
    payment_settings: {
      save_default_payment_method: 'on_subscription',
    },
    metadata: {
      userId: params.userId,
    },
  };

  if (shouldUseInternalTrialEnd) {
    subscriptionParams.trial_end = Math.floor(internalTrialEndsAt.getTime() / 1000);
  } else {
    // No trial: generate an invoice/payment intent that can be confirmed client-side (SCA).
    subscriptionParams.payment_behavior = 'default_incomplete';
    subscriptionParams.expand = ['latest_invoice.payment_intent'];
  }

  const subscription = await stripe.subscriptions.create(subscriptionParams);

  const trialEndsAt = subscription.trial_end
    ? new Date(subscription.trial_end * 1000)
    : null;

  // Stripe types can vary by API version; keep this extraction resilient.
  const clientSecret =
    (subscription as any)?.latest_invoice?.payment_intent?.client_secret ?? null;

  // 3. Update user in database
  await updateUserSubscription(params.userId, {
    stripeCustomerId: customer.id,
    stripeSubscriptionId: subscription.id,
    subscriptionStatus: subscription.status,
    trialEndsAt: trialEndsAt ?? undefined,
  });

  return {
    customerId: customer.id,
    subscriptionId: subscription.id,
    status: subscription.status,
    trialEndsAt,
    clientSecret,
  };
}

/**
 * Cancel a user's subscription
 */
export async function cancelSubscription(userId: string): Promise<void> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const user = await getUserById(userId);
  if (!user?.stripe_subscription_id) {
    throw new Error('User has no active subscription');
  }

  await stripe.subscriptions.cancel(user.stripe_subscription_id);

  await updateUserSubscription(userId, {
    subscriptionStatus: 'canceled',
  });
}

/**
 * Cancel a user's Stripe subscription as part of account deletion.
 * Unlike `cancelSubscription`, this is a no-op when there is no subscription
 * and does NOT update the DB (the user row is about to be deleted anyway).
 * Throws only on unexpected Stripe errors.
 */
export async function cancelSubscriptionForDeletion(userId: string): Promise<void> {
  if (!stripe) return; // Stripe not configured — skip silently

  const user = await getUserById(userId);
  if (!user?.stripe_subscription_id) return; // Nothing to cancel

  try {
    await stripe.subscriptions.cancel(user.stripe_subscription_id);
    console.log(`✅ Stripe subscription ${user.stripe_subscription_id} cancelled for account deletion (user ${userId})`);
  } catch (err: any) {
    // If Stripe says the subscription is already cancelled/doesn't exist, that's fine.
    if (err?.statusCode === 404 || err?.code === 'resource_missing') return;
    throw err;
  }
}

type PlanType = 'monthly' | 'annual' | 'lifetime' | null;

/** Plan of a Stripe price id, in any configured currency (BRL or USD), old or new price. */
function detectPlanType(priceId: string | undefined | null): PlanType {
  if (!priceId) return null;
  for (const plan of BILLING_PLANS) {
    if (envPriceIds(plan, 'BRL').includes(priceId) || envPriceIds(plan, 'USD').includes(priceId)) return plan;
  }
  return null;
}

/**
 * Get subscription status from Stripe
 */
export async function getSubscriptionStatus(userId: string): Promise<{
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  trialExtended: boolean;
  planType: PlanType;
}> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const user = await getUserById(userId);
  if (!user) {
    return { status: 'none', trialEndsAt: null, currentPeriodEnd: null, trialExtended: false, planType: null };
  }

  const trialExtended = !!(user.trial_extended);

  // No Stripe subscription yet: fall back to internal trial (if any)
  if (!user.stripe_subscription_id) {
    // A comped account can be marked active without a Stripe subscription.
    // Canceled and past_due stay limited to non-production simulations.
    if (
      user.subscription_status === 'active' ||
      (process.env.NODE_ENV !== 'production' &&
        ['canceled', 'past_due'].includes(user.subscription_status))
    ) {
      return {
        status: user.subscription_status,
        trialEndsAt: null,
        currentPeriodEnd: null,
        trialExtended,
        planType: 'monthly',
      };
    }

    const trialEnd = user.trial_ends_at ? new Date(user.trial_ends_at) : null;
    const isTrialing =
      user.subscription_status === 'trialing' &&
      trialEnd &&
      !Number.isNaN(trialEnd.getTime()) &&
      trialEnd.getTime() > Date.now();

    if (isTrialing) {
      return {
        status: 'trialing',
        trialEndsAt: trialEnd,
        currentPeriodEnd: trialEnd,
        trialExtended,
        planType: null,
      };
    }

    // Trial expired (or invalid) – normalize to none for API consumers.
    if (user.subscription_status === 'trialing') {
      await updateUserSubscription(userId, { subscriptionStatus: 'none' });
    }

    return { status: 'none', trialEndsAt: null, currentPeriodEnd: null, trialExtended, planType: null };
  }

  const subscription = await stripe.subscriptions.retrieve(
    user.stripe_subscription_id,
    { expand: ['items.data'] }
  );

  // Get current_period_end and price ID from the first subscription item
  const firstItem = subscription.items?.data?.[0];
  const currentPeriodEnd = firstItem?.current_period_end 
    ? new Date(firstItem.current_period_end * 1000)
    : null;
  const planType = detectPlanType(firstItem?.price?.id);

  const trialEndsAt = subscription.trial_end
    ? new Date(subscription.trial_end * 1000)
    : null;

  // Keep DB in sync so middleware can rely on it.
  if (subscription.status && subscription.status !== user.subscription_status) {
    await updateUserSubscription(userId, {
      subscriptionStatus: subscription.status,
      trialEndsAt: trialEndsAt ?? undefined,
    });
  }

  return {
    status: subscription.status,
    trialEndsAt,
    currentPeriodEnd,
    trialExtended: !!(user.trial_extended),
    planType,
  };
}

/**
 * Sync a user's subscription status in our DB by pulling the live state from Stripe.
 *
 * Used by webhooks (after linking IDs) and by the `requireActiveSubscription` middleware
 * as an auto-heal path when the DB row is stale (e.g., webhook events arrived out of order
 * or a zero-value invoice didn't trigger `invoice.payment_succeeded`).
 *
 * Returns the Stripe subscription status, or `null` if syncing was not possible.
 */
export async function syncSubscriptionFromStripe(
  userId: string,
  subscriptionId: string
): Promise<string | null> {
  if (!stripe) return null;

  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['items.data'],
    });

    const trialEndsAt = subscription.trial_end
      ? new Date(subscription.trial_end * 1000)
      : null;

    await updateUserSubscription(userId, {
      subscriptionStatus: subscription.status,
      trialEndsAt: trialEndsAt ?? undefined,
    });

    return subscription.status;
  } catch (error) {
    console.error('Failed to sync subscription from Stripe:', {
      userId,
      subscriptionId,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    return null;
  }
}

/** Statuses of a subscription that is still the user's: paid, in a Stripe trial, or owed. */
const LIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'];

/**
 * The subscription to keep among a customer's, leaving out `excludeId`: the
 * best status first (active, then trialing, then past_due), the newest among
 * equals. Null when none is live.
 */
export function pickLiveSubscription(
  subscriptions: Array<{ id: string; status: string; created: number }>,
  excludeId: string,
): { id: string; status: string } | null {
  const rank = (status: string) => LIVE_SUBSCRIPTION_STATUSES.indexOf(status);
  const live = subscriptions
    .filter((item) => item.id !== excludeId && rank(item.status) >= 0)
    .sort((a, b) => rank(a.status) - rank(b.status) || b.created - a.created);
  return live[0] ? { id: live[0].id, status: live[0].status } : null;
}

/**
 * Another live subscription of the customer, asked to Stripe. Used when the
 * linked one ends: a customer can hold two (a double purchase), and the end
 * of one must not turn a paying user back to Grátis. Null when there is none
 * or Stripe can't be asked.
 */
export async function findLiveSubscription(
  customerId: string,
  excludeId: string,
): Promise<{ id: string; status: string } | null> {
  if (!stripe) return null;
  try {
    const list = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 20 });
    return pickLiveSubscription(list.data, excludeId);
  } catch (error) {
    console.error('[stripe] Could not list the customer subscriptions:', {
      customerId,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    return null;
  }
}

/**
 * Create a Stripe Billing Portal session for the user to manage their subscription.
 */
export async function createPortalSession(
  userId: string,
  returnUrl: string,
  /** UI language of the request; the portal opens in it ('pt-BR' or 'en'). */
  uiLocale?: string | null
): Promise<{ url: string }> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const user = await getUserById(userId);
  if (!user?.stripe_customer_id) {
    throw new Error('User has no Stripe customer');
  }

  const session = await stripe.billingPortal.sessions.create({
    customer: user.stripe_customer_id,
    return_url: returnUrl,
    locale: stripeLocaleFor(uiLocale ?? user.locale),
  });

  return { url: session.url };
}

/**
 * Update user's subscription info in database
 */
export async function updateUserSubscription(
  userId: string,
  data: {
    stripeCustomerId?: string;
    stripeSubscriptionId?: string;
    subscriptionStatus?: string;
    trialEndsAt?: Date;
  }
): Promise<void> {
  const updates: string[] = [];
  const values: (string | Date)[] = [];
  let paramIndex = 1;

  if (data.stripeCustomerId !== undefined) {
    updates.push(
      isPostgreSQL()
        ? `stripe_customer_id = $${paramIndex++}`
        : 'stripe_customer_id = ?'
    );
    values.push(data.stripeCustomerId);
  }

  if (data.stripeSubscriptionId !== undefined) {
    updates.push(
      isPostgreSQL()
        ? `stripe_subscription_id = $${paramIndex++}`
        : 'stripe_subscription_id = ?'
    );
    values.push(data.stripeSubscriptionId);
  }

  if (data.subscriptionStatus !== undefined) {
    updates.push(
      isPostgreSQL()
        ? `subscription_status = $${paramIndex++}`
        : 'subscription_status = ?'
    );
    values.push(data.subscriptionStatus);
  }

  if (data.trialEndsAt !== undefined) {
    updates.push(
      isPostgreSQL()
        ? `trial_ends_at = $${paramIndex++}`
        : 'trial_ends_at = ?'
    );
    values.push(data.trialEndsAt.toISOString());
  }

  updates.push(
    isPostgreSQL()
      ? `updated_at = $${paramIndex++}`
      : 'updated_at = ?'
  );
  values.push(new Date().toISOString());

  values.push(userId);

  const whereClause = isPostgreSQL() ? `WHERE id = $${paramIndex}` : 'WHERE id = ?';
  const query = `UPDATE users SET ${updates.join(', ')} ${whereClause}`;

  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query(query, values);
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    await db.run(query, values);
  }
}

interface UserWithStripeInfo {
  id: string;
  email: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string;
  trial_ends_at: string | null;
  trial_extended: boolean | number | null;
  locale?: string | null;
}

/**
 * Get user by ID
 */
export async function getUserById(userId: string): Promise<UserWithStripeInfo | null> {
  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const result = await client.query(
        'SELECT id, email, stripe_customer_id, stripe_subscription_id, subscription_status, trial_ends_at, trial_extended, locale FROM users WHERE id = $1',
        [userId]
      );
      return result.rows[0] || null;
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    const result = await db.get<UserWithStripeInfo>(
      'SELECT id, email, stripe_customer_id, stripe_subscription_id, subscription_status, trial_ends_at, trial_extended, locale FROM users WHERE id = ?',
      [userId]
    );
    return result ?? null;
  }
}

interface UserBasicInfo {
  id: string;
  email: string;
  subscription_status: string;
  stripe_customer_id?: string | null;
  email_verified?: boolean | number | null;
}

/**
 * Get user by Stripe customer ID
 */
export async function getUserByStripeCustomerId(customerId: string): Promise<UserBasicInfo | null> {
  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const result = await client.query(
        'SELECT id, email, subscription_status FROM users WHERE stripe_customer_id = $1',
        [customerId]
      );
      return result.rows[0] || null;
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    const result = await db.get<UserBasicInfo>(
      'SELECT id, email, subscription_status FROM users WHERE stripe_customer_id = ?',
      [customerId]
    );
    return result ?? null;
  }
}

/**
 * Get user by email (used to map Stripe Checkout/Payment Link back to our user).
 */
export async function getUserByEmail(email: string): Promise<UserBasicInfo | null> {
  const normalized = email.trim().toLowerCase();

  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const result = await client.query(
        'SELECT id, email, subscription_status, stripe_customer_id, email_verified FROM users WHERE LOWER(email) = $1',
        [normalized]
      );
      return result.rows[0] || null;
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    const result = await db.get<UserBasicInfo>(
      'SELECT id, email, subscription_status, stripe_customer_id, email_verified FROM users WHERE LOWER(email) = ?',
      [normalized]
    );
    return result ?? null;
  }
}

/**
 * Extend the user's trial by 1 day (allowed only once).
 * Returns false if the user has already used the extension.
 */
export async function extendTrial(userId: string): Promise<{ extended: boolean }> {
  const user = await getUserById(userId);
  if (!user) throw new Error('User not found');

  if ((user as any).trial_extended) {
    return { extended: false };
  }

  const oneDayFromNow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const now = new Date().toISOString();

  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query(
        `UPDATE users SET subscription_status = 'trialing', trial_ends_at = $1, trial_extended = TRUE, updated_at = $2 WHERE id = $3`,
        [oneDayFromNow.toISOString(), now, userId]
      );
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    await db.run(
      `UPDATE users SET subscription_status = 'trialing', trial_ends_at = ?, trial_extended = 1, updated_at = ? WHERE id = ?`,
      [oneDayFromNow.toISOString(), now, userId]
    );
  }

  return { extended: true };
}

/**
 * Verify Stripe webhook signature
 */
export function verifyWebhookSignature(
  payload: Buffer,
  signature: string
): Stripe.Event {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error('STRIPE_WEBHOOK_SECRET not configured');
  }

  return stripe.webhooks.constructEvent(payload, signature, webhookSecret);
}
