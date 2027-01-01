import { checkoutEnabled, linkedIntegrations, enrolling, expose, needsSubscription, officialToken, officialVariant, subscriptionEnded } from '../services/chatgptOffer';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, Request, Response } from 'express';
import { authenticateToken } from '../middleware/auth';
import {
  createCustomerWithSubscription,
  cancelSubscription,
  getSubscriptionStatus,
  extendTrial,
  createCardSession,
  createPortalSession,
  createCheckoutSession,
  getPublicPrices,
  offerPrices,
} from '../services/stripeService';
import { createCheckoutReference } from '../services/checkoutReference';
import { FREE_LIMITS, USAGE_KINDS, getUsage, getUserPlan, usageResetsAt } from '../services/planService';
import { getUserLocale } from '../i18n/userLocale';
import { isPlaceholderWhatsappEmail } from '../controllers/authController';
import { sendError } from '../i18n/http';
import { t } from '../i18n';

const router = Router();

// Public: what a new web account gets today, for the site and the sign-up
// forms. 204 = the standard Grátis/Pro. Without a valid Stripe quote the
// amounts are left out, and checkout stays closed until Stripe answers.
router.get('/official-offer', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const variant = officialVariant();
  if (!variant) return void res.sendStatus(204);
  const quote = await offerPrices(req.query.locale === 'en-US' ? 'en-US' : 'pt-BR').catch(() => undefined);
  res.json({
    id: officialToken(variant), variant, currency: quote?.currency,
    monthly: quote?.prices.find((p) => p.plan === 'monthly')?.amount,
    annual: quote?.prices.find((p) => p.plan === 'annual')?.amount,
  });
});

/** Compares digests, so the time taken says nothing about the key or its length. */
const sameSecret = (sent: string, expected: string): boolean => {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(sent), digest(expected));
};

// Server-to-server only. The marketing proxy passes the three campaign fields
// and an opaque cookie, never oppref, account details, or a requested arm.
router.post('/offer', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const key = process.env.JARVI_CHATGPT_PROXY_KEY;
  if (!enrolling() || !key || !sameSecret(req.get('authorization') ?? '', 'Bearer ' + key)) {
    res.sendStatus(404);
    return;
  }
  try {
    const locale = req.body?.locale;
    if (locale !== 'pt-BR' && locale !== 'en-US') return void res.sendStatus(400);
    if (!req.body.visit && req.body.campaign !== process.env.JARVI_CHATGPT_CAMPAIGN) return void res.sendStatus(204);
    const { prices, currency } = await offerPrices(locale);
    const visit = await expose(req.body);
    if (!visit) return void res.sendStatus(204);
    res.json({
      ...visit, currency, campaign: process.env.JARVI_CHATGPT_CAMPAIGN,
      monthly: prices.find((p) => p.plan === 'monthly')!.amount,
      annual: prices.find((p) => p.plan === 'annual')!.amount,
    });
  } catch {
    res.sendStatus(503);
  }
});

/**
 * GET /api/subscriptions/checkout-reference
 * Signed `client_reference_id` for the Stripe Payment Links, so the checkout
 * webhook can trust which user it belongs to. The web app stopped using the
 * links; this serves tabs still open on an older version.
 */
router.get('/checkout-reference', authenticateToken, (req: Request, res: Response) => {
  if (!req.user?.id) {
    sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
    return;
  }
  res.json({ reference: createCheckoutReference(req.user.id) });
});

/**
 * GET /api/subscriptions/prices
 * Plans and prices for this user, read from Stripe (10-minute cache):
 * { currency: 'BRL'|'USD', prices: [{ plan, amount (minor units), currency, interval }] }.
 * Currency follows the stored users.locale (en-US -> USD when the USD prices
 * are configured). `prices` is empty when Stripe is not configured.
 */
