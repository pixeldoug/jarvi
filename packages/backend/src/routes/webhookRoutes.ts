import { checkoutUnattributed, cleanupKnown, accountOffer, isSinglePlan, OFFER, recordOfferEvent, subscriptionEnded, visitForSubscription } from '../services/chatgptOffer';
import { Router, Request, Response } from 'express';
import Stripe from 'stripe';
import {
  applyNewCard,
  verifyWebhookSignature,
  confirmOfferCheckout,
  updateUserSubscription,
  getUserByStripeCustomerId,
  getUserByEmail,
  getUserById,
  syncSubscriptionFromStripe,
} from '../services/stripeService';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { verifyCheckoutReference } from '../services/checkoutReference';
import { captureServer } from '../services/posthogService';
import { reportTrialStarted } from '../services/trialConversion';

/**
 * Record a Stripe webhook `event.id` so we don't double-apply side-effects when
 * Stripe retries the same event. Returns true on first-seen, false on duplicate.
 */
async function recordWebhookEvent(
  eventId: string,
  eventType: string
): Promise<boolean> {
  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const result = await client.query(
        `INSERT INTO processed_webhook_events (event_id, event_type)
         VALUES ($1, $2)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [eventId, eventType]
      );
      return result.rowCount ? result.rowCount > 0 : false;
    } finally {
      client.release();
    }
  }

  const db = getDatabase();
  try {
    await db.run(
      `INSERT INTO processed_webhook_events (event_id, event_type) VALUES (?, ?)`,
      [eventId, eventType]
    );
    return true;
  } catch {
    // UNIQUE constraint violation = already processed.
    return false;
  }
}

/**
 * Remove an event_id marker so Stripe's retry will actually re-run the handler.
 * Used when a handler fails with a retryable error (e.g. user not linked yet).
 */
async function forgetWebhookEvent(eventId: string): Promise<void> {
  try {
    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query('DELETE FROM processed_webhook_events WHERE event_id = $1', [eventId]);
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      await db.run('DELETE FROM processed_webhook_events WHERE event_id = ?', [eventId]);
    }
  } catch (error) {
    console.error('Failed to forget webhook event id:', eventId, error);
  }
}

/**
 * Thrown when a webhook cannot link a Stripe event to a Jarvi user yet.
 *
 * We surface this as a 500 to Stripe so the event is retried — otherwise Stripe
 * marks it as delivered and stale DB state persists forever (happens when
 * `invoice.payment_succeeded` races ahead of `checkout.session.completed`).
 */
class WebhookRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookRetryableError';
  }
}

const router = Router();

/**
 * POST /webhooks/stripe
 * Handle Stripe webhook events
 * NOTE: This route must use express.raw() middleware, not express.json()
 */
router.post('/stripe', async (req: Request, res: Response) => {
  const signature = req.headers['stripe-signature'];

  if (!signature || typeof signature !== 'string') {
    res.status(400).json({ error: 'Missing stripe-signature header' });
    return;
  }

  let event: Stripe.Event;

  try {
    event = verifyWebhookSignature(req.body, signature);
  } catch (error) {
    console.error('Webhook signature verification failed:', error);
    res.status(400).json({
      error: 'Webhook signature verification failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    return;
  }

  // Never apply test deliveries to production accounts.
  if (process.env.NODE_ENV === 'production' && !event.livemode) {
    res.json({ received: true, ignored: true });
    return;
  }

  console.log(`📩 Received Stripe webhook: ${event.type} (id=${event.id})`);

  // Idempotency guard: if we've already processed this exact event_id, ack and skip.
  // We record BEFORE running handlers so concurrent deliveries can't both run. Retries
  // after an error still re-run because `WebhookRetryableError` returns 500 and we
  // delete the marker below; other errors also bubble up as 500.
  let firstDelivery = false;
  try {
    firstDelivery = await recordWebhookEvent(event.id, event.type);
  } catch (error) {
    console.error('Failed to record webhook event id:', error);
    // Fail-open: still process the event so we don't stall if the idempotency table
    // has issues. Worst case is a duplicate apply, which handlers should tolerate.
    firstDelivery = true;
  }

  if (!firstDelivery) {
    console.log(`↩️ Duplicate webhook ${event.id} (${event.type}) – skipping`);
    res.json({ received: true, duplicate: true });
    return;
  }

  try {
    switch (event.type) {
      case 'checkout.session.async_payment_failed':
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.offer === OFFER && session.metadata.variant === 'B') {
          await handleCheckoutSessionCompleted(session, event.created, event.type === 'checkout.session.async_payment_failed');
        }
        break;
      }

      case 'checkout.session.completed': {
        // Payment Link / Checkout completed - map Stripe customer/subscription to user
        const session = event.data.object as Stripe.Checkout.Session;
        await handleCheckoutSessionCompleted(session, event.created);
        break;
      }

      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        // Subscription created/updated - link and sync status
        const subscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionUpserted(subscription, event.created);
        break;
      }

      case 'customer.subscription.trial_will_end': {
        // Trial will end in 3 days - send notification to user
        const subscription = event.data.object as Stripe.Subscription;
        await handleTrialWillEnd(subscription);
        break;
      }

      case 'invoice.payment_succeeded': {
        // Payment successful - update subscription status
        const invoice = event.data.object as Stripe.Invoice;
        await handlePaymentSucceeded(invoice, event.created);
        break;
      }

      case 'invoice.payment_failed': {
        // Payment failed - notify user and update status
        const invoice = event.data.object as Stripe.Invoice;
        await handlePaymentFailed(invoice, event.created);
        break;
      }

      case 'customer.subscription.deleted': {
        // Subscription cancelled/deleted
        const subscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionDeleted(subscription, event.created);
        break;
      }

      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (error) {
    // On failure, drop the idempotency marker so Stripe's retry will actually re-run.
    await forgetWebhookEvent(event.id);

    if (error instanceof WebhookRetryableError) {
      // Return 500 so Stripe retries (up to ~3 days). Happens when an event for
      // a user arrives before the linking event (e.g. checkout.session.completed).
      console.warn(`🔁 Webhook ${event.type} will be retried: ${error.message}`);
      res.status(500).json({
        error: 'Webhook not ready to be processed, will retry',
        message: error.message,
      });
      return;
    }
    console.error('Error processing webhook:', error);
    res.status(500).json({
      error: 'Error processing webhook',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

/**
 * Handle checkout.session.completed event
 * This is used for Stripe Payment Links / Checkout to link the Stripe customer/subscription
 * back to our user record.
 *
 * Lookup order:
 *  1. session.client_reference_id — a reference the backend signed for the
 *     signed-in user (GET /api/subscriptions/checkout-reference). Payment Links
 *     are public, so a bare or forged id is ignored: it would let anyone bind
 *     their checkout (and its later cancellation) to another user.
 *  2. session.customer_details.email / session.customer_email — fallback for
 *     direct link visits. Stripe doesn't verify that email, so it only links a
 *     verified Jarvi account that has no Stripe customer yet; it never replaces
 *     an existing one.
 */
async function handleCheckoutSessionCompleted(
  session: Stripe.Checkout.Session, created: number, failed = false
): Promise<void> {
  if (session.mode === 'setup') return applyNewCard(session, created);
  const customerId =
    typeof session.customer === 'string' ? session.customer : session.customer?.id;
  const subscriptionId =
    typeof session.subscription === 'string'
      ? session.subscription
      : (session.subscription as any)?.id;

  if (!customerId) {
    console.error('checkout.session.completed missing customer id', {
      id: session.id,
      subscription: session.subscription,
    });
    return;
  }

  if (!subscriptionId) {
    console.error('checkout.session.completed missing subscription id', {
      id: session.id,
      customer: session.customer,
    });
    return;
  }

  // 1. Signed client_reference_id (issued to the user who opened the link)
  const referencedUserId = verifyCheckoutReference(
    session.client_reference_id,
    session.created * 1000
  );
  if (session.client_reference_id && !referencedUserId) {
    console.warn('checkout.session.completed: ignoring unsigned or expired client_reference_id', {
      sessionId: session.id,
    });
  }
  if (session.metadata?.offer === OFFER && (!referencedUserId || await cleanupKnown(subscriptionId, failed || session.metadata.variant !== 'B'))) return;
  let user: { id: string; email: string } | null = referencedUserId
    ? await getUserById(referencedUserId)
    : null;

  if (session.metadata?.offer === OFFER && !user) return;
  if (user) {
    console.log(`🔗 [client_reference_id] Linking Stripe subscription for ${user.email}`);
  } else {
    // 2. Fallback: look up by email from the checkout session
    const email = session.customer_details?.email || session.customer_email || undefined;
    if (!email) {
      console.error('checkout.session.completed: no client_reference_id and no email', {
        id: session.id,
        customer: session.customer,
      });
      return;
    }
    const byEmail = await getUserByEmail(email);
    if (!byEmail) {
      console.error('checkout.session.completed: user not found by email', {
        email,
        sessionId: session.id,
      });
      return;
    }
    const emailVerified = byEmail.email_verified === true || byEmail.email_verified === 1;
    if (!emailVerified || (byEmail.stripe_customer_id && byEmail.stripe_customer_id !== customerId)) {
      console.error('checkout.session.completed: email match not safe to link', {
        sessionId: session.id,
        userId: byEmail.id,
        emailVerified,
        hasOtherCustomer: Boolean(byEmail.stripe_customer_id),
      });
      return;
    }
    user = byEmail;
    console.log(`🔗 [email fallback] Linking Stripe subscription for ${user.email}`);
  }

  const offer = await accountOffer(user.id);
  if (isSinglePlan(offer) || session.metadata?.offer === OFFER) {
    if (!referencedUserId || !isSinglePlan(offer) || session.metadata?.offer !== OFFER) return;
    // Delayed methods can complete Checkout before funds settle.
    if (offer.checkout_attempt === 'deleting') return;
    if (!failed && offer.variant === 'B' && session.payment_status === 'unpaid') return;
    const confirmed = await confirmOfferCheckout(
      offer, user.id, session, subscriptionId, customerId, failed ? created * 1000 : undefined,
    );
    if (confirmed === undefined) return;
    await recordOfferEvent(offer.id, 'checkout_completed', subscriptionId, created * 1000);
    const { startedMs } = confirmed;
    if (startedMs != null && await recordOfferEvent(offer.id, 'trial_started', offer.id, startedMs)) {
      // Not awaited: Stripe holds the person on its page until this webhook answers.
      void reportTrialStarted({ userId: user.id, session, startedMs, plan: confirmed.plan, subscription: confirmed.subscription });
    }
    return;
  }
  // Preserve the legacy linking fallback. Never attribute a conversion based on email.
  if (offer && session.mode === 'subscription' && session.status === 'complete') {
    await recordOfferEvent(offer.id, referencedUserId ? 'checkout_completed' : 'checkout_unattributed', subscriptionId, created * 1000);
  }

  await updateUserSubscription(user.id, {
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscriptionId,
  });

  // Pull the current subscription state from Stripe so `subscription_status` in DB is
  // accurate immediately — otherwise the `requireActiveSubscription` middleware (which
  // reads only from DB) will return 403 until another event updates the row.
  await syncSubscriptionFromStripe(user.id, subscriptionId);
}

/**
 * Handle customer.subscription.created / customer.subscription.updated events.
 *
 * Keeps DB `subscription_status` in sync with Stripe. Also acts as a safety net if
 * `checkout.session.completed` is delayed — if we can find the user via subscription
 * metadata or an already-linked customer, we link the subscription ID here too.
 */
async function handleSubscriptionUpserted(
  subscription: Stripe.Subscription, created: number
): Promise<void> {
  const customerId =
    typeof subscription.customer === 'string'
      ? subscription.customer
      : subscription.customer.id;

  if (subscription.metadata?.offer === OFFER && await cleanupKnown(subscription.id)) return;

  // 1. metadata.userId — set by our direct API flow (`createCustomerWithSubscription`).
  const metadataUserId = subscription.metadata?.userId;
  let user: { id: string; email: string } | null = metadataUserId
    ? await getUserById(metadataUserId)
    : null;

  // 2. Already-linked customer (most common path for Payment Link after checkout.session.completed).
  if (!user) {
    user = await getUserByStripeCustomerId(customerId);
  }

  if (!user) {
    // Linking event hasn't landed yet — ask Stripe to retry.
    throw new WebhookRetryableError(
      `customer.subscription.${subscription.id} received before user was linked to ${customerId}`
    );
  }

  const offer = await accountOffer(user.id);
  if (isSinglePlan(offer) || subscription.metadata?.offer === OFFER) {
    if (!isSinglePlan(offer) || subscription.metadata?.offer !== OFFER) return;
    if (!offer.stripe_subscription_id) throw new WebhookRetryableError('Awaiting verified Checkout');
    if (offer.stripe_subscription_id !== subscription.id || offer.stripe_customer_id !== customerId) return;
    // Ignore stale snapshots (including a delayed trialing event after cancellation).
    if (!await syncSubscriptionFromStripe(user.id, subscription.id)) {
      throw new WebhookRetryableError('Unable to refresh offer subscription');
    }
  }
  if (offer && (subscription.cancel_at_period_end || subscription.cancel_at)) {
    const visit = await visitForSubscription(subscription.id);
    if (visit?.id === offer.id) await recordOfferEvent(offer.id, 'cancel_scheduled', subscription.id, created * 1000);
  }
  if (isSinglePlan(offer)) return;

  const trialEndsAt = subscription.trial_end
    ? new Date(subscription.trial_end * 1000)
    : undefined;

  console.log(
    `🔄 Subscription sync for ${user.email}: status=${subscription.status}`
  );

  await updateUserSubscription(user.id, {
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscription.id,
    subscriptionStatus: subscription.status,
    trialEndsAt,
  });
}

/**
 * Handle trial_will_end event - 3 days before trial expires
 */
async function handleTrialWillEnd(subscription: Stripe.Subscription): Promise<void> {
  const customerId = subscription.customer as string;
  const user = await getUserByStripeCustomerId(customerId);

  if (!user) {
    throw new WebhookRetryableError(
      `trial_will_end received before customer ${customerId} was linked`
    );
  }

  console.log(`⏰ Trial ending soon for user ${user.email}`);

  // TODO: Implement email notification
  // await sendEmail({
  //   to: user.email,
  //   subject: 'Your Jarvi trial ends in 3 days',
  //   template: 'trial-ending',
  //   data: {
  //     trialEndDate: new Date(subscription.trial_end! * 1000),
  //   },
  // });

  // For now, just log the notification
  console.log(`📧 Would send trial ending email to ${user.email}`);
  console.log(`   Trial ends: ${new Date(subscription.trial_end! * 1000).toISOString()}`);
}

function invoiceSubscription(invoice: Stripe.Invoice) {
  const subscription = invoice.parent?.subscription_details?.subscription
    ?? (invoice as Stripe.Invoice & { subscription?: string }).subscription;
  return typeof subscription === 'string' ? subscription : subscription?.id;
}

/**
 * Handle payment_succeeded event
 */
async function handlePaymentSucceeded(invoice: Stripe.Invoice, created: number): Promise<void> {
  const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;
  const subscriptionId = invoiceSubscription(invoice);

  // Trials, test traffic and one-off invoices cannot grant access or count as conversions.
  if (!customerId || !subscriptionId || !invoice.livemode || !(invoice.amount_paid > 0)) return;
  // Attribute historical invoices by the verified subscription, even if the
  // account later switched subscriptions or was deleted. Never grant access here.
  const visit = await visitForSubscription(subscriptionId);
  if (visit && invoice.id && invoice.currency) {
    const paid = invoice.status_transitions?.paid_at || created;
    await recordOfferEvent(visit.id, 'payment', invoice.id, paid * 1000, invoice.amount_paid, invoice.currency);
  }
  const user = await getUserByStripeCustomerId(customerId);
  if (!user?.stripe_subscription_id) {
    if (visit) return;
    throw new WebhookRetryableError(
      `invoice.payment_succeeded received before customer ${customerId} was linked`
    );
  }

  // An invoice proves a past payment. Only the current subscription can
  // determine today's plan. Never reactivate a canceled or replaced plan.
  if (user.stripe_subscription_id === subscriptionId) {
    const status = await syncSubscriptionFromStripe(user.id, subscriptionId);
    if (!status) throw new WebhookRetryableError('Unable to refresh the linked subscription');
  }

  const offer = visit ? undefined : await accountOffer(user.id);
  if (offer && (user.stripe_subscription_id === subscriptionId
    ? !await checkoutUnattributed(subscriptionId)
    // Someone coming back: this invoice can arrive before the Checkout that links it.
    : isSinglePlan(offer) && subscriptionEnded(offer) && !await cleanupKnown(subscriptionId))) {
    throw new WebhookRetryableError('Waiting for checkout attribution');
  }
  captureServer(user.id, 'subscription_payment_succeeded', {
    source: 'backend', ...(visit && { [OFFER]: visit.variant }),
  }, user.email);

  // TODO: Send payment confirmation email
  console.log(`📧 Would send payment confirmation email to ${user.email}`);
}

/**
 * Handle payment_failed event
 */
async function handlePaymentFailed(invoice: Stripe.Invoice, created: number): Promise<void> {
  const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;
  if (!customerId) return;
  const id = invoiceSubscription(invoice);
  const visit = id && invoice.livemode ? await visitForSubscription(id) : undefined;
  if (visit && invoice.id) await recordOfferEvent(visit.id, 'payment_failed', invoice.id, created * 1000);
  const user = await getUserByStripeCustomerId(customerId);

  if (!user) {
    console.log(`ℹ️ invoice.payment_failed for ${customerId}: user not found (already deleted?), skipping.`);
    return;
  }

  console.log(`❌ Payment failed for user ${user.email}`);

  const offer = await accountOffer(user.id);
  if (offer) {
    // A historical or unrelated failure must not downgrade the current plan.
    if (!id || id !== user.stripe_subscription_id) return;
    if (invoice.livemode && !visit && !await checkoutUnattributed(id)) {
      throw new WebhookRetryableError('Waiting for checkout attribution');
    }
    // Failure delivery can lag a successful retry on the same invoice.
    if (!await syncSubscriptionFromStripe(user.id, id)) {
      throw new WebhookRetryableError('Unable to refresh failed subscription');
    }
    return;
  }

  // A failed plan switch leaves the plan already paid active: ask Stripe.
  if (id && id === user.stripe_subscription_id && await syncSubscriptionFromStripe(user.id, id)) return;

  // Update subscription status to past_due
  await updateUserSubscription(user.id, {
    subscriptionStatus: 'past_due',
  });

  // TODO: Send payment failed email
  console.log(`📧 Would send payment failed email to ${user.email}`);
}

/**
 * Handle subscription deleted event
 *
 * If the user is not found (e.g. account was already hard-deleted), we log and
 * return silently instead of throwing `WebhookRetryableError`.  There is nothing
 * to update in the DB and retrying forever would only waste Stripe retries.
 */
async function handleSubscriptionDeleted(subscription: Stripe.Subscription, created: number): Promise<void> {
  const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id;
  const user = await getUserByStripeCustomerId(customerId);
  const visit = await visitForSubscription(subscription.id);
  if (visit) {
    await recordOfferEvent(visit.id, 'canceled', subscription.id, (subscription.ended_at || created) * 1000);
  } else if (subscription.metadata?.offer === OFFER && !await cleanupKnown(subscription.id)) {
    throw new WebhookRetryableError('Awaiting checkout before cancellation');
  }
  if (user && user.stripe_subscription_id !== subscription.id && await accountOffer(user.id)) return;

  if (!user) {
    // User was likely deleted before this event arrived — nothing to do.
    console.log(`ℹ️ customer.subscription.deleted for ${customerId}: user not found (already deleted?), skipping.`);
    return;
  }

  console.log(`🗑️ Subscription cancelled for user ${user.email}`);

  // Update subscription status to canceled. A new subscription may have been
  // linked since the user was read: the write must not close that one.
  await updateUserSubscription(user.id, {
    subscriptionStatus: 'canceled',
    expectedSubscriptionId: user.stripe_subscription_id === subscription.id ? subscription.id : undefined,
  });

  // TODO: Send cancellation confirmation email
  console.log(`📧 Would send cancellation email to ${user.email}`);
}

export default router;
