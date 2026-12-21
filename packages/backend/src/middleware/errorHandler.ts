import { Request, Response, NextFunction } from 'express';
import { isDevelopment } from '../config/environment';
import type { TranslationKey, TranslationVars } from '../i18n';
import { localizedError } from '../i18n/http';

export interface AppError extends Error {
  statusCode?: number;
  isOperational?: boolean;
  /** Stable UPPER_SNAKE code for the response (docs/decisions/0005-i18n.md). */
  code?: string;
  /** Catalog key for the user-facing message; `message` stays for the logs. */
  i18nKey?: TranslationKey;
  i18nVars?: TranslationVars;
}

export const createError = (
  message: string,
  statusCode: number = 500,
  isOperational: boolean = true,
  i18n?: { code: string; key: TranslationKey; vars?: TranslationVars }
): AppError => {
  const error = new Error(message) as AppError;
  error.statusCode = statusCode;
  error.isOperational = isOperational;
  if (i18n) {
    error.code = i18n.code;
    error.i18nKey = i18n.key;
    error.i18nVars = i18n.vars;
  }
  return error;
};

const STABLE_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * Last-resort handler. Answers `{ success: false, error: <message in the
 * request language>, code }` like the rest of the API; the raw message (and
 * stack) only go out in development, as `detail` / `stack`.
 */
export const errorHandler = (
  error: AppError,
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const statusCode = error.statusCode || 500;
  // Malformed mail requests can fail before the router (e.g. JSON parser).
  // Even in development, suppress the URL, body, stack and provider details.
  if (/^\/api\/(?:mail|gmail)\//i.test(req.originalUrl)) {
    res.set('Cache-Control', 'no-store');
    res.status(statusCode).json(localizedError(req, 'MAIL_FAILED', 'errors.mailFailed'));
    return;
  }

  // Log error in development
  if (isDevelopment()) {
    console.error('Error:', {
      message: error.message,
      stack: error.stack,
      url: req.url,
      method: req.method,
      body: req.body,
      params: req.params,
      query: req.query,
    });
  }

  const code =
    error.code && STABLE_CODE.test(error.code)
      ? error.code
      : statusCode >= 500
        ? 'INTERNAL'
        : statusCode === 404
          ? 'NOT_FOUND'
          : 'BAD_REQUEST';
  const key: TranslationKey =
    error.i18nKey ??
    (statusCode >= 500 ? 'errors.internal' : statusCode === 404 ? 'errors.notFound' : 'errors.validation');

  res.status(statusCode).json({
    success: false,
    ...localizedError(req, code, key, error.i18nVars),
    ...(isDevelopment() && { detail: error.message, stack: error.stack }),
  });
};

export const notFoundHandler = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const error = createError(`Route ${req.originalUrl} not found`, 404, true, {
    code: 'ROUTE_NOT_FOUND',
    key: 'errors.routeNotFound',
    vars: { path: req.originalUrl },
  });
  next(error);
};
