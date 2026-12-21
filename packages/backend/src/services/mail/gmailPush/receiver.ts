import express, { type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { historyId, pushConfig, type PushConfig } from './config';
import { wakeGmailMonitor } from './runner';
import { signal } from './watchStore';

const envelope = z.object({
  subscription: z.string().max(512),
  message: z.object({
    messageId: z.string().regex(/^\d{1,64}$/),
    publishTime: z.iso.datetime({ offset: true }),
    data: z.string().min(1).max(2048).regex(/^[A-Za-z0-9+/_-]+={0,2}$/),
  }),
});
const payload = z.strictObject({ emailAddress: z.email().max(254), historyId });
const identity = z.object({
  iss: z.enum(['https://accounts.google.com', 'accounts.google.com']),
  aud: z.string(), sub: z.string(), email_verified: z.literal(true), email: z.string(),
  iat: z.number().int(), exp: z.number().int(),
});

type Verify = (token: string, audience: string) => Promise<unknown>;
let client: OAuth2Client | undefined;
const verifyGoogle: Verify = async (idToken, audience) => {
  client ??= new OAuth2Client();
  const ticket = await client.verifyIdToken({ idToken, audience });
  return ticket.getPayload();
};

function decode(data: string) {
  const bytes = Buffer.from(data, 'base64url');
  if (bytes.toString('base64url') !== data.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')) return null;
  // Gmail can encode numeric history IDs as JSON numbers. Use the original
  // numeric lexeme on modern Node. Reject lossy conversions on older Node.
  const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    (key: string, value: unknown, ctx?: { source?: string }) => {
      if (key !== 'historyId' || typeof value !== 'number') return value;
      return ctx?.source ?? (Number.isSafeInteger(value) ? String(value) : null);
    });
  return payload.parse(raw);
}

export function receiver(verify: Verify = verifyGoogle, clock = Date.now): RequestHandler[] {
  const parse = express.json({ limit: 8192, inflate: false, strict: true });
  const limiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: false, legacyHeaders: false,
    keyGenerator: () => 'gmail-push', handler: (_req, res) => { res.status(429).end(); } });
  const authenticate: RequestHandler = async (req, res, next) => {
    const config = pushConfig();
    if (!config || req.originalUrl.includes('?')) return res.status(404).end();
    if (!req.is('application/json')) return res.status(415).end();
    const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token || token.length > 4096) return res.status(401).end();
    try {
      const claims = identity.parse(await verify(token, config.audience));
      const now = clock() / 1000;
      if (claims.email !== config.email || claims.sub !== config.subject || claims.aud !== config.audience ||
          claims.exp <= now || claims.iat > now + 60 || claims.iat < now - 3600 || claims.exp <= claims.iat) {
        return res.status(403).end();
      }
      res.locals.watchConfig = config;
    } catch {
      return res.status(401).end();
    }
    next();
  };
  const handle: RequestHandler = async (req, res) => {
    const config: PushConfig = res.locals.watchConfig;
    const body = envelope.safeParse(req.body);
    if (!body.success) return res.status(400).end();
    const { message, subscription } = body.data;
    if (subscription !== config.subscription) return res.status(403).end();
    const age = clock() - Date.parse(message.publishTime);
    if (!Number.isFinite(age) || age < -60_000) return res.status(400).end();
    // Stale redeliveries are covered by hourly reconciliation.
    if (age > 24 * 3600_000) return res.status(204).end();
    let event;
    try { event = decode(message.data); } catch { return res.status(400).end(); }
    if (!event) return res.status(400).end();
    try {
      if (await signal(config, event.emailAddress, event.historyId, clock())) wakeGmailMonitor();
      res.status(204).end();
    } catch {
      // No raw errors, bearer token, body, mailbox address or cursor in logs.
      res.status(503).end();
    }
  };
  return [
    (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    limiter, authenticate,
    (req, res, next) => parse(req, res, error => {
      if (error) res.status(error.status === 413 ? 413 : 400).end();
      else next();
    }),
    handle,
  ];
}
