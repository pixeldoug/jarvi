import { Router, Request, Response } from 'express';
import Stripe from 'stripe';
import {
  verifyWebhookSignature,
  updateUserSubscription,
  getUserByStripeCustomerId,
  getUserByEmail,
  getUserById,
  syncSubscriptionFromStripe,
  findLiveSubscription,
} from '../services/stripeService';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { verifyCheckoutReference } from '../services/checkoutReference';
import {
  invoiceSubscriptionId,
  isLinkedSubscription,
  subscriptionEventApplies,
} from '../services/subscriptionLinking';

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

/**
 * How long after an event a missing user link can still be the
 * checkout.session.completed race (seconds to minutes in practice). Past
 * that, retries can't help. Exported for tests.
 */
export const LINKING_RACE_WINDOW_SECONDS = 2 * 60 * 60;

export function isLinkingRaceStillPossible(eventCreatedSeconds: number, nowMs = Date.now()): boolean {
  return nowMs / 1000 - eventCreatedSeconds < LINKING_RACE_WINDOW_SECONDS;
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
      case 'checkout.session.completed': {
        // Payment Link / Checkout completed - map Stripe customer/subscription to user
        const session = event.data.object as Stripe.Checkout.Session;
        await handleCheckoutSessionCompleted(session);
        break;
      }

      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        // Subscription created/updated - link and sync status
        const subscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionUpserted(subscription);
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
        await handlePaymentSucceeded(invoice);
        break;
      }

      case 'invoice.payment_failed': {
        // Payment failed - notify user and update status
        const invoice = event.data.object as Stripe.Invoice;
        await handlePaymentFailed(invoice);
        break;
      }

      case 'customer.subscription.deleted': {
        // Subscription cancelled/deleted
        const subscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionDeleted(subscription);
        break;
      }

      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (error) {
    if (error instanceof WebhookRetryableError && !isLinkingRaceStillPossible(event.created)) {
      // Hours after the event, no linking event is on its way: this customer
      // has no Jarvi account (deleted, or bought without one). Retrying for
      // 3 days changes nothing and floods the logs, so acknowledge it, keep
      // the marker, and leave a line someone can act on in Stripe.
      console.error(
        `🚫 Stripe ${event.type} (id=${event.id}) for a customer no Jarvi account is linked to, ` +
          `${Math.round((Date.now() / 1000 - event.created) / 3600)} h old: not retried. ${error.message}`
      );
      res.json({ received: true, unlinked: true });
      return;
    }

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
  session: Stripe.Checkout.Session
): Promise<void> {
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
  let user: { id: string; email: string } | null = referencedUserId
    ? await getUserById(referencedUserId)
    : null;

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
  subscription: Stripe.Subscription
): Promise<void> {
  const customerId =
    typeof subscription.customer === 'string'
      ? subscription.customer
      : subscription.customer.id;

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

  // An attempt that was not paid (declined card, boleto left unpaid) must not
  // replace the subscription the user has, nor end the app trial.
  const linkedSubscriptionId = (await getUserById(user.id))?.stripe_subscription_id;
  if (!subscriptionEventApplies(linkedSubscriptionId, subscription)) {
    console.log(
      `↪️ Subscription ${subscription.id} (status=${subscription.status}) is not the one linked to ${user.email}: ignored`
    );
    return;
  }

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

/**
 * Handle payment_succeeded event
 */
async function handlePaymentSucceeded(invoice: Stripe.Invoice): Promise<void> {
  const customerId = invoice.customer as string;
  const user = await getUserByStripeCustomerId(customerId);

  if (!user) {
    // If invoice has a subscription ID it may race checkout.session.completed — retry.
    // If there is no subscription reference, the user was likely deleted — skip.
    const hasSubscription = !!(invoice as any).subscription;
    if (hasSubscription) {
      throw new WebhookRetryableError(
        `invoice.payment_succeeded received before customer ${customerId} was linked`
      );
    }
    console.log(`ℹ️ invoice.payment_succeeded for ${customerId}: user not found (already deleted?), skipping.`);
    return;
  }

  // A payment of another subscription than the linked one. While the linked
  // one is running, it stays (a second subscription says nothing about it).
  // Once it has ended, the paid one is the user's: link it, or the next sync
  // with Stripe reads the ended one and turns the user back to Grátis.
  const row = await getUserById(user.id);
  const linkedSubscriptionId = row?.stripe_subscription_id;
  const paidSubscriptionId = invoiceSubscriptionId(invoice);
  if (linkedSubscriptionId && !isLinkedSubscription(linkedSubscriptionId, paidSubscriptionId)) {
    if (['active', 'trialing'].includes(row?.subscription_status ?? '')) {
      console.log(`↪️ invoice.payment_succeeded for another subscription of ${user.email}: ignored`);
      return;
    }
    console.log(`💰 Payment succeeded for ${user.email} on ${paidSubscriptionId}: linked in place of ${linkedSubscriptionId}`);
    await updateUserSubscription(user.id, {
      stripeSubscriptionId: paidSubscriptionId as string,
      subscriptionStatus: 'active',
    });
    return;
  }

  console.log(`💰 Payment succeeded for user ${user.email}`);

  // Update subscription status to active
  await updateUserSubscription(user.id, {
    subscriptionStatus: 'active',
  });

  // TODO: Send payment confirmation email
  console.log(`📧 Would send payment confirmation email to ${user.email}`);
}

/**
 * Handle payment_failed event
 */
async function handlePaymentFailed(invoice: Stripe.Invoice): Promise<void> {
  const customerId = invoice.customer as string;
  const user = await getUserByStripeCustomerId(customerId);

  if (!user) {
    console.log(`ℹ️ invoice.payment_failed for ${customerId}: user not found (already deleted?), skipping.`);
    return;
  }

  // A failed payment of another attempt says nothing about the subscription the user has.
  const linkedSubscriptionId = (await getUserById(user.id))?.stripe_subscription_id;
  if (!isLinkedSubscription(linkedSubscriptionId, invoiceSubscriptionId(invoice))) {
    console.log(`↪️ invoice.payment_failed for another subscription of ${user.email}: ignored`);
    return;
  }

  console.log(`❌ Payment failed for user ${user.email}`);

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
async function handleSubscriptionDeleted(subscription: Stripe.Subscription): Promise<void> {
  const customerId = subscription.customer as string;
  const user = await getUserByStripeCustomerId(customerId);

  if (!user) {
    // User was likely deleted before this event arrived — nothing to do.
    console.log(`ℹ️ customer.subscription.deleted for ${customerId}: user not found (already deleted?), skipping.`);
    return;
  }

  // Only the subscription the row holds: an older one ending must not cancel a live one.
  const linkedSubscriptionId = (await getUserById(user.id))?.stripe_subscription_id;
  if (linkedSubscriptionId && !isLinkedSubscription(linkedSubscriptionId, subscription.id)) {
    console.log(`↪️ customer.subscription.deleted for another subscription of ${user.email}: ignored`);
    return;
  }

  // The customer may still pay another subscription (a double purchase): keep
  // that one instead of canceling a paying user.
  const other = await findLiveSubscription(customerId, subscription.id);
  if (other) {
    console.log(`🔁 Subscription ${subscription.id} of ${user.email} ended; ${other.id} (${other.status}) is still live: linked`);
    await updateUserSubscription(user.id, {
      stripeSubscriptionId: other.id,
      subscriptionStatus: other.status,
    });
    return;
  }

  console.log(`🗑️ Subscription cancelled for user ${user.email}`);

  // Update subscription status to canceled
  await updateUserSubscription(user.id, {
    subscriptionStatus: 'canceled',
  });

  // TODO: Send cancellation confirmation email
  console.log(`📧 Would send cancellation email to ${user.email}`);
}

export default router;
