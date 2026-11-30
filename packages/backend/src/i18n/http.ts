/**
 * Localized API errors: `{ error: <message in the request language>, code }`
 * (docs/decisions/0005-i18n.md). `code` is a stable UPPER_SNAKE id clients can
 * branch on; `error` is for display only.
 *
 *   import { sendError } from '../i18n/http';
 *   return sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
 *   sendError(res, req, 400, 'IMAGE_TOO_LARGE', 'errors.imageTooLarge', { max: '4MB' }, { field: 'avatar' });
 *
 *   res.status(400).json(localizedError(req, 'INVALID_LOCALE', 'errors.invalidLocale'));
 *   localizedError(locale, 'INTERNAL', 'errors.internal'); // locale string works too
 */
import type { Request, Response } from 'express';
import { t, type TranslationKey, type TranslationVars } from './index';
import type { Locale } from './locale';

export interface LocalizedErrorBody {
  error: string;
  code: string;
  [extra: string]: unknown;
}

const localeOf = (source: Request | Locale | string | null | undefined): string | undefined =>
  typeof source === 'object' && source !== null ? source.locale : source ?? undefined;

/** Builds the error body without sending it. */
export const localizedError = (
  source: Request | Locale | string | null | undefined,
  code: string,
  key: TranslationKey,
  vars?: TranslationVars,
  extra?: Record<string, unknown>,
): LocalizedErrorBody => ({
  ...(extra ?? {}),
  error: t(localeOf(source), key, vars),
  code,
});

/**
 * Sends `{ error, code, ...extra }` with `status`. Returns void so handlers can
 * `return sendError(...)`. `extra` keeps existing fields (e.g. `feedback`,
 * `pendingVerification`) next to the localized message.
 */
export const sendError = (
  res: Response,
  req: Request,
  status: number,
  code: string,
  key: TranslationKey,
  vars?: TranslationVars,
  extra?: Record<string, unknown>,
): void => {
  res.status(status).json(localizedError(req, code, key, vars, extra));
};
