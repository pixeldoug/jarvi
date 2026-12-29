import type { Locale } from '@jarvi/shared';

/** The site's privacy policy, in the app's language. */
const PRIVACY_POLICY_URL: Record<Locale, string> = {
  'pt-BR': 'https://jarvi.life/politica-de-privacidade',
  'en-US': 'https://jarvi.life/en/privacy',
};

export const privacyPolicyUrl = (locale: Locale): string => PRIVACY_POLICY_URL[locale];
