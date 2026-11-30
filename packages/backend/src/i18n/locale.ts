/**
 * Locale contract - Jarvi Backend
 *
 * Mirrors `packages/shared/src/i18n/locale.ts` 1:1 (see
 * docs/decisions/0005-i18n.md). Deliberately NOT imported from
 * `@jarvi/shared`: Railway's build for this service only copies
 * `packages/backend` into the build context, so the sibling package is not on
 * disk at build time (same reason as src/types/recurrence.ts). Keep this file in
 * sync by hand whenever the shared contract changes.
 */

export const SUPPORTED_LOCALES = ['pt-BR', 'en-US'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'pt-BR';

/** Cookie set on `.jarvi.life` so the site and the app agree on the language. */
export const LOCALE_COOKIE = 'jarvi_locale';

/** Query param the site uses to hand the language to the app (`?lang=en-US`). */
export const LOCALE_QUERY_PARAM = 'lang';

/** Header the web/mobile clients send on every API request. */
export const LOCALE_HEADER = 'X-Jarvi-Locale';

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Maps any language tag (`en`, `en-GB`, `pt`, `pt-PT`, `EN_us`) to a supported
 * locale, or null when the language is not supported.
 */
export function matchLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const normalized = tag.trim().replace('_', '-').toLowerCase();
  if (!normalized) return null;
  const exact = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === normalized);
  if (exact) return exact;
  const language = normalized.split('-')[0];
  return SUPPORTED_LOCALES.find((l) => l.toLowerCase().split('-')[0] === language) ?? null;
}

/** First supported locale in the list, else the default. */
export function resolveLocale(candidates: Array<string | null | undefined>): Locale {
  for (const candidate of candidates) {
    const match = matchLocale(candidate);
    if (match) return match;
  }
  return DEFAULT_LOCALE;
}

/** Parses an Accept-Language header into tags ordered by quality. */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.find((p) => p.trim().startsWith('q='));
      const quality = q ? Number(q.trim().slice(2)) : 1;
      return { tag: tag.trim(), quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((entry) => entry.tag && entry.tag !== '*' && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
    .map((entry) => entry.tag);
}

/** Language part only (`pt`, `en`), for APIs such as Whisper. */
export function localeLanguage(locale: Locale): string {
  return locale.split('-')[0];
}

/**
 * Billing currency for a locale. Currency is a market decision, not a UI
 * language: en-US users pay in USD, everyone else in BRL.
 */
export function localeCurrency(locale: Locale): 'BRL' | 'USD' {
  return locale === 'en-US' ? 'USD' : 'BRL';
}
