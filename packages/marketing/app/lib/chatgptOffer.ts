import type { NextRequest } from 'next/server';
import { PRICES, currencyForLocale } from '../[locale]/(site)/precos/pricingData';
import type { Locale } from '../../i18n/locale';

export const OFFER_COOKIE = 'jarvi_chatgpt_pro_v2';
export const OFFER_HEADER = 'x-jarvi-offer-prices';
export const PRICING_PATHS = ['/precos', '/en/pricing'];
export const OFFER_PATHS = ['/', '/en', ...PRICING_PATHS, '/home-v2', '/en/home-v2'];
export type OfferPrices = {
  variant: 'B' | 'C'; monthly: number; annual: number; currency: 'USD' | 'BRL';
  /** The only offer on the site, not an arm of the experiment. */
  official?: boolean;
};
// A keeps the public title, price table and both plans.
export type PlanOffer = { variant: 'A' } | OfferPrices;
type Assignment = Omit<OfferPrices, 'variant'> & { id: string; campaign: string; variant: 'A' | 'B' | 'C' };

const OFFICIAL_TTL_MS = 60_000;
const officialCache = new Map<Locale, { offer: OfferPrices | undefined; until: number }>();

/**
 * JARVI_OFFICIAL_OFFER=B|C: every visitor sees this one offer, with no draw, no
 * cookie and nothing stored about the visit. The API decides (204 = it sells
 * Grátis/Pro today) and quotes Stripe. When it does not answer, the site keeps
 * the last offer it saw, else this variable with the published price table: a
 * short outage must not advertise a free plan that sign-up no longer gives.
 */
export async function officialOffer(request: NextRequest): Promise<OfferPrices | undefined> {
  const fallback = process.env.JARVI_OFFICIAL_OFFER?.trim();
  const origin = process.env.JARVI_CHATGPT_API_ORIGIN;
  const { pathname } = request.nextUrl;
  if ((fallback !== 'B' && fallback !== 'C') || !OFFER_PATHS.includes(pathname)) return;
  const locale: Locale = pathname.startsWith('/en') ? 'en-US' : 'pt-BR';
  const cached = officialCache.get(locale);
  if (cached && cached.until > Date.now()) return cached.offer;

  const currency = currencyForLocale(locale);
  const table = {
    currency,
    monthly: Math.round(PRICES[currency].monthly * 100),
    annual: Math.round(PRICES[currency].annual * 100),
  };
  let offer: OfferPrices | undefined = cached ? cached.offer : { variant: fallback, ...table, official: true };
  try {
    if (!origin) throw new Error('JARVI_CHATGPT_API_ORIGIN is not set');
    const response = await fetch(new URL('/api/subscriptions/official-offer?locale=' + locale, origin), {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2500),
    });
    if (response.status === 204) {
      offer = undefined;
    } else {
      if (response.status !== 200) throw new Error('status ' + response.status);
      const quote = await response.json() as Partial<OfferPrices>;
      if (quote.variant !== 'B' && quote.variant !== 'C') throw new Error('unexpected answer');
      const priced = (quote.currency === 'BRL' || quote.currency === 'USD') && quote.monthly! > 0 && quote.annual! > 0;
      offer = { variant: quote.variant, official: true,
        ...(priced ? { currency: quote.currency!, monthly: quote.monthly!, annual: quote.annual! } : table) };
    }
  } catch (error) {
    console.error('[official offer] API unavailable, keeping the current offer:', error instanceof Error ? error.message : error);
  }
  officialCache.set(locale, { offer, until: Date.now() + OFFICIAL_TTL_MS });
  return offer;
}

/** The key travels only over HTTPS, or inside this machine (local checks). */
function takesKey(origin: string) {
  if (!URL.canParse(origin)) return false;
  const { protocol, hostname } = new URL(origin);
  return protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

// Called by proxy only, after any locale redirect. No enrollment on internal
// navigation, a prefetch, a pricing deep link or a stored UTM from a prior visit.
export async function landingOffer(request: NextRequest): Promise<Assignment | undefined> {
  const { pathname, searchParams: query } = request.nextUrl;
  const key = process.env.JARVI_CHATGPT_PROXY_KEY;
  const origin = process.env.JARVI_CHATGPT_API_ORIGIN;
  if (process.env.JARVI_CHATGPT_OFFER_V2 !== 'running' || !key || !origin || request.method !== 'GET') return;
  const home = pathname === '/' || pathname === '/en';
  if (!home && !PRICING_PATHS.includes(pathname)) return;
  const [visit, state] = request.cookies.get(OFFER_COOKIE)?.value.split('.') ?? [];
  const tagged = ['utm_source', 'utm_medium', 'utm_campaign', 'campaign_id'].some((k) => query.has(k));
  const source = query.get('utm_source');
  const medium = query.get('utm_medium');
  const campaign = query.get('utm_campaign');
  if (tagged && (source !== 'chatgpt' || medium !== 'cpc' || !campaign ||
      ['utm_source', 'utm_medium', 'utm_campaign'].some((k) => query.getAll(k).length !== 1))) return;
  const canEnroll = home && tagged && !request.headers.has('next-router-prefetch') &&
    request.headers.get('purpose') !== 'prefetch' && !request.headers.get('sec-purpose')?.includes('prefetch');
  if ((!visit || state === 'paused') && !canEnroll) return;
  if (!takesKey(origin)) {
    console.error('[chatgpt_pro_v2] JARVI_CHATGPT_API_ORIGIN must be an HTTPS address');
    return;
  }
  try {
    const response = await fetch(new URL('/api/subscriptions/offer', origin), {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2500),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        visit, source: canEnroll ? source : undefined, medium, campaign, locale: pathname.startsWith('/en') ? 'en-US' : 'pt-BR',
      }),
    });
    if (response.status !== 200) return;
    const result = await response.json() as Assignment;
    if (!result.campaign || !/^[0-9a-f-]{36}$/.test(result.id) || !['A', 'B', 'C'].includes(result.variant) ||
        !['BRL', 'USD'].includes(result.currency) || !(result.monthly > 0 && result.annual > 0)) return;
    return result;
  } catch {
    return;
  }
}
