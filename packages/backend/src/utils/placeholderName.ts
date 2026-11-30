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
