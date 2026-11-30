/**
 * Locale contract for the marketing site.
 *
 * MUST STAY EQUAL to packages/shared/src/i18n/locale.ts (the marketing package
 * does not depend on @jarvi/shared). See docs/decisions/0005-i18n.md.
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

// ---------------------------------------------------------------------------
// Marketing-only additions (not part of the shared contract).
// ---------------------------------------------------------------------------

/** Each language written in its own name, for the language switcher. */
export const LOCALE_NAMES: Record<Locale, string> = {
  'pt-BR': 'Português',
  'en-US': 'English',
};

/** Open Graph locale codes (`pt_BR`, `en_US`). */
export const OG_LOCALES: Record<Locale, string> = {
  'pt-BR': 'pt_BR',
  'en-US': 'en_US',
};

/** URL prefix per locale. pt-BR (default) has none; en-US lives under `/en`. */
export const LOCALE_PREFIXES: Partial<Record<Locale, string>> = {
  'en-US': '/en',
};
