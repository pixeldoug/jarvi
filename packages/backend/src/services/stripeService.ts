import { getIO, hasIO } from '../utils/ioManager';
import { createCheckoutReference, verifyCheckoutReference } from './checkoutReference';
import { removeCleanup, recordOfferEvent, claimCleanup, fenceDeletion, finishCleanup, queueCleanup, type Cleanup, accountOffer, checkoutEnabled, isSinglePlan, needsSubscription, OFFER, rememberCheckout, reserveCheckout, subscriptionEnded, type AccountOffer } from './chatgptOffer';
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

/**
 * Credit cards only: Stripe refuses debit and prepaid on its own page, before
 * creating a subscription or charging. Link is off because its saved cards
 * skip this block. The option came with CREDIT_ONLY_API_VERSION, newer than the
 * SDK's default and its types. Later versions drop `payment_method_types`.
 */
const CREDIT_ONLY_API_VERSION = '2026-08-26.dahlia';
const CREDIT_ONLY = {
  payment_method_types: ['card'],
  payment_method_options: { card: { restrictions: { funding_types_blocked: ['debit', 'prepaid'] } } },
  wallet_options: { link: { display: 'never' } },
} as Pick<Stripe.Checkout.SessionCreateParams,
  'payment_method_types' | 'payment_method_options' | 'wallet_options'>;

const isCreditCard = (method: string | Stripe.PaymentMethod | null | undefined) =>
  !!method && typeof method !== 'string' && method.type === 'card' && method.card?.funding === 'credit';

/** Subscriptions that Stripe still charges. Another purchase would bill twice. */
const LIVE_SUBSCRIPTION = ['active', 'trialing', 'past_due', 'unpaid', 'paused'];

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

/** Trial offers may never use the display fallback, a one-off price or a different interval. */
export async function offerPrices(locale: string | null | undefined) {
  const { currency, prices } = await getPublicPrices(locale);
  for (const plan of ['monthly', 'annual'] as const) {
    const { priceId } = resolvePriceId(plan, locale);
    const price = priceId && await retrievePriceCached(priceId);
    const shown = prices.find((p) => p.plan === plan);
    if (!price || !price.active || price.recurring?.interval_count !== 1 ||
        price.recurring.interval !== (plan === 'monthly' ? 'month' : 'year') ||
        price.recurring.usage_type !== 'licensed' || !shown || shown.currency !== currency || shown.amount <= 0) {
      throw new Error('Unavailable recurring price');
    }
  }
  return { currency, prices: prices.filter((p) => p.plan !== 'lifetime') };
}

/**
 * Stripe Checkout (subscription mode) for a monthly or annual plan, in the
 * user's billing currency and language. `client_reference_id` is the same
 * signed reference the Payment Links use, so checkout.session.completed links
 * it to the user exactly like a Payment Link purchase.
 */
