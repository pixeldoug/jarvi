import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiClient } from '../lib/apiClient';
import { billingPortalUrl } from '../lib/billingPortal';
import { CHECKOUT_RETURN_PARAM } from '../lib/plans';
import { useAuth } from '../contexts/AuthContext';
import { useFormat } from '../i18n';
import { useCheckoutReference } from './useCheckoutReference';

export type CheckoutPlan = 'monthly' | 'annual';

interface CheckoutResponse {
  url?: string;
  /** The address Stripe sends the buyer back to. Older servers omit it. */
  returnOrigin?: string;
}

/** Longer than this and the click falls through to the reserve link. */
const CHECKOUT_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('the request timed out')), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The billing portal of the user's own Stripe customer (no login step); the
 * static portal link, which asks for the e-mail, when that can't be opened.
 */
async function openBillingPortal(fallbackUrl: string): Promise<void> {
  try {
    const data = await withTimeout(
      apiClient.post<{ url?: string }>('/api/subscriptions/portal', { returnUrl: window.location.href }),
      CHECKOUT_TIMEOUT_MS,
    );
    if (data?.url?.startsWith('https://')) {
      window.location.assign(data.url);
      return;
    }
  } catch {
    // the static link below
  }
  window.location.assign(fallbackUrl);
}

/** The Payment Link signed for this user; '' when it can't be trusted to link the purchase. */
function signedPaymentLink(base: string, reference: string | null, email: string | undefined): string {
  if (!base || !reference) return '';
  try {
    const url = new URL(base);
    url.searchParams.set('client_reference_id', reference);
    if (email) url.searchParams.set('prefilled_email', email);
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * Opens Stripe Checkout for a plan, in this tab.
 *
 * The checkout is created by the server (`POST /api/subscriptions/checkout`)
 * from the same price id and currency `GET /prices` shows, so what the card
 * says is what Stripe charges. Stripe then returns to `/?checkout=success`.
 *
 * The plan's static Payment Link is only a reserve, for when the server can't
 * make a checkout that comes back to this address (an older server, a failed
 * request). A user who already has a subscription goes to the billing portal
 * instead of buying a second one.
 */
export function useCheckout(enabled = true): {
  start: (plan: CheckoutPlan, paymentLink: string) => Promise<void>;
  /** The plan whose checkout is opening. */
  pending: CheckoutPlan | null;
  /** The plan whose checkout could not be opened (the button offers to retry). */
  failed: CheckoutPlan | null;
} {
  const { user } = useAuth();
  const { locale } = useFormat();
  const { reference } = useCheckoutReference(enabled);
  const [pending, setPending] = useState<CheckoutPlan | null>(null);
  const [failed, setFailed] = useState<CheckoutPlan | null>(null);

  // Back from Stripe with the browser's Back button: the page is restored as
  // it was left, with the button still busy.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(null);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const start = useCallback(
    async (plan: CheckoutPlan, paymentLink: string) => {
      setPending(plan);
      setFailed(null);

      let reason: string;
      try {
        const data = await withTimeout(
          apiClient.post<CheckoutResponse>('/api/subscriptions/checkout', {
            plan,
            successUrl: `${window.location.origin}/?${CHECKOUT_RETURN_PARAM}=success`,
            cancelUrl: window.location.href,
          }),
          CHECKOUT_TIMEOUT_MS,
        );
        // An older server sends no `returnOrigin`: its checkout still charges
        // the price and currency shown and returns to APP_URL, so use it (the
        // dollar card has no reserve link to fall back to).
        const comesBackHere = data?.returnOrigin === undefined || data.returnOrigin === window.location.origin;
        if (data?.url?.startsWith('https://') && comesBackHere) {
          window.location.assign(data.url);
          return;
        }
        reason = 'the server would not bring the buyer back to this address';
      } catch (error) {
        // Already subscribed (running or owed): manage that one, don't buy another.
        if (error instanceof ApiError && error.status === 409) {
          await openBillingPortal(billingPortalUrl(locale));
          return;
        }
        reason = error instanceof Error ? error.message : 'the request failed';
      }

      const link = signedPaymentLink(paymentLink, reference, user?.email);
      if (link) {
        console.error(`[plans] Server checkout unavailable (${reason}): opening the Payment Link instead`);
        window.location.assign(link);
        return;
      }
      console.error(`[plans] Checkout could not be opened: ${reason}`);
      setPending(null);
      setFailed(plan);
    },
    [locale, reference, user?.email],
  );

  return { start, pending, failed };
}
