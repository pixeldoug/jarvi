import { Router, type Request, type Response, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { sendError } from '../i18n/http';
import { authenticateToken } from '../middleware/auth';
import { enforceQuota } from '../middleware/requireSubscription';
import { callback, complete, start, status } from '../services/mail/connections';
import { mailConfig, type MailConfig, type ProviderId } from '../services/mail/providers';
import { disconnect } from '../services/mail/store';
import { dueDate } from '../services/mail/analysis';
import { analyze, createMailTask, preview } from '../services/mail/tasks';

const router = Router();
const nonce = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const provider = z.enum(['gmail', 'outlook']);

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

// Public callback only saves a short-lived encrypted code. No token exchange
// here, and no provider text, code or token in the redirect to the app.
router.get('/:provider/callback', async (req, res) => {
  const name = provider.safeParse(req.params.provider);
  const config = name.success && mailConfig(name.data);
  if (!config) return sendError(res, req, 404, 'NOT_FOUND', 'errors.notFound');
  const url = new URL('/apps', config.frontend);
  url.searchParams.set('app', config.provider === 'gmail' ? 'gmail' : 'outlook-mail');
  url.searchParams.set('mail', 'error');
  try {
    const state = z.union([nonce, z.string().max(256).regex(/^v1\.[a-zA-Z0-9_-]+$/)]).parse(req.query.state);
    const code = req.query.error === undefined ? z.string().min(1).max(8192).parse(req.query.code) : null;
    const handoff = await callback(config, state, code);
    if (handoff) {
      url.searchParams.set('mail', 'confirm');
      url.searchParams.set('handoff', handoff);
    }
  } catch {
    // Malformed or expired callback: return the same generic failure.
  }
  res.redirect(url.toString());
});

router.use(authenticateToken);
const mailLimit = () => rateLimit({
  windowMs: 60_000, limit: 8, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => req.user!.id,
  handler: (req, res) => sendError(res, req, 429, 'RATE_LIMITED', 'errors.tooManyRequests'),
});

const throttle = mailLimit();

type Action = (req: Request, res: Response, user: string, name: ProviderId) => Promise<void>;
const handle = (action: Action): RequestHandler => async (req, res) => {
  if (!req.user?.id) return sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
  try {
    const name = provider.safeParse(req.params.provider);
    if (!name.success) return sendError(res, req, 404, 'NOT_FOUND', 'errors.notFound');
    await action(req, res, req.user.id, name.data);
  } catch {
    // Never log provider exceptions, bodies, tokens, headers or SQL params.
    sendError(res, req, 502, 'MAIL_FAILED', 'errors.mailFailed');
  }
};

type ConfiguredAction = (req: Request, res: Response, user: string, config: MailConfig) => Promise<void>;
const configured = (action: ConfiguredAction) => handle(async (req, res, user, name) => {
  const config = mailConfig(name);
  if (!config) return sendError(res, req, 404, 'MAIL_UNAVAILABLE', 'errors.notFound');
  await action(req, res, user, config);
});

router.get('/:provider/status', handle(async (_req, res, user, name) => {
  res.json(await status(user, name));
}));

router.post('/:provider/connect', throttle, configured(async (req, res, user, config) => {
  const input = z.union([
    z.strictObject({ consent: z.literal(true) }),
    z.strictObject({ consent: z.literal(true), bodyAccess: z.literal(true), accountId: z.uuid() }),
  ]).safeParse(req.body);
  if (!input.success) return sendError(res, req, 400, 'CONSENT_REQUIRED', 'errors.validation');
  res.json(await start(config, user, 'accountId' in input.data ? input.data.accountId : undefined));
}));

router.post('/:provider/complete', configured(async (req, res, user, config) => {
  const input = z.object({ handoff: nonce, verifier: nonce }).safeParse(req.body);
  if (!input.success || !await complete(config, user, input.data.handoff, input.data.verifier)) {
    return sendError(res, req, 400, 'INVALID_HANDOFF', 'errors.validation');
  }
  res.json({ success: true });
}));

router.delete('/:provider/accounts/:id', handle(async (req, res, user, name) => {
  if (!await disconnect(user, name, req.params.id)) {
    return sendError(res, req, 404, 'MAIL_ACCOUNT_NOT_FOUND', 'errors.notFound');
  }
  res.json({ success: true });
}));

router.post('/:provider/accounts/:id/preview', throttle, configured(async (req, res, user, config) => {
  const suggestions = await preview(config, user, req.params.id);
  if (!suggestions) return sendError(res, req, 404, 'MAIL_ACCOUNT_NOT_FOUND', 'errors.notFound');
  res.json({ suggestions });
}));

router.post('/:provider/accounts/:id/analyze', mailLimit(), configured(async (req, res, user, config) => {
  const input = z.strictObject({
    shareWithOpenAI: z.literal(true), ticket: z.string().min(1).max(2048),
  }).safeParse(req.body);
  if (!input.success) return sendError(res, req, 400, 'CONSENT_REQUIRED', 'errors.validation');
  const suggestions = await analyze(config, user, req.params.id, input.data.ticket, req.locale);
  if (!suggestions) return sendError(res, req, 409, 'MAIL_PREVIEW_CHANGED', 'errors.validation');
  res.json({ suggestions });
}));

router.post('/:provider/accounts/:id/tasks', enforceQuota('task'), configured(async (req, res, user, config) => {
  const input = z.object({
    confirmed: z.literal(true), ticket: z.string().max(512), title: z.string().trim().min(1).max(200),
    dueDate: dueDate.optional(),
  }).safeParse(req.body);
  if (!input.success) return sendError(res, req, 400, 'CONFIRMATION_REQUIRED', 'errors.validation');
  const task = await createMailTask(config, user, req.params.id, input.data.ticket, input.data.title, input.data.dueDate);
  if (!task) return sendError(res, req, 409, 'MAIL_PREVIEW_CHANGED', 'errors.validation');
  res.status(201).json(task);
}));

export default router;
