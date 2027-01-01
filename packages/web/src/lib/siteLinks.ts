import type { Locale } from '@jarvi/shared';

/** The public site, in the language of the app. Paths from packages/marketing/i18n/routing.ts. */
const SITE_URL = 'https://jarvi.life';

const PATHS = {
  home: { 'pt-BR': '/', 'en-US': '/en' },
  terms: { 'pt-BR': '/termos-de-uso', 'en-US': '/en/terms' },
  privacy: { 'pt-BR': '/politica-de-privacidade', 'en-US': '/en/privacy' },
} satisfies Record<string, Record<Locale, string>>;

export const siteLink = (page: keyof typeof PATHS, locale: Locale): string => SITE_URL + PATHS[page][locale];
