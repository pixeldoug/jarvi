import { isAllowedFrontendOrigin } from '../config/frontendOrigins';

/**
 * Rules of `POST /api/subscriptions/checkout` that need no Stripe call: where
 * the buyer goes back to, and who may not buy again.
 */

const isProduction = (): boolean => process.env.NODE_ENV === 'production';

const isLocalhost = (hostname: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

/** The app's own address when the client names none: APP_URL, or localhost outside production. */
function defaultOrigin(): string | null {
  const raw = process.env.APP_URL;
  if (raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
    } catch {
      // not a URL: treated as unset
    }
  }
  return isProduction() ? null : 'http://localhost:3000';
}

function isOurs(url: URL, base: string | null): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  // A buyer is never sent to localhost after paying in production.
  if (isLocalhost(url.hostname)) return !isProduction();
  return url.origin === base || isAllowedFrontendOrigin(url.origin);
}

/**
 * Where Stripe sends the buyer after checkout. A URL sent by the client counts
 * only when it is one of our own front ends (the CORS list) or APP_URL;
 * anything else becomes APP_URL + `fallbackPath`. Null when there is no address
 * of ours to use: the caller must refuse the checkout.
 */
export function resolveReturnUrl(value: unknown, fallbackPath: string): string | null {
  const base = defaultOrigin();
  if (typeof value === 'string' && value) {
    try {
      const url = base ? new URL(value, base) : new URL(value);
      if (isOurs(url, base)) return url.toString();
    } catch {
      // fall through to the default
    }
  }
  if (!base) return null;
  const fallback = new URL(fallbackPath, base);
  return isOurs(fallback, base) ? fallback.toString() : null;
}

/**
 * A Stripe subscription that is running or owed. A new checkout would create a
 * second one, billed in parallel: that user manages the one they have. The
 * 7-day trial is `trialing` with no Stripe subscription, so it can buy.
 */
export function hasLiveSubscription(
  user: { stripe_subscription_id?: string | null; subscription_status?: string | null } | null | undefined,
): boolean {
  if (!user?.stripe_subscription_id) return false;
  return ['active', 'past_due', 'trialing'].includes(user.subscription_status ?? '');
}
