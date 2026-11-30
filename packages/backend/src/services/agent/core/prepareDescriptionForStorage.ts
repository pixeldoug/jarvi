import type { Locale } from './locale';
import { normalizeDescriptionVoice } from './normalizeDescriptionVoice';
import { resolveRelativeDatesInText } from './resolveRelativeDatesInText';

/** Deterministic cleanup applied to agent-written description markdown before save. */
export function prepareDescriptionForStorage(text: string, timezone: string, locale: Locale = 'pt-BR'): string {
  return normalizeDescriptionVoice(resolveRelativeDatesInText(text, timezone, locale), locale);
}
