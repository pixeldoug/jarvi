import type { Locale } from '@jarvi/shared';

/**
 * Paid-traffic identifiers that must survive jarvi.life → app.jarvi.life.
 * Keep this list in sync with `packages/marketing/app/lib/attribution.ts`.
 */
export const ATTRIBUTION_KEYS = [
  'fbclid',
  'gclid',
  'ttclid',
  'oppref',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'utm_id',
  'campaign_id',
  'ad_id',
] as const;

export type AttributionKey = (typeof ATTRIBUTION_KEYS)[number];
export type AttributionMap = Partial<Record<AttributionKey, string>>;

const ATTRIBUTION_COOKIE = '__jarvi_attr';
const COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
const MAX_VALUE_LENGTH = 200;

function isJarviHost(hostname: string): boolean {
  return hostname === 'jarvi.life' || hostname.endsWith('.jarvi.life');
}

function cookieFlags(): string {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  const domain = isJarviHost(window.location.hostname) ? '; Domain=.jarvi.life' : '';
  return `Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secure}${domain}`;
}

function getCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.match(
    new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'),
  );
  try {
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    // Ignore malformed cookies so the query string and interview still work.
    return '';
  }
}

function setCookie(name: string, value: string): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=${encodeURIComponent(value)}; ${cookieFlags()}`;
}

function sanitize(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_VALUE_LENGTH);
}

export function readAttribution(): AttributionMap {
  if (typeof window === 'undefined') return {};
  const stored = new URLSearchParams(getCookie(ATTRIBUTION_COOKIE));
  const fromUrl = new URLSearchParams(window.location.search);
  const result: AttributionMap = {};
  // An ad ID alone identifies a creative, not a replacement campaign.
  const isCampaign = (key: string) => key.startsWith('utm_') || key === 'campaign_id';
  const newCampaign = ATTRIBUTION_KEYS.some((key) => isCampaign(key) && sanitize(fromUrl.get(key)));
  for (const key of ATTRIBUTION_KEYS) {
    const value = sanitize(fromUrl.get(key))
      ?? (newCampaign && (isCampaign(key) || key === 'ad_id') ? undefined : sanitize(stored.get(key)));
    if (value) result[key] = value;
  }
  if (!result.oppref) {
    const legacy = sanitize(getCookie('__oppref'));
    if (legacy) result.oppref = legacy;
  }
  return result;
}

export function persistAttribution(): AttributionMap {
  const attrs = readAttribution();
  const visit = rawOfferVisit();
  if (visit && !matchesOffer(visit.campaign, attrs)) pauseOfferVisit(visit.id);
  const params = new URLSearchParams();
  for (const key of ATTRIBUTION_KEYS) {
    const value = attrs[key];
    if (value) params.set(key, value);
  }
  if (params.toString()) {
    setCookie(ATTRIBUTION_COOKIE, params.toString());
  }
  if (attrs.oppref) setCookie('__oppref', attrs.oppref);
  return attrs;
}

/**
 * Copies stored click ids onto the current URL before PostHog's first
 * pageview, so a hop that dropped the query string still records UTM/oppref.
 */
export function restoreAttributionToUrl(): AttributionMap {
  const attrs = persistAttribution();
  if (typeof window === 'undefined') return attrs;

  const url = new URL(window.location.href);
  let changed = false;
  for (const key of ATTRIBUTION_KEYS) {
    const value = attrs[key];
    if (value && !url.searchParams.has(key)) {
      url.searchParams.set(key, value);
      changed = true;
    }
  }
  if (changed) {
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }
  return attrs;
}

export function attributionForLead(attrs = persistAttribution()) {
  return {
    utmSource: attrs.utm_source ?? null,
    utmMedium: attrs.utm_medium ?? null,
    utmCampaign: attrs.utm_campaign ?? attrs.campaign_id ?? null,
    utmContent: attrs.utm_content ?? null,
    utmTerm: attrs.utm_term ?? null,
    utmId: attrs.utm_id ?? null,
  };
}

export interface OpenAiAdsContext extends ReturnType<typeof attributionForLead> {
  oppref?: string;
  obref?: string;
  eventSourceUrl?: string;
}

/**
 * Click ids and UTMs to send with signup so Slack and the OpenAI Conversions
 * API can attribute even when the browser Pixel is blocked.
 */
export function readOpenAiAdsContext(): OpenAiAdsContext {
  const attrs = persistAttribution();
  const obref = sanitize(getCookie('__obref'));
  const eventSourceUrl =
    typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : undefined;
  return {
    oppref: attrs.oppref,
    obref,
    ...attributionForLead(attrs),
    eventSourceUrl,
  };
}

export interface OfferVisit {
  id: string;
  variant: string;
  campaign: string;
  /** Official offer only, in the currency of the language on screen. */
  prices?: { currency: string; monthly: number; annual: number };
}

/**
 * The one offer new accounts get while no experiment runs, whatever link
 * brought the person here. null = standard Grátis/Pro; undefined = no answer
 * (sign-up still works, and the API applies the offer in force).
 */
export async function fetchOfficialOffer(apiUrl: string, locale: Locale): Promise<OfferVisit | null | undefined> {
  try {
    const response = await fetch(`${apiUrl}/api/subscriptions/official-offer?locale=${locale}`);
    if (response.status === 204) return null;
    if (!response.ok) return undefined;
    const { id, variant, currency, monthly, annual } =
      (await response.json()) as Partial<OfferVisit & NonNullable<OfferVisit['prices']>>;
    if (!id || (variant !== 'B' && variant !== 'C')) return undefined;
    const prices = currency && monthly && annual ? { currency, monthly, annual } : undefined;
    return { id, variant, campaign: 'official', prices };
  } catch {
    return undefined;
  }
}

// Conflicting UTMs can veto a handoff. Only the API can grant one.
const OFFER_COOKIE = 'jarvi_chatgpt_pro_v2';

function rawOfferVisit(): OfferVisit | undefined {
  const match = /^([0-9a-f-]{36})\.([ABC])\.(.+)$/.exec(getCookie(OFFER_COOKIE));
  if (!match) return;
  return { id: match[1], variant: match[2], campaign: match[3] };
}

function matchesOffer(campaign: string, attrs: AttributionMap) {
  const query = new URLSearchParams(window.location.search);
  if (['utm_source', 'utm_medium', 'utm_campaign'].some((key) => query.getAll(key).length > 1)) return false;
  if (!attrs.utm_source && !attrs.utm_medium && !attrs.utm_campaign && !attrs.campaign_id) return true;
  return attrs.utm_source === 'chatgpt' && attrs.utm_medium === 'cpc' &&
    encodeURIComponent(attrs.utm_campaign || '') === campaign;
}

export function readOfferVisit() {
  const visit = rawOfferVisit();
  return visit && matchesOffer(visit.campaign, readAttribution()) ? visit : undefined;
}

export function pauseOfferVisit(id: unknown) {
  if (id && rawOfferVisit()?.id === id) setCookie(OFFER_COOKIE, id + '.paused');
}