export async function createCheckoutSession(params: {
  userId: string;
  plan: Exclude<BillingPlan, 'lifetime'>;
  clientReferenceId: string;
  expectedVisit?: string;
  quote?: { amount: unknown; currency: unknown };
  customerEmail?: string;
  /** UI language of the request (Stripe page language). */
  uiLocale: string | null | undefined;
  successUrl: string;
  cancelUrl: string;
  /** Browser that opened the checkout: ad networks need it with the conversion, which the webhook reports. */
  userAgent?: string;
}): Promise<{ url: string; currency: BillingCurrency }> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const user = await getUserById(params.userId);
  const { priceId, currency } = resolvePriceId(params.plan, user?.locale);
  if (!priceId) {
    throw new Error(`No Stripe price configured for plan "${params.plan}"`);
  }

  const offer = await accountOffer(params.userId);
  const singlePlan = isSinglePlan(offer) ? offer : undefined;
  if (!user || (params.expectedVisit && singlePlan?.id !== params.expectedVisit)) {
    throw new Error('Checkout account changed');
  }
  if (!singlePlan && user.stripe_subscription_id && LIVE_SUBSCRIPTION.includes(user.subscription_status)) {
    throw new Error('Already subscribed');
  }
  // One free trial per account: whoever comes back pays when confirming.
  const resubscribe = !!singlePlan && subscriptionEnded(singlePlan);
  let attempt: string | undefined;
  if (singlePlan) {
    if (singlePlan.checkout_attempt === 'deleting' || !needsSubscription(singlePlan) || !checkoutEnabled() ||
        (!resubscribe && (singlePlan.stripe_subscription_id || singlePlan.stripe_customer_id))) {
      throw new Error('Offer checkout unavailable');
    }
    const { prices } = await offerPrices(user.locale);
    const amount = prices.find((p) => p.plan === params.plan)!.amount;
    if (params.quote?.amount !== amount || params.quote.currency !== currency) {
      throw new Error('Refresh prices before checkout');
    }
    // A return from Checkout is not proof of payment or abandonment. Reopen
    // the same session, or expire it before allowing a different interval.
    const previous = singlePlan.checkout_session
      ? await stripe.checkout.sessions.retrieve(singlePlan.checkout_session) : null;
    // The checkout of the subscription that ended is settled. Any other completed one still waits for its webhook.
    const settled = resubscribe && previous?.status === 'complete' &&
      (typeof previous.subscription === 'string' ? previous.subscription : previous.subscription?.id) === singlePlan.stripe_subscription_id;
    if (previous && !settled && previous.status !== 'expired' && previous.status !== 'open') throw new Error('Waiting for checkout confirmation');
    if (previous?.status === 'open') {
      if (previous.id === singlePlan.checkout_session && previous.metadata?.userId === user.id &&
          previous.metadata.offer === OFFER && previous.metadata.variant === singlePlan.variant &&
          isResubscribe(previous) === resubscribe && previous.metadata.price === priceId && previous.currency === currency.toLowerCase() && previous.url) {
        return { url: previous.url, currency };
      }
      await stripe.checkout.sessions.expire(previous.id);
    }
    if (singlePlan.checkout_attempt && singlePlan.checkout_attempt !== 'rejected' && !previous) {
      attempt = singlePlan.checkout_attempt;
      // A lost response can be replayed only within the provider's idempotency window.
      if (Date.now() - Number(attempt) >= 86400_000) throw new Error('Reconcile checkout before retry');
    } else {
      attempt = String(Date.now());
      if (!await reserveCheckout(singlePlan, attempt)) throw new Error('Concurrent checkout');
    }
  }
  const metadata: Stripe.MetadataParam = singlePlan
    ? { userId: params.userId, offer: OFFER, variant: singlePlan.variant, price: priceId, ...(resubscribe ? { resubscribe: 'true' } : {}) }
    : { userId: params.userId };
  const request: Stripe.Checkout.SessionCreateParams = {
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    // Explicit, so a multi-currency price bills in the user's currency
    // whatever country Stripe sees.
    currency: currency.toLowerCase(),
    client_reference_id: attempt ? createCheckoutReference(params.userId, Number(attempt)) : params.clientReferenceId,
    ...CREDIT_ONLY,
    payment_method_collection: 'always',
    locale: stripeLocaleFor(params.uiLocale),
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    ...(user?.stripe_customer_id
      ? { customer: user.stripe_customer_id }
      : params.customerEmail
        ? { customer_email: params.customerEmail }
        : {}),
    subscription_data: { metadata, ...(singlePlan?.variant === 'C' && !resubscribe ? { trial_period_days: 7 } : {}) },
    // Session only: Stripe copies nothing from here to the subscription.
    metadata: singlePlan && params.userAgent ? { ...metadata, userAgent: params.userAgent.slice(0, 500) } : metadata,
  };
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create(request, {
      apiVersion: CREDIT_ONLY_API_VERSION,
      ...(attempt ? { idempotencyKey: OFFER + ':' + params.userId + ':' + attempt } : {}),
    });
  } catch (error) {
    // Same attempt, other terms (another plan or language): Stripe made the first
    // session and we never got its answer. Find it, then reopen or replace it.
    const lost = singlePlan && attempt && (error as { type?: string }).type === 'StripeIdempotencyError'
      ? await lostCheckout(params.userId, attempt) : undefined;
    if (!singlePlan || !attempt || !lost) throw error;
    await rememberCheckout(singlePlan.id, attempt, lost);
    return createCheckoutSession(params);
  }
  if (singlePlan && attempt) await rememberCheckout(singlePlan.id, attempt, session.id);

  if (!session.url) {
    throw new Error('Stripe did not return a checkout URL');
  }
  return { url: session.url, currency };
}

