/**
 * Password Strength Validator
 * Uses zxcvbn to validate password strength on backend
 */

import zxcvbn from 'zxcvbn';
import { t, type Locale } from '../i18n';

export const MAX_PASSWORD_LENGTH = 128;
export const MIN_PASSWORD_LENGTH = 8;

/** Stable codes clients can branch on (`{ error, code }` responses). */
export type PasswordErrorCode = 'PASSWORD_TOO_SHORT' | 'PASSWORD_TOO_LONG' | 'WEAK_PASSWORD';

export interface PasswordValidationResult {
  isValid: boolean;
  score: number;
  /** Localized message (request language). */
  message?: string;
  code?: PasswordErrorCode;
  /** zxcvbn hints; zxcvbn only speaks English. */
  feedback?: {
    warning?: string;
    suggestions?: string[];
  };
}

/**
 * Validates password strength
 * @param password - Password to validate
 * @param userInputs - Optional user inputs (email, name, etc) to check against
 * @param minScore - Minimum required score (0-4), default is 2
 * @param locale - Language of `message` (req.locale); pt-BR when omitted
 * @returns Validation result
 */
export const validatePasswordStrength = (
  password: string,
  userInputs: string[] = [],
  minScore: number = 2,
  locale?: Locale | string | null
): PasswordValidationResult => {
  // Basic validation
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return {
      isValid: false,
      score: 0,
      code: 'PASSWORD_TOO_SHORT',
      message: t(locale, 'errors.password.tooShort', { min: MIN_PASSWORD_LENGTH }),
    };
  }

  // zxcvbn is super-linear in input length (2,000 chars blocks the event loop
  // for ~45s), so reject long inputs before scoring them.
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      isValid: false,
      score: 0,
      code: 'PASSWORD_TOO_LONG',
      message: t(locale, 'errors.password.tooLong', { max: MAX_PASSWORD_LENGTH }),
    };
  }

  // Filter out empty user inputs
  const filteredInputs = userInputs.filter(input => input && input.trim().length > 0);

  // Use zxcvbn to calculate strength
  const result = zxcvbn(password, filteredInputs);

  // Check if meets minimum score
  if (result.score < minScore) {
    return {
      isValid: false,
      score: result.score,
      code: 'WEAK_PASSWORD',
      message: t(locale, 'errors.password.weak'),
      feedback: {
        warning: result.feedback.warning,
        suggestions: result.feedback.suggestions,
      },
    };
  }

  return {
    isValid: true,
    score: result.score,
  };
};
