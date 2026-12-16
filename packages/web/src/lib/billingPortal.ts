import type { Locale } from '@jarvi/shared';

const BILLING_PORTAL_URL =
  import.meta.env.VITE_STRIPE_BILLING_PORTAL_URL ||
  'https://billing.stripe.com/p/login/4gw8xg46U6RdaRO288?locale=pt-br';

/** Stripe portal in the UI language (pt-BR keeps the URL exactly as configured). */
export function billingPortalUrl(locale: Locale): string {
  if (locale === 'pt-BR') return BILLING_PORTAL_URL;
  try {
    const url = new URL(BILLING_PORTAL_URL);
    url.searchParams.set('locale', 'en');
    return url.toString();
  } catch {
    return BILLING_PORTAL_URL;
  }
}