/** The session of a reservation that was never recorded, by its signed reference. */
async function lostCheckout(userId: string, attempt: string): Promise<string | undefined> {
  const reference = createCheckoutReference(userId, Number(attempt));
  const started = Math.floor(Number(attempt) / 1000) - 60;
  for await (const session of stripe!.checkout.sessions.list({ created: { gte: started }, limit: 100 })) {
    if (session.client_reference_id === reference) return session.id;
  }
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
  const directOffer = existingUser?.offer_v2_visit_id ? await accountOffer(params.userId) : undefined;
  if (!existingUser || (existingUser.offer_v2_visit_id && directOffer?.variant !== 'A')) {
    throw new Error('Direct subscription unavailable');
  }
  if (!isCreditCard(await stripe.paymentMethods.retrieve(params.paymentMethodId))) {
    throw new Error('Only credit cards are accepted');
  }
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

  // A can still use the original authenticated direct purchase route without
  // a Checkout Session. Never make a successful creation look retryable.
  if (directOffer) {
    await recordOfferEvent(directOffer.id, 'direct_subscription', subscription.id, subscription.created * 1000)
      .catch(() => console.error('[chatgpt_pro_v2] Reconcile direct subscription', subscription.id));
  }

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

/** Set by createCheckoutSession, never by the client. */
const isResubscribe = (session: Stripe.Checkout.Session) => session.metadata?.resubscribe === 'true';

function matchesTrialTerms(variant: 'B' | 'C', session: Stripe.Checkout.Session, sub: Stripe.Subscription) {
  if (variant === 'B' || isResubscribe(session)) {
    return session.payment_status === 'paid' && (session.amount_total ?? 0) > 0 &&
      !sub.trial_start && !sub.trial_end && sub.status !== 'trialing';
  }
  return session.payment_method_collection === 'always' && session.payment_method_types?.length === 1 &&
    session.payment_method_types[0] === 'card' && session.amount_total === 0 &&
    !!sub.trial_start && !!sub.trial_end && sub.trial_end - sub.trial_start === 7 * 86400 &&
    isCreditCard(sub.default_payment_method);
}

/**
 * The Stripe page opened on the monthly plan offers the annual one (the price's
 * upsell). Then the subscription has the annual price, while the session still
 * names the monthly one. Any listed id counts: prices may change while the page is open.
 */
function boughtOfferedPrice(session: Stripe.Checkout.Session, priceId: string) {
  const opened = session.metadata?.price ?? '';
  if (priceId === opened) return true;
  return (['BRL', 'USD'] as const).some((currency) =>
    session.currency === currency.toLowerCase() &&
    envPriceIds('monthly', currency).includes(opened) && envPriceIds('annual', currency).includes(priceId));
}

/**
 * Confirm the server-created session and its subscription before granting paid access in B or a trial in C.
 * Never infer this from a redirect, email, click id or the subscription.created race.
 */
export async function confirmOfferCheckout(
  offer: AccountOffer, userId: string, session: Stripe.Checkout.Session, subscriptionId: string, customerId: string, failedAtMs?: number,
) {
  const linked = offer.stripe_subscription_id === subscriptionId;
  if (!stripe || !isSinglePlan(offer) || session.id !== offer.checkout_session || session.mode !== 'subscription' ||
      session.status !== 'complete' || session.metadata?.offer !== OFFER || session.metadata.userId !== userId ||
      session.metadata.variant !== offer.variant || !session.metadata.price ||
      // Only a purchase made to come back may replace a subscription, and only one that ended.
      (!linked && (isResubscribe(session) ? !subscriptionEnded(offer) : offer.stripe_subscription_id)) ||
      (offer.stripe_customer_id && offer.stripe_customer_id !== customerId)) {
    throw new Error('Unconfirmed offer checkout');
  }
  const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['default_payment_method'] });
  if (sub.id !== subscriptionId || (typeof sub.customer === 'string' ? sub.customer : sub.customer.id) !== customerId ||
      sub.metadata.offer !== OFFER || sub.metadata.userId !== userId || sub.metadata.variant !== offer.variant ||
      sub.items.data.length !== 1 ||
      // Once linked, the customer may have switched plans in the portal since this checkout.
      (!linked && !boughtOfferedPrice(session, sub.items.data[0].price.id))) {
    throw new Error('Unconfirmed offer subscription');
  }
  // Never compensate an already accepted subscription on a replay (the
  // customer may have changed cards or canceled since the original event).
  const confirmed = (startedMs: number | null) => ({ startedMs, subscription: sub, plan: detectPlanType(sub.items.data[0].price.id) });
  if (linked) {
    return confirmed(offer.variant === 'C' && sub.trial_start ? sub.trial_start * 1000 : null);
  }
  const reject = async () => {
    await persistCleanup({
      visit_id: offer.id, owner_id: userId, session_id: session.id,
      subscription_id: sub.id, reason: 'rejected',
    });
    return undefined;
  };
  if (failedAtMs !== undefined) {
    if (offer.variant !== 'B' || session.payment_status !== 'unpaid') throw new Error('Unexpected payment failure');
    // A retry after cleanup skips the rejected session. Record the verified
    // failure first so the event can still be retried after a storage failure.
    if (session.livemode) await recordOfferEvent(offer.id, 'payment_failed', session.id, failedAtMs);
    return reject();
  }
  if (!matchesTrialTerms(offer.variant, session, sub)) {
    if (offer.variant === 'C' && !isResubscribe(session)) return reject();
    throw new Error('Expected a paid checkout without another trial');
  }
  // This card was already charged. Refusing it now would keep the money and
  // give nothing back, so the credit-only block has to act inside Stripe.
  if (offer.variant === 'C' && !isCreditCard(sub.default_payment_method)) {
    console.warn('[chatgpt_pro_v2] Paid with a non-credit card. Check the card block in Checkout', sub.id);
  }
  await updateUserSubscription(userId, {
    stripeCustomerId: customerId, stripeSubscriptionId: sub.id, subscriptionStatus: sub.status,
    trialEndsAt: sub.trial_end ? new Date(sub.trial_end * 1000) : undefined,
  });
  return confirmed(sub.trial_start ? sub.trial_start * 1000 : null);
}

