// Content of the pricing page (Figma: "Preços v2 — Desktop 1440").
// Keep the table, the cards and the FAQ in step when a plan changes.
// The copy lives in messages/*.json under `v2.pricing`; this file only holds
// ids, prices and which plan includes what.

import type { Locale } from '../../../../i18n/locale';

export type Billing = 'annual' | 'monthly';

export type Currency = 'BRL' | 'USD';

type PriceTable = {
  /** Pro, billed every month. */
  monthly: number;
  /** Pro, billed once a year. */
  annual: number;
  /** "Less than … a day" on the home Pro card (a round figure above annual ÷ 365). */
  dailyUnder: number;
};

/**
 * Same prices as the app and Stripe. The yearly price per month and the
 * yearly saving are worked out from these two numbers (`annualPerMonth`,
 * `annualSaving`), never typed in.
 */
export const PRICES: Record<Currency, PriceTable> = {
  BRL: { monthly: 34.9, annual: 298.8, dailyUnder: 1 },
  USD: { monthly: 6, annual: 48, dailyUnder: 0.15 },
};

/** Pro on the yearly plan, per month: the yearly price ÷ 12, in cents. */
export function annualPerMonth(prices: PriceTable): number {
  return Math.round((prices.annual * 100) / 12) / 100;
}

/**
 * Whole-percent saving of the yearly price over twelve monthly ones, rounded
 * like the app's annual card (`annualSavingsPercent` in
 * packages/web/src/lib/plans.ts; change both together): R$ 298,80 against
 * 12 × R$ 34,90 is 29; US$ 48 against 12 × US$ 6 is 33. The two currencies
 * differ because the dollar prices are set on their own, not converted.
 */
export function annualSavingsPercent(prices: PriceTable): number {
  if (!(prices.monthly > 0) || !(prices.annual > 0)) return 0;
  return Math.max(0, Math.round((1 - prices.annual / (prices.monthly * 12)) * 100));
}

/** The yearly saving as the site and the app show it ("−29%"); '' when there is none. */
export function annualSaving(prices: PriceTable, locale: Locale): string {
  const percent = annualSavingsPercent(prices);
  if (percent <= 0) return '';
  return `−${new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(percent / 100)}`;
}

/** Default currency of a page: reais in pt-BR, dollars in en-US. */
export function currencyForLocale(locale: Locale): Currency {
  return locale === 'pt-BR' ? 'BRL' : 'USD';
}

/** Money in the page's language: "R$ 24,90", "US$ 4" (pt-BR); "$4", "R$24.90" (en-US). */
export function formatMoney(amount: number, currency: Currency, locale: Locale): string {
  const digits = Number.isInteger(amount) ? 0 : 2;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
}

/** Keys of `v2.pricing.features.free`. */
export const FREE_FEATURES = [
  'limits',
  'organize',
  'aiEditing',
  'chats',
  'recordings',
  'devices',
] as const;

/** Keys of `v2.pricing.features.pro`. */
export const PRO_FEATURES = [
  'everythingFree',
  'whatsapp',
  'assistants',
  'memory',
  'reminders',
  'appleWatch',
] as const;

/**
 * `true` = check, `false` = not included, `'text'` = a limit whose copy is
 * `v2.pricing.rows.<id>.free` / `.pro` (such as "15 por mês").
 */
export type PlanValue = boolean | 'text';

export type ComparisonRowId =
  | 'newTasks'
  | 'newNotes'
  | 'whatsapp'
  | 'aiAssistants'
  | 'recordings'
  | 'categoriesDates'
  | 'recurrence'
  | 'aiEditing'
  | 'chat'
  | 'memory'
  | 'reminders'
  | 'themes'
  | 'webMobile'
  | 'appleWatch'
  | 'sync';

export type ComparisonRow = {
  id: ComparisonRowId;
  free: PlanValue;
  pro: PlanValue;
};

export type ComparisonGroup = {
  /** Key of `v2.pricing.groups`. */
  id: 'capture' | 'manage' | 'devices';
  rows: ComparisonRow[];
};

export const COMPARISON: ComparisonGroup[] = [
  {
    id: 'capture',
    rows: [
      { id: 'newTasks', free: 'text', pro: 'text' },
      { id: 'newNotes', free: 'text', pro: 'text' },
      { id: 'whatsapp', free: false, pro: true },
      { id: 'aiAssistants', free: false, pro: 'text' },
      { id: 'recordings', free: 'text', pro: 'text' },
    ],
  },
  {
    id: 'manage',
    rows: [
      { id: 'categoriesDates', free: true, pro: true },
      { id: 'recurrence', free: true, pro: true },
      { id: 'aiEditing', free: true, pro: true },
      { id: 'chat', free: 'text', pro: 'text' },
      { id: 'memory', free: false, pro: true },
      { id: 'reminders', free: false, pro: true },
      { id: 'themes', free: true, pro: true },
    ],
  },
  {
    id: 'devices',
    rows: [
      { id: 'webMobile', free: true, pro: true },
      { id: 'appleWatch', free: false, pro: true },
      { id: 'sync', free: true, pro: true },
    ],
  },
];

/** Keys of `v2.pricing.faq`. */
export const FAQ = ['free', 'pro', 'trial'] as const;
