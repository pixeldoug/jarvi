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
import { localizedPath } from './i18n/localizedPath';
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
 * - `?lang=<locale>` is an explicit choice (the footer language switcher, a
 *   shared link): it writes the `jarvi_locale` cookie and redirects to the
 *   same page in that language, without the param (`/precos?lang=en-US` →
 *   `/en/pricing`). Nothing else writes the cookie.
 * - Only `/` is detected (cookie, then Accept-Language) and may redirect to
 *   `/en`. Other pt-BR URLs always open in pt-BR.
 */
export default function proxy(request: NextRequest) {
  const { nextUrl } = request;

  const chosen = nextUrl.searchParams.get(LOCALE_QUERY_PARAM);
  if (chosen !== null) {
    const url = nextUrl.clone();
    url.searchParams.delete(LOCALE_QUERY_PARAM);
    const locale = matchLocale(chosen);
    // The same page in the chosen language (`/precos?lang=en-US` → `/en/pricing`).
    const target = locale ? localizedPath(nextUrl.pathname, locale) : null;
    if (target) url.pathname = target;
    const response = NextResponse.redirect(url, 307);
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

  return handleI18nRouting(request);
}

export const config = {
  // Skip the PostHog proxy, Next internals, Vercel internals, metadata image
  // routes and every file with an extension (robots.txt, sitemap.xml,
  // favicons, /assets/*).
  matcher: ['/((?!ingest|api|_next|_vercel|.*opengraph-image|.*twitter-image|.*\\..*).*)'],
};