/**
 * Cancel a user's subscription
 */
export async function cancelSubscription(userId: string, trialOnly = false): Promise<void> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const user = await getUserById(userId);
  if (!user?.stripe_subscription_id) {
    throw new Error('User has no active subscription');
  }

  // A tab can remain open across the first billing date. A trial cancellation
  // confirmation must not silently become immediate cancellation of a paid plan.
  if (trialOnly) {
    const current = await stripe.subscriptions.retrieve(user.stripe_subscription_id);
    if (current.status !== 'trialing' || !current.trial_end || current.trial_end * 1000 <= Date.now()) {
      throw new Error('Trial has ended, refresh subscription');
    }
  }
  await stripe.subscriptions.cancel(user.stripe_subscription_id);

  await updateUserSubscription(userId, {
    subscriptionStatus: 'canceled',
  });
}

/** Retry only actions tied to an authenticated deletion or a verified checkout.
 * Queue rows are independent of users so provider downtime cannot erase the obligation. */
async function runCleanup(job: Cleanup) {
  if (!stripe) throw new Error('Stripe unavailable during cleanup');
  let subscriptionId = job.subscription_id ?? undefined;
  let completed: Stripe.Checkout.Session | undefined;
  if (!subscriptionId && job.session_id) {
    const session = await stripe.checkout.sessions.retrieve(job.session_id);
    if (session.id !== job.session_id || session.metadata?.offer !== OFFER ||
        session.metadata.userId !== job.owner_id ||
        verifyCheckoutReference(session.client_reference_id, session.created * 1000) !== job.owner_id) {
      throw new Error('Cannot verify offer session during deletion');
    }
    if (session.status === 'open') {
      // If completion wins the race, retry by re-reading the session.
      await stripe.checkout.sessions.expire(session.id);
    } else if (session.status === 'complete') {
      completed = session;
      subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
      if (!subscriptionId) throw new Error('Completed checkout has no subscription');
    } else if (session.status !== 'expired') {
      throw new Error('Unknown session status');
    }
  }
  if (subscriptionId) {
    const current = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['default_payment_method'] });
    if (current.id !== subscriptionId) throw new Error('Mismatched subscription');
    if (job.reason === 'rejected' && (current.metadata?.offer !== OFFER ||
        current.metadata.userId !== job.owner_id || !['B', 'C'].includes(current.metadata.variant))) {
      throw new Error('Cannot verify rejected subscription');
    }
    if (job.reason === 'rejected' && current.metadata.variant === 'B') {
      const live = await stripe.checkout.sessions.retrieve(job.session_id!);
      if (live.id !== job.session_id || live.status !== 'complete' ||
          (typeof live.subscription === 'string' ? live.subscription : live.subscription?.id) !== subscriptionId ||
          verifyCheckoutReference(live.client_reference_id, live.created * 1000) !== job.owner_id) {
        throw new Error('Mismatched asynchronous checkout');
      }
      // A late failure must never cancel a settled B subscription. Re-read
      // each time, including after a restart or before the success webhook.
      const offer = await accountOffer(job.owner_id);
      if (offer?.stripe_subscription_id === subscriptionId) return removeCleanup(job);
      if (live.payment_status === 'paid') {
        if (offer && offer.checkout_attempt !== 'deleting') {
          const customer = typeof live.customer === 'string' ? live.customer : live.customer?.id;
          if (!customer || offer.id !== job.visit_id || offer.variant !== 'B') throw new Error('Unexpected owner');
          await confirmOfferCheckout(offer, job.owner_id, live, subscriptionId, customer);
          await recordOfferEvent(job.visit_id, 'checkout_completed', subscriptionId, (current.created ?? live.created) * 1000);
        }
        // During deletion, the deletion job owns both cancellation and history.
        return removeCleanup(job);
      }
      if (live.payment_status !== 'unpaid') throw new Error('Unexpected payment status');
    }
    // A linked B/C subscription has already passed verification, but the
    // user can be deleted between the account update and the ledger writes.
    const linked = job.reason === 'deletion' && job.subscription_id && job.session_id;
    const variant = current.metadata?.variant;
    const verified = completed && (variant === 'B' || variant === 'C') &&
      variant === completed.metadata?.variant &&
      current.items.data.length === 1 && current.items.data[0].price.id === completed.metadata.price &&
      (typeof current.customer === 'string' ? current.customer : current.customer.id) ===
        (typeof completed.customer === 'string' ? completed.customer : completed.customer?.id) &&
      matchesTrialTerms(variant, completed, current);
    if ((linked || verified) && current.metadata?.offer === OFFER && current.metadata.userId === job.owner_id &&
        (variant === 'B' || variant === 'C')) {
      // Preserve attribution without granting product access.
      await recordOfferEvent(job.visit_id, 'checkout_completed', subscriptionId, current.created * 1000);
      if (current.trial_start) await recordOfferEvent(job.visit_id, 'trial_started', job.visit_id, current.trial_start * 1000);
    }
    if (current.status !== 'canceled' && current.status !== 'incomplete_expired') {
      const canceled = await stripe.subscriptions.cancel(subscriptionId);
      if (canceled.id !== subscriptionId || canceled.status !== 'canceled') {
        throw new Error('Unconfirmed subscription cancellation');
      }
    }
  }
  await finishCleanup(job, subscriptionId);
}

