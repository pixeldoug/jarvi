import { defineRouting } from 'next-intl/routing';

import { DEFAULT_LOCALE, LOCALE_PREFIXES, SUPPORTED_LOCALES } from './locale';

/**
 * URL contract (see compliance.md):
 * - pt-BR (default) has no prefix: `/`, `/manifesto`, `/termos-de-uso`, `/politica-de-privacidade`.
 * - en-US lives under `/en`: `/en`, `/en/manifesto`, `/en/terms`, `/en/privacy`.
 *
 * Keys of `pathnames` are the internal routes (folders under `app/[locale]`).
 */
export const routing = defineRouting({
  locales: SUPPORTED_LOCALES,
  defaultLocale: DEFAULT_LOCALE,
  localePrefix: {
    mode: 'as-needed',
    prefixes: LOCALE_PREFIXES,
  },
  pathnames: {
    '/': '/',
    '/manifesto': '/manifesto',
    '/termos-de-uso': {
      'pt-BR': '/termos-de-uso',
      'en-US': '/terms',
    },
    '/politica-de-privacidade': {
      'pt-BR': '/politica-de-privacidade',
      'en-US': '/privacy',
    },
    '/precos': {
      'pt-BR': '/precos',
      'en-US': '/pricing',
    },
    // First home page, archived for internal reference (noindex, not in the sitemap).
    '/v1': '/v1',
    // The two home pages, each at its own address (noindex, not in the sitemap):
    // `/` chooses between them, see app/[locale]/(site)/page.tsx.
    '/v3': '/v3',
    '/home-v2': '/home-v2',
  },
  // The URL alone decides the language here: next-intl never reads or writes
  // the `jarvi_locale` cookie and never redirects by Accept-Language. proxy.ts
  // owns both, so viewing a page never changes the cookie (ADR 0005): only the
  // `?lang=` of the language switcher writes it, and only `/` is detected.
  localeCookie: false,
  localeDetection: false,
});

export type AppPathname = keyof typeof routing.pathnames;
