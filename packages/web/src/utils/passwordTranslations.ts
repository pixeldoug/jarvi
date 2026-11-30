/**
 * zxcvbn feedback in the UI language.
 *
 * zxcvbn only speaks English. Each known message maps to a key under
 * `auth:passwordFeedback` (src/locales/<locale>/auth.json); the text is read
 * when it is shown, so it follows the current language. Unknown messages
 * pass through unchanged.
 */

import { i18n } from '../i18n';
import type ptBRAuth from '../locales/pt-BR/auth.json';

type WarningId = keyof (typeof ptBRAuth)['passwordFeedback']['warnings'];
type SuggestionId = keyof (typeof ptBRAuth)['passwordFeedback']['suggestions'];

// zxcvbn warning (English, as zxcvbn returns it) → catalog key
const warningIds: Record<string, WarningId> = {
  // Padrões comuns
  'Straight rows of keys are easy to guess': 'straightRows',
  'Short keyboard patterns are easy to guess': 'shortKeyboardPatterns',
  'Use a longer keyboard pattern with more turns': 'longerKeyboardPattern',

  // Repetições
  'Repeats like "aaa" are easy to guess': 'repeatedChars',
  'Repeats like "abcabcabc" are only slightly harder to guess than "abc"': 'repeatedPatterns',
  'Avoid repeated words and characters': 'avoidRepeated',

  // Sequências
  'Sequences like "abc" or "6543" are easy to guess': 'sequences',
  'Avoid sequences': 'avoidSequences',

  // Datas
  'Recent years are easy to guess': 'recentYears',
  'Dates are often easy to guess': 'dates',
  'Avoid recent years': 'avoidRecentYears',
  'Avoid years that are associated with you': 'avoidPersonalYears',
  'Avoid dates and years that are associated with you': 'avoidPersonalDates',

  // Nomes comuns
  'Common names and surnames are easy to guess': 'commonNames',
  'Names and surnames by themselves are easy to guess': 'namesAlone',

  // Palavras comuns
  'This is a top-10 common password': 'top10',
  'This is a top-100 common password': 'top100',
  'This is a very common password': 'veryCommon',
  'This is similar to a commonly used password': 'similarToCommon',
  'A word by itself is easy to guess': 'singleWord',

  // Capitalizações
  "Capitalization doesn't help very much": 'capitalization',
  'All-uppercase is almost as easy to guess as all-lowercase': 'allUppercase',
  "Reversed words aren't much harder to guess": 'reversedWords',
  'Predictable substitutions like "@" instead of "a" don\'t help very much': 'substitutions',
};

// zxcvbn suggestion (English) → catalog key
const suggestionIds: Record<string, SuggestionId> = {
  // Adicionar caracteres/palavras
  'Add another word or two. Uncommon words are better.': 'addWords',
  'Use a few words, avoid common phrases': 'fewWords',
  'No need for symbols, digits, or uppercase letters': 'noSymbolsNeeded',
  'Use a longer keyboard pattern with more turns': 'longerKeyboardPattern',

  // Evitar padrões
  'Avoid repeated words and characters': 'avoidRepeated',
  'Avoid sequences': 'avoidSequences',
  'Avoid recent years': 'avoidRecentYears',
  'Avoid years that are associated with you': 'avoidPersonalYears',
  'Avoid dates and years that are associated with you': 'avoidPersonalDates',

  // Capitalização
  "Capitalization doesn't help very much": 'capitalization',
  'All-uppercase is almost as easy to guess as all-lowercase': 'allUppercase',
  "Reversed words aren't much harder to guess": 'reversedWords',
  "Predictable substitutions like '@' instead of 'a' don't help very much": 'substitutions',
};

/**
 * Translates a zxcvbn warning to the current UI language.
 */
export const translateWarning = (warning: string | undefined): string | undefined => {
  if (!warning) return undefined;
  const id = warningIds[warning];
  return id ? i18n.t(`auth:passwordFeedback.warnings.${id}`) : warning;
};

/**
 * Translates zxcvbn suggestions to the current UI language.
 */
export const translateSuggestions = (suggestions: string[]): string[] => {
  return suggestions.map((suggestion) => {
    const id = suggestionIds[suggestion];
    return id ? i18n.t(`auth:passwordFeedback.suggestions.${id}`) : suggestion;
  });
};