async function persistCleanup(job: Cleanup) {
  await queueCleanup(job);
  try {
    await runCleanup(job);
  } catch {
    // A worker will retry, including after a restart. No second checkout yet.
    console.error('[chatgpt_pro_v2] Stripe cleanup pending', job.reason, job.visit_id);
  }
}

export async function retryOfferCleanup() {
  if (!stripe) return;
  for (let count = 0; count < 20; count++) {
    const job = await claimCleanup();
    if (!job) return;
    try {
      await runCleanup(job);
    } catch {
      console.error('[chatgpt_pro_v2] Reconcile Stripe cleanup', job.reason, job.visit_id);
    }
  }
}

export function startOfferCleanup() {
  if (!stripe) return;
  const tick = () => void retryOfferCleanup().catch(() => console.error('[chatgpt_pro_v2] Cleanup queue unavailable'));
  tick();
  setInterval(tick, 60000).unref();
}

export async function cancelSubscriptionForDeletion(userId: string, enrolled = false): Promise<void> {
  if (enrolled) {
    const enrolledOffer = await accountOffer(userId);
    if (!enrolledOffer) throw new Error('Missing offer for deletion');
    const session = await fenceDeletion(enrolledOffer.id);
    // Read the subscription after the fence: another tab may have canceled the
    // first one and opened this session, which nothing would close.
    const offer = await accountOffer(userId);
    if (!offer) throw new Error('Missing offer for deletion');
    if (session || offer.stripe_subscription_id) {
      await persistCleanup({
        visit_id: offer.id, owner_id: userId, session_id: session,
        // After an ended subscription, the session is what can still charge.
        subscription_id: session && subscriptionEnded(offer) ? null : offer.stripe_subscription_id, reason: 'deletion',
      });
    }
    return;
  }
  if (!stripe) return;
  const user = await getUserById(userId);
  if (!user?.stripe_subscription_id) return;
  try {
    await stripe.subscriptions.cancel(user.stripe_subscription_id);
  } catch (err: any) {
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
      expectedSubscriptionId: subscriptionId,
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

/**
 * Create a Stripe Billing Portal session for the user to manage their subscription.
 */
export async function createPortalSession(
  userId: string,
  returnUrl: string,
  /** UI language of the request; the portal opens in it ('pt-BR' or 'en'). */
  uiLocale?: string | null,
  /** Open only the page that switches between monthly and annual. */
  switchPlan = false
): Promise<{ url: string }> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }

  const user = await getUserById(userId);
  if (!user?.stripe_customer_id) {
    throw new Error('User has no Stripe customer');
  }

  // The account's default portal is not Jarvi's: it has another product's plans and headline.
  const configuration = process.env.STRIPE_PORTAL_CONFIGURATION_ID?.trim();
  const request: Stripe.BillingPortal.SessionCreateParams = {
    customer: user.stripe_customer_id,
    ...(configuration ? { configuration } : {}),
    return_url: returnUrl,
    locale: stripeLocaleFor(uiLocale ?? user.locale),
  };

  // Stripe only allows switching plans in a portal that also changes the card,
  // and there debit passes. That portal opens straight on the plan page, which
  // has no card field; the main one has neither.
  const planConfiguration = process.env.STRIPE_PORTAL_PLAN_CONFIGURATION_ID?.trim();
  if (switchPlan && planConfiguration && user.stripe_subscription_id) {
    try {
      const { url } = await stripe.billingPortal.sessions.create({
        ...request,
        configuration: planConfiguration,
        flow_data: {
          type: 'subscription_update',
          subscription_update: { subscription: user.stripe_subscription_id },
          after_completion: { type: 'redirect', redirect: { return_url: returnUrl } },
        },
      });
      return { url };
    } catch (error) {
      // Not switchable now (a change or cancellation is already scheduled): the main portal shows it.
      if ((error as Stripe.errors.StripeError).type !== 'StripeInvalidRequestError') throw error;
      console.warn('[billing] Plan page unavailable', (error as Error).message);
    }
  }
  const session = await stripe.billingPortal.sessions.create(request);

  return { url: session.url };
}

