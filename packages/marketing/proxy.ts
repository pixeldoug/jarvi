import { landingOffer, officialOffer, OFFER_COOKIE, OFFER_HEADER, OFFER_PATHS, PRICING_PATHS } from './app/lib/chatgptOffer';
import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';

import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  LOCALE_PREFIXES,
  LOCALE_QUERY_PARAM,
  isLocale,
  matchLocale,
  parseAcceptLanguage,
  type Locale,
} from './i18n/locale';
import { routing } from './i18n/routing';

/** URL-only routing: `/…` = pt-BR, `/en/…` = en-US (no cookie, no detection). */
const handleI18nRouting = createMiddleware(routing);

const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

function requestHost(request: NextRequest): string {
  const raw = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? '';
  return raw.split(',')[0].trim().split(':')[0].toLowerCase();
}

function isJarviHost(hostname: string): boolean {
  return hostname === 'jarvi.life' || hostname.endsWith('.jarvi.life');
}

/**
 * Writes the chosen language. On jarvi.life it goes on `.jarvi.life` so
 * app.jarvi.life opens in the same language; previews and localhost keep a
 * host-only cookie.
 */
function setLocaleCookie(request: NextRequest, response: NextResponse, locale: Locale): void {
  const shared = isJarviHost(requestHost(request));
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim();
  const secure = shared || (forwardedProto ?? request.nextUrl.protocol.replace(':', '')) === 'https';
  response.cookies.set(LOCALE_COOKIE, locale, {
    path: '/',
    maxAge: LOCALE_COOKIE_MAX_AGE_SECONDS,
    sameSite: 'lax',
    secure,
    ...(shared ? { domain: '.jarvi.life' } : {}),
  });
}

/**
 * Language for a visit to `/`: the saved choice (`jarvi_locale`), then the
 * browser language, else pt-BR. Navigations inside the site
 * (`Sec-Fetch-Site: same-origin`) are not a first visit and stay in pt-BR, so
 * a pt-BR page's link to `/` never bounces to `/en`.
 */
function detectRootLocale(request: NextRequest): Locale {
  if (request.headers.get('sec-fetch-site') === 'same-origin') return DEFAULT_LOCALE;
  const saved = request.cookies.get(LOCALE_COOKIE)?.value;
  if (isLocale(saved)) return saved;
  for (const tag of parseAcceptLanguage(request.headers.get('accept-language'))) {
    const match = matchLocale(tag);
    if (match) return match;
  }
  return DEFAULT_LOCALE;
}

/**
 * Locale routing (ADR 0005, compliance.md):
 * - The URL decides the language of every page.
 * - `?lang=<locale>` is an explicit choice (the footer language switcher): it
 *   writes the `jarvi_locale` cookie and redirects to the same URL without the
 *   param. Nothing else writes the cookie.
 * - Only `/` is detected (cookie, then Accept-Language) and may redirect to
 *   `/en`. Other pt-BR URLs always open in pt-BR.
 */
export default async function proxy(request: NextRequest) {
  const { nextUrl } = request;

  const chosen = nextUrl.searchParams.get(LOCALE_QUERY_PARAM);
  if (chosen !== null) {
    const url = nextUrl.clone();
    url.searchParams.delete(LOCALE_QUERY_PARAM);
    const response = NextResponse.redirect(url, 307);
    const locale = matchLocale(chosen);
    if (locale) setLocaleCookie(request, response, locale);
    return response;
  }

  if (nextUrl.pathname === '/') {
    const locale = detectRootLocale(request);
    const prefix = LOCALE_PREFIXES[locale];
    if (locale !== DEFAULT_LOCALE && prefix) {
      const url = nextUrl.clone();
      url.pathname = prefix;
      return NextResponse.redirect(url, 307);
    }
  }

  // Overwrite incoming headers before next-intl forwards them to the page.
  request.headers.delete(OFFER_HEADER);
  // The official offer replaces the experiment, including a visit drawn before.
  const official = await officialOffer(request);
  // Its home page has the whole offer, so the pricing page sends people there.
  // Permanent for search engines, never stored by browsers: another offer
  // brings the page back.
  if (official?.variant === 'C' && PRICING_PATHS.includes(nextUrl.pathname)) {
    const url = nextUrl.clone();
    url.pathname = nextUrl.pathname === '/precos' ? '/' : '/en';
    url.hash = 'v3-pricing';
    return NextResponse.redirect(url, { status: 308, headers: { 'Cache-Control': 'no-store' } });
  }
  const running = !process.env.JARVI_OFFICIAL_OFFER?.trim() && process.env.JARVI_CHATGPT_OFFER_V2 === 'running';
  const offer = running ? await landingOffer(request) : undefined;
  if (official) request.headers.set(OFFER_HEADER, JSON.stringify(official));
  if (offer) {
    const { variant, monthly, annual, currency } = offer;
    request.headers.set(OFFER_HEADER, JSON.stringify(variant === 'A' ? { variant } : { variant, monthly, annual, currency }));
  }
  const response = handleI18nRouting(request);
  const shared = isJarviHost(requestHost(request));
  const previous = request.cookies.get(OFFER_COOKIE)?.value;
  const tagged = ['utm_source', 'utm_medium', 'utm_campaign', 'campaign_id'].some((key) => nextUrl.searchParams.has(key));
  if (offer || (previous && (tagged || OFFER_PATHS.includes(nextUrl.pathname)))) {
    response.headers.set('Cache-Control', 'private, no-store');
    // Retain a prior visit on transient failures, but disable the app handoff.
    // A later successful lookup can resume the original arm without rerolling.
    const priorId = previous?.split('.')[0];
    const suspended = priorId && /^[0-9a-f-]{36}$/.test(priorId) && running ? priorId + '.paused' : '';
    const value = offer ? offer.id + '.' + offer.variant + '.' + encodeURIComponent(offer.campaign) : suspended;
    if (value !== previous) response.cookies.set(OFFER_COOKIE, value, {
      path: '/', sameSite: 'lax', secure: shared || nextUrl.protocol === 'https:',
      maxAge: value ? 90 * 86400 : 0, ...(shared ? { domain: '.jarvi.life' } : {}),
    });
  }
  return response;
}

export const config = {
  // Skip the PostHog proxy, Next internals, Vercel internals, metadata image
  // routes and every file with an extension (robots.txt, sitemap.xml,
  // favicons, /assets/*).
  matcher: ['/((?!ingest|api|_next|_vercel|.*opengraph-image|.*twitter-image|.*\\..*).*)'],
};
