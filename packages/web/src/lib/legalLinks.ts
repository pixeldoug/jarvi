import type { Locale } from '@jarvi/shared';

/**
 * The public legal pages on the marketing site (packages/marketing, routes in
 * i18n/routing.ts): pt-BR has no prefix, en-US lives under /en.
 * VITE_MARKETING_URL overrides the site address on previews.
 */
const MARKETING_URL = (import.meta.env.VITE_MARKETING_URL || 'https://jarvi.life').replace(/\/$/, '');

const PATHS: Record<'terms' | 'privacy', Record<Locale, string>> = {
  terms: { 'pt-BR': '/termos-de-uso', 'en-US': '/en/terms' },
  privacy: { 'pt-BR': '/politica-de-privacidade', 'en-US': '/en/privacy' },
};

export function legalUrl(page: 'terms' | 'privacy', locale: Locale): string {
  return `${MARKETING_URL}${PATHS[page][locale] ?? PATHS[page]['pt-BR']}`;
}
