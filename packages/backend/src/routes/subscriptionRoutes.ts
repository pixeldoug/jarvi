import { Router, Request, Response } from 'express';
import { authenticateToken } from '../middleware/auth';
import {
  createCustomerWithSubscription,
  cancelSubscription,
  getSubscriptionStatus,
  extendTrial,
  createPortalSession,
  createCheckoutSession,
  getPublicPrices,
  getUserById,
} from '../services/stripeService';
import { createCheckoutReference } from '../services/checkoutReference';
import { hasLiveSubscription, resolveReturnUrl } from '../services/checkoutReturn';
import { FREE_LIMITS, USAGE_KINDS, getUsage, getUserPlan, usageResetsAt } from '../services/planService';
import { getUserLocale } from '../i18n/userLocale';
import { isPlaceholderWhatsappEmail } from '../controllers/authController';
import { sendError } from '../i18n/http';
import { t } from '../i18n';

const router = Router();

/**
 * GET /api/subscriptions/checkout-reference
 * Signed `client_reference_id` the web app appends to the Stripe Payment Link,
 * so the checkout webhook can trust which user it belongs to.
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
    res.json(await getPublicPrices(locale));
  } catch (error) {
    console.error('Get prices error:', error);
    sendError(res, req, 500, 'PRICES_FAILED', 'errors.subscription.loadPricesFailed', undefined, {
      // Raw provider message for debugging; `error` is the text to show.
      detail: error instanceof Error ? error.message : undefined,
    });
  }
});

/**
 * POST /api/subscriptions/checkout  { plan: 'monthly'|'annual', successUrl?, cancelUrl? }
 * Stripe Checkout for the price `GET /prices` shows this user: same price id,
 * same currency (USD for en-US when configured), in their language. This is
 * what the app's Subscribe buttons open, so the price shown and the price
 * charged can't differ. Returns { url, currency, returnOrigin }: the web uses
 * `url` only when `returnOrigin` is its own address.
 * 409 ALREADY_SUBSCRIBED when the user has a subscription running or owed.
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
    // A second checkout would start a second subscription, billed in parallel.
    if (hasLiveSubscription(await getUserById(user.id))) {
      sendError(res, req, 409, 'ALREADY_SUBSCRIBED', 'errors.subscription.alreadySubscribed');
      return;
    }
    const successUrl = resolveReturnUrl(req.body?.successUrl, '/?checkout=success');
    const cancelUrl = resolveReturnUrl(req.body?.cancelUrl, '/?checkout=cancel');
    if (!successUrl || !cancelUrl) {
      // Nowhere of ours to send the buyer back to: don't take the payment.
      console.error('[checkout] No return address: the request named none of our front ends and APP_URL is not set');
      sendError(res, req, 500, 'CHECKOUT_FAILED', 'errors.subscription.checkoutFailed');
      return;
    }
    const result = await createCheckoutSession({
      userId: user.id,
      plan,
      clientReferenceId: createCheckoutReference(user.id),
      customerEmail: user.email && !isPlaceholderWhatsappEmail(user.email) ? user.email : undefined,
      uiLocale: req.locale,
      successUrl,
      cancelUrl,
    });
    res.json({ ...result, returnOrigin: new URL(successUrl).origin });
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

    await cancelSubscription(user.id);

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

    res.json({
      status: status.status,
      trialEndsAt: status.trialEndsAt?.toISOString() || null,
      currentPeriodEnd: status.currentPeriodEnd?.toISOString() || null,
      isActive: ['trialing', 'active'].includes(status.status),
      trialExtended: status.trialExtended,
      planType: status.planType,
      // Grátis / Pro and what Grátis used this month (limits are null in Pro).
      plan: plan.plan,
      usage: Object.fromEntries(
        USAGE_KINDS.map((kind) => [
          kind,
          { used: usage[kind], limit: plan.plan === 'pro' ? null : FREE_LIMITS[kind] },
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
 * POST /api/subscriptions/portal
 * Create a Stripe Billing Portal session for the authenticated user.
 */
router.post('/portal', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = req.user;

    if (!user) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    // Back to one of our own front ends, as in checkout.
    const returnUrl = resolveReturnUrl(req.body?.returnUrl, '/');
    if (!returnUrl) {
      console.error('[portal] No return address: the request named none of our front ends and APP_URL is not set');
      sendError(res, req, 500, 'PORTAL_FAILED', 'errors.subscription.portalFailed');
      return;
    }
    const { url } = await createPortalSession(user.id, returnUrl, req.locale);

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
