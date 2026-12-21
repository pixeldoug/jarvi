import type { Request, Response } from 'express';
import morgan from 'morgan';

export function accessLog(stream?: morgan.StreamOptions) {
  return morgan<Request, Response>('combined', {
    stream,
    // Morgan runs at response finish, while a mounted router may still
    // have its prefix stripped from req.url. Match the URL Morgan records.
    skip: req => /^\/api\/(mail|gmail|google-calendar)\//i.test(req.originalUrl || req.url || ''),
  });
}
