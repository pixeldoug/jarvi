/// <reference lib="dom" />
// The DOM lib reference lets backend evals that load web helpers (noteText)
// type-check this file under a Node-only tsconfig. Every global is guarded.

/**
 * The i18next instance, its first language and what happens on every
 * language change. Import from `src/i18n` (index.ts), not from here.
 *
 * First language (docs/decisions/0005-i18n.md, "App web"):
 *   user.locale (applied later by AuthContext, server wins)
 *   → ?lang=  (removed from the URL right away)
 *   → cookie `jarvi_locale` (shared with the site on .jarvi.life)
 *   → localStorage `jarvi_locale`
 *   → navigator.languages
 *   → pt-BR
 *
 * On every change: <html lang>, document.title, localStorage + cookie, and
 * the PostHog super property `locale`.
 */

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import posthog from 'posthog-js';
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  LOCALE_QUERY_PARAM,
  SUPPORTED_LOCALES,
  isLocale,
  matchLocale,
  resolveLocale,
  type Locale,
} from '@jarvi/shared';
import { DEFAULT_NAMESPACE, NAMESPACES, resources } from './resources';

/** localStorage key (same name as the cookie). */
export const LOCALE_STORAGE_KEY = LOCALE_COOKIE;

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

// ── Reading the first language ──────────────────────────────────────────────

function safeLocalStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!match) return null;
  try {
    return decodeURIComponent(match.slice(name.length + 1));
  } catch {
    return null;
  }
}

/** Reads `?lang=` and removes it from the address bar (keeps state and hash). */
function takeQueryLocale(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const value = url.searchParams.get(LOCALE_QUERY_PARAM);
    if (value === null) return null;
    url.searchParams.delete(LOCALE_QUERY_PARAM);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    return value;
  } catch {
    return null;
  }
}

function navigatorLanguages(): string[] {
  if (typeof navigator === 'undefined') return [];
  if (navigator.languages?.length) return [...navigator.languages];
  return navigator.language ? [navigator.language] : [];
}

/**
 * The language to start with, before we know the user. A `?lang=` that is
 * not supported is ignored (and still removed from the URL).
 */
export function detectInitialLocale(): Locale {
  return resolveLocale([
    takeQueryLocale(),
    readCookie(LOCALE_COOKIE),
    safeLocalStorageGet(LOCALE_STORAGE_KEY),
    ...navigatorLanguages(),
  ]);
}

// ── Persisting / reflecting a language ──────────────────────────────────────

function writeCookie(locale: Locale): void {
  if (typeof document === 'undefined') return;
  const { hostname, protocol } = window.location;
  const isJarviDomain = hostname === 'jarvi.life' || hostname.endsWith('.jarvi.life');
  const parts = [
    `${LOCALE_COOKIE}=${encodeURIComponent(locale)}`,
    'path=/',
    `max-age=${ONE_YEAR_SECONDS}`,
    'SameSite=Lax',
  ];
  if (isJarviDomain) parts.push('domain=.jarvi.life');
  if (protocol === 'https:') parts.push('Secure');
  document.cookie = parts.join('; ');
}

function persistLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Private mode / blocked storage: the cookie still carries it.
  }
  writeCookie(locale);
}

function reflectLocale(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
  document.title = i18n.t('app.title', { lng: locale });
}

/** Registers the `locale` super property once PostHog is initialised. */
export function registerAnalyticsLocale(locale: Locale = getCurrentLocale()): void {
  try {
    if (posthog.__loaded) posthog.register({ locale });
  } catch {
    // Analytics must never break the app.
  }
}

/** The active language, always one of SUPPORTED_LOCALES. */
export function getCurrentLocale(): Locale {
  return matchLocale(i18n.resolvedLanguage ?? i18n.language) ?? DEFAULT_LOCALE;
}

// ── Plurals ─────────────────────────────────────────────────────────────────

/**
 * Portuguese plural rule as the app has always used it: `count === 1` is
 * `_one`, everything else (0 included) is `_other`. CLDR would make 0 `_one`
 * ("0 tarefa") and add a `_many` form for millions; we keep today's text and
 * only ever need `_one` / `_other` pairs. Other languages use Intl.
 */
const PORTUGUESE_CARDINAL_RULE = {
  select: (count: number) => (count === 1 ? 'one' : 'other'),
  resolvedOptions: () => ({ pluralCategories: ['one', 'other'] }),
};

function installPortuguesePluralRule(): void {
  const resolver = i18n.services.pluralResolver as
    | { getRule: (code: string, options?: { ordinal?: boolean }) => unknown }
    | undefined;
  if (!resolver || typeof resolver.getRule !== 'function') return;
  const original = resolver.getRule.bind(resolver);
  resolver.getRule = (code, options = {}) =>
    !options.ordinal && /^pt([-_]|$)/i.test(code) ? PORTUGUESE_CARDINAL_RULE : original(code, options);
}

// ── Init ────────────────────────────────────────────────────────────────────

i18n.on('languageChanged', (lng) => {
  const locale = matchLocale(lng) ?? DEFAULT_LOCALE;
  reflectLocale(locale);
  persistLocale(locale);
  registerAnalyticsLocale(locale);
});

void i18n.use(initReactI18next).init({
  resources,
  lng: detectInitialLocale(),
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: [...SUPPORTED_LOCALES],
  ns: [...NAMESPACES],
  defaultNS: DEFAULT_NAMESPACE,
  // Resources are bundled: init is synchronous, no Suspense needed.
  initAsync: false,
  interpolation: { escapeValue: false },
  returnNull: false,
  returnEmptyString: false,
  react: { useSuspense: false },
});

installPortuguesePluralRule();

/**
 * Switches the UI language (no server call). Most code wants
 * `changeLocale` from `src/i18n` instead, which also saves it for the user.
 */
export async function applyLocale(locale: Locale): Promise<void> {
  if (!isLocale(locale)) return;
  if (getCurrentLocale() === locale && i18n.language === locale) return;
  await i18n.changeLanguage(locale);
}

export default i18n;
