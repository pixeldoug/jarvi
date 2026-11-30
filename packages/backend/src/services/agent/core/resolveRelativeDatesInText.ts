/**
 * Converts relative date words in persistent task text to absolute dates.
 *
 * Task descriptions are read days or weeks later — "hoje" must not survive
 * past midnight. Used as a deterministic safety net when the agent persists
 * description markdown.
 *
 * pt-BR rewrites hoje/amanhã/ontem to "em DD/MM/AAAA" (unchanged); en-US
 * rewrites today/tomorrow/yesterday to "on MM/DD/YYYY" ("by tomorrow" ->
 * "by MM/DD/YYYY", "tomorrow's" -> "the MM/DD/YYYY").
 */

import { isEnglish, type Locale } from './locale';
import { addDaysToIsoDate } from './tasks';
import { getDateTimeForTimezone } from './time';

function isoToDdMmYyyy(isoDate: string): string {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

function isoToMmDdYyyy(isoDate: string): string {
  const [year, month, day] = isoDate.split('-');
  return `${month}/${day}/${year}`;
}

// A preposition already in front ("by tomorrow", "due today") takes the date
// as is; elsewhere the date needs "on".
const EN_RELATIVE_DAY_RE =
  /(\b(?:on|by|for|until|till|before|after|due|from|since|through)\s+)?\b((?:the\s+)?day\s+after\s+tomorrow|yesterday|tomorrow|today)\b(['’]s)?/gi;

/** Start of the text, of a sentence, or of a line / list item. */
const SENTENCE_START_RE = /(?:^|[.!?]\s+|\n[\s>*-]*|\n\s*\d+[.)]\s+)$/;

function resolveEnglish(text: string, isoDate: string): string {
  const offsets: Record<string, number> = { yesterday: -1, today: 0, tomorrow: 1 };
  return text.replace(
    EN_RELATIVE_DAY_RE,
    (_match, preposition: string | undefined, word: string, possessive: string | undefined, index: number) => {
      const key = word.toLowerCase().replace(/\s+/g, ' ');
      const offset = key.endsWith('day after tomorrow') ? 2 : offsets[key];
      const date = isoToMmDdYyyy(addDaysToIsoDate(isoDate, offset));
      // "tomorrow's meeting" -> "the 11/04/2026 meeting"; "by tomorrow" -> "by 11/04/2026".
      if (preposition) return `${preposition}${possessive ? `the ${date}` : date}`;
      const atSentenceStart = SENTENCE_START_RE.test(text.slice(0, index));
      if (possessive) return `${atSentenceStart ? 'The' : 'the'} ${date}`;
      return `${atSentenceStart ? 'On' : 'on'} ${date}`;
    },
  );
}

/**
 * Replace common relative date words with `em DD/MM/AAAA` (pt-BR) or
 * `on MM/DD/YYYY` (en-US) using the user's timezone.
 */
export function resolveRelativeDatesInText(text: string, timezone: string, locale: Locale = 'pt-BR'): string {
  const { isoDate } = getDateTimeForTimezone(timezone);

  if (isEnglish(locale)) return resolveEnglish(text, isoDate);

  const yesterday = isoToDdMmYyyy(addDaysToIsoDate(isoDate, -1));
  const today = isoToDdMmYyyy(isoDate);
  const tomorrow = isoToDdMmYyyy(addDaysToIsoDate(isoDate, 1));
  const dayAfterTomorrow = isoToDdMmYyyy(addDaysToIsoDate(isoDate, 2));

  // `\b` is ASCII-only in JS, so "amanhã" needs a Unicode-aware end boundary.
  return text
    .replace(/\bdepois de amanh[aã](?![\p{L}\p{N}])/giu, `em ${dayAfterTomorrow}`)
    .replace(/\bontem\b/gi, `em ${yesterday}`)
    .replace(/\bamanh[aã](?![\p{L}\p{N}])/giu, `em ${tomorrow}`)
    .replace(/\bhoje\b/gi, `em ${today}`);
}