/**
 * A Stripe page to change the card of the current subscription. The portal
 * can't refuse debit, so card changes are off there and happen here.
 */
export async function createCardSession(
  userId: string,
  params: { successUrl: string; cancelUrl: string; uiLocale: string | null | undefined },
): Promise<{ url: string }> {
  if (!stripe) {
    throw new Error('Stripe is not configured');
  }
  const user = await getUserById(userId);
  if (!user?.stripe_customer_id || !user.stripe_subscription_id || !LIVE_SUBSCRIPTION.includes(user.subscription_status)) {
    throw new Error('User has no subscription to change');
  }
  const session = await stripe.checkout.sessions.create({
    mode: 'setup',
    customer: user.stripe_customer_id,
    ...CREDIT_ONLY,
    locale: stripeLocaleFor(params.uiLocale),
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    metadata: { userId, card_for: user.stripe_subscription_id },
  }, { apiVersion: CREDIT_ONLY_API_VERSION });
  if (!session.url) {
    throw new Error('Stripe did not return a card URL');
  }
  return { url: session.url };
}

/**
 * checkout.session.completed of createCardSession: charge this card from now on.
 * `savedAt` is when the customer saved it (event time, in seconds): an older
 * event that arrives or is retried late never replaces a card saved after it.
 */
export async function applyNewCard(session: Stripe.Checkout.Session, savedAt: number): Promise<void> {
  const { userId, card_for: subscriptionId } = session.metadata ?? {};
  const intentId = typeof session.setup_intent === 'string' ? session.setup_intent : session.setup_intent?.id;
  if (!stripe || !userId || !subscriptionId || !intentId) return;
  const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
  const user = await getUserById(userId);
  // The account may have been deleted or subscribed again since the page opened.
  if (user?.stripe_subscription_id !== subscriptionId || user.stripe_customer_id !== customerId) return;
  const { payment_method: method } = await stripe.setupIntents.retrieve(intentId, { expand: ['payment_method'] });
  // Stripe's page refuses debit and prepaid. A card of unknown type ends here.
  if (!method || typeof method === 'string' || !isCreditCard(method)) {
    console.warn('[billing] New card ignored, not a credit card', subscriptionId);
    return;
  }
  const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] });
  if (!LIVE_SUBSCRIPTION.includes(sub.status)) return;
  if (Number(sub.metadata?.card_saved_at ?? 0) > savedAt) return;
  await stripe.subscriptions.update(subscriptionId, {
    default_payment_method: method.id, metadata: { card_saved_at: String(savedAt) },
  });
  // The charge that failed on the old card doesn't wait for Stripe's next attempt.
  const invoice = sub.latest_invoice;
  if (!['past_due', 'unpaid'].includes(sub.status) || !invoice || typeof invoice === 'string' || invoice.status !== 'open') return;
  try {
    await stripe.invoices.pay(invoice.id!, { payment_method: method.id });
  } catch (error) {
    // Declined: invoice.payment_failed follows and the account stays past due.
    if ((error as Stripe.errors.StripeError).statusCode !== 402) throw error;
  }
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
    expectedSubscriptionId?: string;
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

  let whereClause = isPostgreSQL() ? `WHERE id = $${paramIndex}` : 'WHERE id = ?';
  // A newer checkout can replace the subscription during the Stripe request.
  if (data.expectedSubscriptionId) {
    values.push(data.expectedSubscriptionId);
    whereClause += isPostgreSQL() ? ` AND stripe_subscription_id = $${paramIndex + 1}` : ' AND stripe_subscription_id = ?';
  }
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
  if (hasIO() && data.subscriptionStatus && !['trialing', 'active'].includes(data.subscriptionStatus)) {
    const offer = await accountOffer(userId);
    if (offer && needsSubscription(offer)) getIO().in(`user:${userId}`).disconnectSockets(true);
  }
}

interface UserWithStripeInfo {
  offer_v2_visit_id?: string | null;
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
        'SELECT id, email, stripe_customer_id, stripe_subscription_id, subscription_status, trial_ends_at, trial_extended, locale, offer_v2_visit_id FROM users WHERE id = $1',
        [userId]
      );
      return result.rows[0] || null;
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    const result = await db.get<UserWithStripeInfo>(
      'SELECT id, email, stripe_customer_id, stripe_subscription_id, subscription_status, trial_ends_at, trial_extended, locale, offer_v2_visit_id FROM users WHERE id = ?',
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
  stripe_subscription_id?: string | null;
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
        'SELECT id, email, subscription_status, stripe_subscription_id FROM users WHERE stripe_customer_id = $1',
        [customerId]
      );
      return result.rows[0] || null;
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    const result = await db.get<UserBasicInfo>(
      'SELECT id, email, subscription_status, stripe_subscription_id FROM users WHERE stripe_customer_id = ?',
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
