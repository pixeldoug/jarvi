/**
 * Request language (docs/decisions/0005-i18n.md):
 *
 *   X-Jarvi-Locale header -> users.locale (signed in) -> Accept-Language -> pt-BR
 *
 * `localeMiddleware` runs before any route and sets `req.locale` from the
 * header or Accept-Language (it cannot know the user yet). Then
 * `authenticateToken` (middleware/auth.ts) calls `applyUserLocale`, so on every
 * authenticated route `req.locale` already honours users.locale when the
 * client did not send X-Jarvi-Locale. Handlers can therefore read `req.locale`
 * synchronously.
 *
 * Routes that identify the user some other way (no authenticateToken, e.g.
 * a login handler that just found the user row) call
 * `await getRequestLocale(req, userId)`, which consults the DB lazily (cached)
 * and updates req.locale.
 *
 * Code without a request (schedulers, queues) uses `getUserLocale(userId)`.
 */
import type { NextFunction, Request, Response } from 'express';
import {
  DEFAULT_LOCALE,
  LOCALE_HEADER,
  matchLocale,
  parseAcceptLanguage,
  type Locale,
} from '../i18n/locale';
import { findUserLocale } from '../i18n/userLocale';

export { getUserLocale, invalidateUserLocale, saveUserLocale } from '../i18n/userLocale';

export type LocaleSource = 'header' | 'user' | 'accept-language' | 'default';

declare global {
  namespace Express {
    interface Request {
      /** Language for messages in this response. Set by localeMiddleware. */
      locale: Locale;
      /** Where `locale` came from; `header` is never overridden by users.locale. */
      localeSource?: LocaleSource;
    }
  }
}

const headerLocale = (req: Request): Locale | null => {
  const raw = req.get(LOCALE_HEADER);
  return matchLocale(raw);
};

const acceptLanguageLocale = (req: Request): Locale | null => {
  for (const tag of parseAcceptLanguage(req.get('accept-language'))) {
    const match = matchLocale(tag);
    if (match) return match;
  }
  return null;
};

/** Locale from the request alone (no DB). */
export const resolveLocaleFromHeaders = (
  req: Request,
): { locale: Locale; source: LocaleSource } => {
  const fromHeader = headerLocale(req);
  if (fromHeader) return { locale: fromHeader, source: 'header' };
  const fromAccept = acceptLanguageLocale(req);
  if (fromAccept) return { locale: fromAccept, source: 'accept-language' };
  return { locale: DEFAULT_LOCALE, source: 'default' };
};

export const localeMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  const { locale, source } = resolveLocaleFromHeaders(req);
  req.locale = locale;
  req.localeSource = source;
  res.setHeader('Content-Language', locale);
  next();
};

/**
 * Applies users.locale to the request unless the client sent X-Jarvi-Locale.
 * Never throws; on a DB error the header/Accept-Language locale stays.
 */
export const applyUserLocale = async (req: Request, userId: string): Promise<Locale> => {
  if (!req.locale) {
    const { locale, source } = resolveLocaleFromHeaders(req);
    req.locale = locale;
    req.localeSource = source;
  }
  if (req.localeSource === 'header' || req.localeSource === 'user') return req.locale;
  const stored = await findUserLocale(userId);
  if (stored) {
    req.locale = stored;
    req.localeSource = 'user';
    if (!req.res?.headersSent) req.res?.setHeader('Content-Language', stored);
  }
  return req.locale;
};

/**
 * Request locale following the contract order. Pass `userId` when the user is
 * known but authenticateToken did not run (login, OTP verify); otherwise
 * req.user is used. Cheap when the header is present (no DB).
 */
export const getRequestLocale = async (req: Request, userId?: string | null): Promise<Locale> => {
  const id = userId ?? req.user?.id;
  if (id) return applyUserLocale(req, id);
  if (!req.locale) {
    const { locale, source } = resolveLocaleFromHeaders(req);
    req.locale = locale;
    req.localeSource = source;
  }
  return req.locale;
};

/**
 * Language for something sent to a known user outside this response (an
 * e-mail), following the same order as getRequestLocale, but without
 * touching req.locale or Content-Language. Public handlers that must not
 * reveal whether an account exists (forgot-password, resend-verification)
 * use this so their HTTP reply stays in the header/Accept-Language language.
 */
export const peekUserLocale = async (req: Request, userId: string): Promise<Locale> => {
  const { locale, source } =
    req.locale && req.localeSource
      ? { locale: req.locale, source: req.localeSource }
      : resolveLocaleFromHeaders(req);
  if (source === 'header' || source === 'user') return locale;
  return (await findUserLocale(userId)) ?? locale;
};
