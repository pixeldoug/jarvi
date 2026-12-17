/**
 * usePlanOptions - the Monthly / Annual plan cards shown by the Payments
 * settings page and the UpgradeDialog.
 *
 * Prices come from Stripe through `GET /api/subscriptions/prices`
 * (`{ currency, prices: [{ plan, amount (minor units), currency, interval }] }`)
 * and are shown with `formatCurrency`: the currency is the one Stripe
 * charges, never derived from the UI language. When the endpoint fails or
 * returns no usable prices, the cards fall back to today's BRL values
 * (R$ 34,90/mês, R$ 298,80/ano) so the paywall never shows empty.
 *
 * The buttons open a checkout the server creates for that same price
 * (`useCheckout`). The Payment Links (`VITE_STRIPE_PAYMENT_LINK_URL` /
 * `VITE_STRIPE_PAYMENT_LINK_YEARLY_URL`, `_USD` variants when the dollar
 * prices are separate) are only its reserve, and nothing checks that they
 * sell the price shown here: keep them current (docs/STRIPE_SETUP.md).
 */

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../lib/apiClient';
import { useFormat } from '../../../i18n';
import { annualSavingsPercent } from '../../../lib/plans';

export type UpsellPlanId = 'monthly' | 'annual';

interface PublicPrice {
  plan: string;
  /** Minor units (cents). */
  amount: number;
  currency: string;
  interval: string | null;
}

interface PricesResponse {
  currency?: string;
  prices?: PublicPrice[];
}

interface ResolvedPrices {
  currency: string;
  /** Minor units per month. */
  monthly: number;
  /** Minor units per year. */
  annual: number;
}

/** Today's BRL prices, shown when Stripe prices are unavailable. */
const FALLBACK_PRICES: ResolvedPrices = { currency: 'BRL', monthly: 3490, annual: 29880 };

const PAYMENT_LINKS: Record<string, Record<UpsellPlanId, string>> = {
  BRL: {
    monthly: import.meta.env.VITE_STRIPE_PAYMENT_LINK_URL || '',
    annual: import.meta.env.VITE_STRIPE_PAYMENT_LINK_YEARLY_URL || '',
  },
  // No fallback to the BRL links: a Payment Link picks its currency from the
  // buyer's location, so a US$ card opened from Brazil was charged in R$
  // (QA, 2026-12-15). Without a dollar-only link, a failed server checkout
  // offers a retry instead.
  USD: {
    monthly: import.meta.env.VITE_STRIPE_PAYMENT_LINK_URL_USD || '',
    annual: import.meta.env.VITE_STRIPE_PAYMENT_LINK_YEARLY_URL_USD || '',
  },
};

const reportedFallbacks = new Set<string>();

/**
 * The server answered, yet its prices can't be shown: the cards then show
 * numbers that are not Stripe's. Say so once per reason (a missing annual
 * price id went unnoticed in production this way). Only a warning in local
 * dev, where Stripe is usually not configured.
 */
function fallbackAfterAnswer(reason: string, data: PricesResponse): ResolvedPrices {
  if (!reportedFallbacks.has(reason)) {
    reportedFallbacks.add(reason);
    const log = import.meta.env.DEV ? console.warn : console.error;
    log(`[plans] Showing fallback prices, not Stripe's: ${reason}`, data.prices);
  }
  return FALLBACK_PRICES;
}

function resolvePrices(data: PricesResponse | undefined): ResolvedPrices {
  // Still loading, or the request failed.
  if (!data) return FALLBACK_PRICES;
  const prices = data.prices ?? [];
  const monthly = prices.find((p) => p.plan === 'monthly' && p.interval === 'month');
  const annual = prices.find((p) => p.plan === 'annual' && p.interval === 'year');
  if (!monthly || !annual) {
    return fallbackAfterAnswer(`no ${!monthly ? 'monthly' : 'annual'} price from the server`, data);
  }
  const currency = monthly.currency.toUpperCase();
  if (annual.currency.toUpperCase() !== currency || monthly.amount <= 0 || annual.amount <= 0) {
    return fallbackAfterAnswer('monthly and annual prices do not match', data);
  }
  return { currency, monthly: monthly.amount, annual: annual.amount };
}

export interface PlanOption {
  id: UpsellPlanId;
  title: string;
  chip: string | null;
  price: string;
  suffix: string | null;
  description: string;
  /** Reserve Payment Link for this plan in the displayed currency ('' when not configured). */
  paymentUrl: string;
}

/**
 * Resolved plan cards (labels in the current language, prices from Stripe).
 * `enabled` gates the prices request; the fallback prices show meanwhile.
 */
export function usePlanOptions(enabled = true): PlanOption[] {
  const { t } = useTranslation('subscription');
  const { locale, formatCurrency, formatNumber } = useFormat();

  // The billing currency follows the user's saved language on the server,
  // so a language change refetches.
  const { data } = useQuery<PricesResponse>({
    queryKey: ['subscription-prices', locale],
    queryFn: () => apiClient.get<PricesResponse>('/api/subscriptions/prices'),
    enabled,
    staleTime: 10 * 60_000,
    retry: 1,
  });

  return useMemo(() => {
    const prices = resolvePrices(data);
    const links = PAYMENT_LINKS[prices.currency] ?? PAYMENT_LINKS.BRL;
    const annualPerMonth = Math.round(prices.annual / 12);
    const savings = annualSavingsPercent(prices.monthly, prices.annual);

    // Annual first: it is the one the cards and the dialog put forward.
    return [
      {
        id: 'annual',
        title: t('plans.names.annual'),
        // "−29%", the same badge as the site's billing switch.
        chip:
          savings > 0
            ? t('plans.annualSave', { percent: formatNumber(savings / 100, { style: 'percent' }) })
            : null,
        price: formatCurrency(annualPerMonth, prices.currency),
        suffix: t('plans.perMonth'),
        description: t('plans.annualEquivalent', { price: formatCurrency(prices.annual, prices.currency) }),
        paymentUrl: links.annual,
      },
      {
        id: 'monthly',
        title: t('plans.names.monthly'),
        chip: null,
        price: formatCurrency(prices.monthly, prices.currency),
        suffix: t('plans.perMonth'),
        description: t('plans.monthlyDescription'),
        paymentUrl: links.monthly,
      },
    ];
  }, [data, t, formatCurrency, formatNumber]);
}