router.get('/prices', authenticateToken, async (req: Request, res: Response) => {
  if (!req.user?.id) {
    sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
    return;
  }
  try {
    const locale = await getUserLocale(req.user.id);
    res.json(await (req.singlePlanOffer ? offerPrices(locale) : getPublicPrices(locale)));
  } catch (error) {
    console.error('Get prices error:', error);
    sendError(res, req, 500, 'PRICES_FAILED', 'errors.subscription.loadPricesFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * Where Stripe sends the person back. Production without APP_URL returns to the
 * published app (as the e-mails do), never to localhost. An APP_URL that is not
 * a valid HTTPS address throws, so the route fails before anyone gets to pay.
 */
const appOrigin = (): string => {
  const production = process.env.NODE_ENV === 'production';
  const url = new URL(process.env.APP_URL?.trim() || (production ? 'https://app.jarvi.life' : 'http://localhost:3000'));
  if (production && url.protocol !== 'https:') throw new Error('APP_URL must be an HTTPS address');
  return url.origin;
};

/** A client-sent redirect URL, only when it points back to the app. */
const safeAppUrl = (value: unknown, fallbackPath: string): string => {
  const origin = appOrigin();
  if (typeof value === 'string') {
    try {
      const url = new URL(value, origin);
      const isLocalDev =
        process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname);
      if (url.origin === origin || isLocalDev) return url.toString();
    } catch {
      // fall through to the default
    }
  }
  return new URL(fallbackPath, origin).toString();
};

/**
 * POST /api/subscriptions/checkout  { plan: 'monthly'|'annual', successUrl?, cancelUrl? }
 * Stripe Checkout in the user's billing currency (USD for en-US when
 * configured) and language. Returns { url, currency }. Credit cards only,
 * which the static Payment Links can't enforce.
 */
router.post('/checkout', authenticateToken, async (req: Request, res: Response) => {
  const user = req.user;
  if (!user?.id) {
    sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
    return;
  }
  const plan = req.body?.plan;
  if (plan !== 'monthly' && plan !== 'annual') {
    sendError(res, req, 400, 'INVALID_PLAN', 'errors.subscription.invalidPlan');
    return;
  }
  try {
    const result = await createCheckoutSession({
      userId: user.id,
      plan,
      clientReferenceId: createCheckoutReference(user.id),
      expectedVisit: req.singlePlanOffer?.id,
      quote: { amount: req.body?.amount, currency: req.body?.currency },
      customerEmail: user.email && !isPlaceholderWhatsappEmail(user.email) ? user.email : undefined,
      uiLocale: req.locale,
      userAgent: req.get('user-agent'),
      successUrl: safeAppUrl(req.body?.successUrl, '/?checkout=success'),
      cancelUrl: safeAppUrl(req.body?.cancelUrl, '/?checkout=cancel'),
    });
    res.json(result);
  } catch (error) {
    console.error('Create checkout session error:', error);
    sendError(res, req, 500, 'CHECKOUT_FAILED', 'errors.subscription.checkoutFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * POST /api/subscriptions/create
 * Create a new subscription and attach a payment method.
 *
 * If the user is currently in an internal trial, the trial end is mirrored into Stripe
 * (so we don't grant extra trial time).
 */
router.post('/create', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { paymentMethodId } = req.body;
    const user = req.user;

    if (!user) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    if (!paymentMethodId) {
      sendError(res, req, 400, 'PAYMENT_METHOD_REQUIRED', 'errors.subscription.paymentMethodRequired');
      return;
    }

    const result = await createCustomerWithSubscription({
      userId: user.id,
      email: user.email,
      name: user.name,
      paymentMethodId,
    });

    res.status(201).json({
      message: t(req.locale, 'common.messages.subscription.created'),
      subscription: {
        id: result.subscriptionId,
        status: result.status,
        trialEndsAt: result.trialEndsAt?.toISOString() || null,
      },
      clientSecret: result.clientSecret ?? null,
    });
  } catch (error) {
    console.error('Create subscription error:', error);
    sendError(res, req, 500, 'SUBSCRIPTION_CREATE_FAILED', 'errors.subscription.createFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * POST /api/subscriptions/cancel
 * Cancel the user's subscription
 */
router.post('/cancel', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = req.user;

    if (!user) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    await cancelSubscription(user.id, !!req.singlePlanOffer);

    res.json({
      message: t(req.locale, 'common.messages.subscription.cancelled'),
    });
  } catch (error) {
    console.error('Cancel subscription error:', error);
    sendError(res, req, 500, 'SUBSCRIPTION_CANCEL_FAILED', 'errors.subscription.cancelFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * GET /api/subscriptions/status
 * Get the user's current subscription status
 */
router.get('/status', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = req.user;

    if (!user) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const [status, plan, usage] = await Promise.all([
      getSubscriptionStatus(user.id),
      getUserPlan(user.id),
      getUsage(user.id),
    ]);

    const offer = req.singlePlanOffer;
    const now = offer && { ...offer, subscription_status: status.status, trial_ends_at: status.trialEndsAt };
    const blocked = now && needsSubscription(now);
    const offerState = !offer ? undefined : !blocked ? 'current'
      : offer.stripe_subscription_id ? 'inactive' : 'pending';
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      offerVariant: req.offerVariant,
      offerState,
      integrations: blocked ? await linkedIntegrations(user.id) : undefined,
      // Ended for good: a new paid subscription, with no second trial.
      canResubscribe: (now && blocked && subscriptionEnded(now) && checkoutEnabled()) || undefined,
      checkoutRejected: offer?.checkout_attempt === 'rejected' || undefined,
      status: status.status,
      trialEndsAt: status.trialEndsAt?.toISOString() || null,
      currentPeriodEnd: status.currentPeriodEnd?.toISOString() || null,
      isActive: offer ? !blocked : ['trialing', 'active'].includes(status.status),
      trialExtended: status.trialExtended,
      planType: status.planType,
      // Grátis / Pro and what Grátis used this month (limits are null in Pro).
      plan: offer ? (blocked ? undefined : 'pro') : plan.plan,
      usage: blocked ? undefined : Object.fromEntries(
        USAGE_KINDS.map((kind) => [
          kind,
          { used: usage[kind], limit: offer || plan.plan === 'pro' ? null : FREE_LIMITS[kind] },
        ]),
      ),
      usageResetsAt: usageResetsAt(),
    });
  } catch (error) {
    console.error('Get subscription status error:', error);
    sendError(res, req, 500, 'SUBSCRIPTION_STATUS_FAILED', 'errors.subscription.statusFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * POST /api/subscriptions/extend-trial
 * Extend the user's trial by 1 day (only once per user).
 */
router.post('/extend-trial', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = req.user;

    if (!user) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const result = await extendTrial(user.id);

    if (!result.extended) {
      sendError(res, req, 409, 'TRIAL_ALREADY_EXTENDED', 'errors.subscription.trialAlreadyExtended');
      return;
    }

    res.json({ message: t(req.locale, 'common.messages.subscription.trialExtended') });
  } catch (error) {
    console.error('Extend trial error:', error);
    sendError(res, req, 500, 'TRIAL_EXTEND_FAILED', 'errors.subscription.extendFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * POST /api/subscriptions/card
 * Stripe page to change the card of the current subscription (credit only).
 */
router.post('/card', authenticateToken, async (req: Request, res: Response) => {
  if (!req.user?.id) {
    sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
    return;
  }
  try {
    res.json(await createCardSession(req.user.id, {
      uiLocale: req.locale,
      successUrl: safeAppUrl(undefined, '/?checkout=card'),
      cancelUrl: safeAppUrl(undefined, '/'),
    }));
  } catch (error) {
    console.error('Create card session error:', error);
    sendError(res, req, 500, 'CARD_FAILED', 'errors.subscription.portalFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * POST /api/subscriptions/portal  { page?: 'plan' }
 * Create a Stripe Billing Portal session for the authenticated user.
 * `page: 'plan'` opens only the monthly/annual switch.
 */
router.post('/portal', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = req.user;

    if (!user) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const returnUrl = safeAppUrl(req.singlePlanOffer ? undefined : req.body?.returnUrl, '/');
    const { url } = await createPortalSession(user.id, returnUrl, req.locale, req.body?.page === 'plan');

    res.json({ url });
  } catch (error) {
    console.error('Create portal session error:', error);
    sendError(res, req, 500, 'PORTAL_FAILED', 'errors.subscription.portalFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

export default router;
