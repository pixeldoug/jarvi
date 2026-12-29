import { accountOffer, isSinglePlan, needsSubscription, type AccountOffer } from '../services/chatgptOffer';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { applyUserLocale } from './locale';
import { sendError } from '../i18n/http';

// Extend Request interface to include user
declare global {
  namespace Express {
    interface Request {
      offerVariant?: AccountOffer['variant'];
      singlePlanOffer?: AccountOffer;
      user?: {
        hasOffer?: boolean;
        id: string;
        email: string;
        name: string;
      };
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}

export const authenticateToken = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  if (!token) {
    sendError(res, req, 401, 'ACCESS_TOKEN_REQUIRED', 'errors.accessTokenRequired');
    return;
  }


  try {
    const decoded = jwt.verify(token, JWT_SECRET) as {
      id: string;
      email: string;
      name: string;
    };

    req.user = decoded;
  } catch (error) {
    sendError(res, req, 403, 'INVALID_TOKEN', 'errors.invalidToken');
    return;
  }

  const authorize = async () => {
    // The experiment switch stops enrollment. Existing Stripe obligations and
    // trial restrictions follow the account, including after a new login.
    // Allocation is immutable and only happens on INSERT, before the first JWT.
    if (!req.user?.hasOffer) return next();
    const offer = await accountOffer(req.user.id);
    if (!offer) {
      sendError(res, req, 403, 'SUBSCRIPTION_REQUIRED', 'errors.subscription.required');
      return;
    }
    req.offerVariant = offer.variant;
    if (isSinglePlan(offer)) {
      req.singlePlanOffer = offer;
      const path = (req.baseUrl + req.path).toLowerCase().replace(/\/$/, '');
      const billing = path.startsWith('/api/subscriptions/');
      const recovery = path === '/api/auth/profile' || (req.method === 'DELETE' && path === '/api/users/me')
        || (req.method === 'GET' && ['/api/gmail/status', '/api/google-calendar/status'].includes(path))
        || (req.method === 'DELETE' && ['/api/gmail/disconnect', '/api/google-calendar/disconnect'].includes(path));
      const allowed = billing
        ? /^\/api\/subscriptions\/(status|prices|checkout|portal|card|cancel)$/.test(path)
        : recovery || !needsSubscription(offer);
      if (!allowed) {
        sendError(res, req, 403, 'SUBSCRIPTION_REQUIRED', 'errors.subscription.required');
        return;
      }
    }
    next();
  };

  // users.locale wins over Accept-Language when the client did not send
  // X-Jarvi-Locale (middleware/locale.ts). No locale read when the header is there.
  const locale = req.localeSource === 'header'
    ? Promise.resolve()
    : applyUserLocale(req, req.user.id).catch(() => undefined);
  void locale.then(authorize).catch(next);
};

export const generateToken = (user: {
  offer_v2_visit_id?: string | null;
  id: string;
  email: string;
  name: string;
}): string => {
  const { id, email, name, offer_v2_visit_id } = user;
  return jwt.sign({ id, email, name, ...(offer_v2_visit_id ? { hasOffer: true } : {}) }, JWT_SECRET, { expiresIn: '7d' });
};
