import { ATTRIBUTION_KEYS, persistAttribution, readAttribution } from './attribution';
import { LOCALE_QUERY_PARAM, type Locale } from '../../i18n/locale';

/**
 * App origin for CTA / login links. Override on preview deploys with
 * NEXT_PUBLIC_APP_URL (defaults to production).
 */
export const APP_URL = (
  process.env.NEXT_PUBLIC_APP_URL ?? 'https://app.jarvi.life'
).replace(/\/$/, '');

/** App routes the site links to. `/criar-conta` is fixed (ads depend on it). */
export const APP_LOGIN_PATH = '/';
export const APP_SIGNUP_PATH = '/criar-conta';

const MAX_VALUE_LENGTH = 200;

/**
 * Hands the site language to the app (`?lang=en-US`) so app.jarvi.life opens
 * in the same language. On jarvi.life the `jarvi_locale` cookie on
 * `.jarvi.life` carries it too (see proxy.ts).
 */
function setLocaleParam(url: URL, locale?: Locale): void {
  if (locale && !url.searchParams.has(LOCALE_QUERY_PARAM)) {
    url.searchParams.set(LOCALE_QUERY_PARAM, locale);
  }
}

type SearchRecord = Record<string, string | string[] | undefined>;

function firstSearchValue(
  search: URLSearchParams | SearchRecord,
  key: string,
): string | undefined {
  const raw = search instanceof URLSearchParams ? search.get(key) : search[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, MAX_VALUE_LENGTH) : undefined;
}

/**
 * Server-safe copy of landing query params onto an app URL (no cookie).
 * Used so the first HTML already has UTM/oppref (and `lang`) on the CTA.
 */
export function withAttributionFromSearch(
  appPath: string,
  search: URLSearchParams | SearchRecord,
  locale?: Locale,
): string {
  const url = new URL(appPath, `${APP_URL}/`);
  setLocaleParam(url, locale);
  for (const key of ATTRIBUTION_KEYS) {
    const value = firstSearchValue(search, key);
    if (value && !url.searchParams.has(key)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/**
 * Copies paid-traffic identifiers from the current landing URL (and cookie)
 * onto an app URL so attribution survives the jarvi.life → app.jarvi.life hop.
 */
export function withAttribution(appPath: string, locale?: Locale): string {
  persistAttribution();
  const url = new URL(appPath, `${APP_URL}/`);
  setLocaleParam(url, locale);
  if (typeof window === 'undefined') return url.toString();

  const attrs = readAttribution();
  for (const key of ATTRIBUTION_KEYS) {
    const value = attrs[key];
    if (value && !url.searchParams.has(key)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/** Hands over the plan the person was looking at, so the sign-up shows its price and puts it first. */
export function withPlan(appUrl: string, plan: 'annual' | 'monthly'): string {
  const url = new URL(appUrl);
  url.searchParams.set('plan', plan);
  return url.toString();
}

/**
 * Hands over what the person wrote on the page before signing up. In the
 * fragment, so it reaches no server and no log; the app takes it out of the
 * address before its analytics load (packages/web/src/lib/signupTasks.ts).
 */
export function withSignupTasks(appUrl: string, tasks: string[]): string {
  if (!tasks.length) return appUrl;
  const url = new URL(appUrl);
  url.hash = new URLSearchParams(tasks.map((task) => ['task', task])).toString();
  return url.toString();
}
