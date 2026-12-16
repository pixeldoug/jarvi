/**
 * Which Stripe events may write a user's subscription row.
 *
 * A user can have more than one Stripe subscription over time, on the same
 * Stripe customer: a card that was declined or a boleto that was never paid
 * leaves an `incomplete` subscription behind, which expires a day or so
 * later. The row holds one subscription (`stripe_subscription_id`), so events
 * of the others must not overwrite it. Otherwise the expiry of a dead attempt
 * would turn a paying user back to Grátis.
 */

const STARTED = ['active', 'trialing'];

/**
 * `customer.subscription.created` / `.updated`: the subscription the row
 * already holds always syncs. Another one takes its place only once it has
 * started (paid, or in a Stripe trial). An attempt that has not been paid is
 * linked by `checkout.session.completed`, when the buyer finished a checkout.
 */
export function subscriptionEventApplies(
  linkedSubscriptionId: string | null | undefined,
  event: { id: string; status: string },
): boolean {
  if (linkedSubscriptionId && linkedSubscriptionId === event.id) return true;
  return STARTED.includes(event.status);
}

/**
 * `customer.subscription.deleted` and `invoice.payment_failed` say something
 * about one subscription: they count only for the one the row holds. An event
 * that names no subscription keeps the old behaviour (it counts).
 */
export function isLinkedSubscription(
  linkedSubscriptionId: string | null | undefined,
  eventSubscriptionId: string | null,
): boolean {
  if (!eventSubscriptionId) return true;
  return linkedSubscriptionId === eventSubscriptionId;
}

const idOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
    return (value as { id: string }).id;
  }
  return null;
};

/** The subscription an invoice bills, across Stripe API versions; null for a one-off invoice. */
export function invoiceSubscriptionId(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== 'object') return null;
  const inv = invoice as {
    subscription?: unknown;
    parent?: { subscription_details?: { subscription?: unknown } | null } | null;
  };
  return idOf(inv.subscription) ?? idOf(inv.parent?.subscription_details?.subscription);
}
