import type { Request } from 'express';
import morgan from 'morgan';

morgan.token('path', (req) => ((req as Request).originalUrl || req.url || '').split('?')[0]);

/**
 * One line per request. Without what comes after `?` (searches, sign-in codes)
 * and without the referrer, which is an address too.
 */
export const accessLog = (stream?: morgan.StreamOptions) =>
  morgan(':remote-addr [:date[clf]] ":method :path HTTP/:http-version" :status :res[content-length] ":user-agent"', { stream });
