import type { Locale } from '../i18n/locale';

/**
 * Name stored for a WhatsApp sign-up that has not told us its name yet
 * (onboardingController.createWhatsappUser). It is Portuguese, so outside
 * pt-BR it must read as "no name" instead of being shown as a first name.
 * pt-BR keeps its historical output ("Bom dia, Você!").
 */
export const WHATSAPP_PLACEHOLDER_NAME = 'Você';

/** The name, or '' when it is the Portuguese placeholder and `locale` is not pt-BR. */
export const withoutPlaceholderName = (name: string, locale: Locale): string =>
  locale !== 'pt-BR' && name.trim() === WHATSAPP_PLACEHOLDER_NAME ? '' : name;

/**
 * First name to send to ad platforms for conversion matching. An account that
 * has not told us its name yet carries the placeholder, which is not a name:
 * it yields undefined, like an empty or non-string name.
 */
export const firstNameForMatching = (fullName: unknown): string | undefined => {
  const trimmed = typeof fullName === 'string' ? fullName.trim() : '';
  if (trimmed === WHATSAPP_PLACEHOLDER_NAME) return undefined;
  return trimmed.split(/\s+/)[0] || undefined;
};
