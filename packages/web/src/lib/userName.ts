/**
 * Stored placeholder name of WhatsApp sign-ups (`users.name`, set by the
 * backend's onboarding as DEFAULT_WHATSAPP_NAME). Data, not a label: compare
 * against it, never translate it. On screen it means "no name yet".
 */
export const PLACEHOLDER_NAME_SENTINEL = 'Você';

/** True when the stored name is the WhatsApp placeholder, not a real name. */
export function isPlaceholderName(name: string | null | undefined): boolean {
  return name?.trim() === PLACEHOLDER_NAME_SENTINEL;
}
