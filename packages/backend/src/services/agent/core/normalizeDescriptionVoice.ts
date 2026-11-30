/**
 * Normalizes task description tone to second person ("você" / "you").
 *
 * Descriptions are read by the task owner — same voice as the chat, not
 * third-person reportage ("o usuário fez X", "the user did X").
 */

import { isEnglish, type Locale } from './locale';

export function normalizeDescriptionVoice(text: string, locale: Locale = 'pt-BR'): string {
  if (isEnglish(locale)) {
    return text
      .replace(/\b([Tt])he user['’]s\b/g, (_m, t: string) => (t === 'T' ? 'Your' : 'your'))
      .replace(/\b([Tt])he user\b/g, (_m, t: string) => (t === 'T' ? 'You' : 'you'));
  }
  return text
    .replace(/\b[Oo] usu[aá]rio\b/g, (match) => (match[0] === 'O' ? 'Você' : 'você'))
    .replace(/\b[Aa] usu[aá]ria\b/g, (match) => (match[0] === 'A' ? 'Você' : 'você'));
}
