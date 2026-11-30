import { Request, Response, NextFunction } from 'express';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { syncSubscriptionFromStripe } from '../services/stripeService';
import {
  isProUser,
  planLimitBody,
  proRequiredBody,
  reserveQuota,
  type ProFeature,
  type UsageKind,
} from '../services/planService';
import { sendError } from '../i18n/http';
import { t } from '../i18n';

interface UserWithSubscription {
  id: string;
  subscription_status: string;
  trial_ends_at: string | null;
  stripe_subscription_id: string | null;
}

const ACTIVE_STATUSES = new Set(['active', 'trialing']);

/**
 * 403 paywall answer: `{ error, code: 'SUBSCRIPTION_REQUIRED', message, subscriptionStatus }`.
 * Clients branch on `code` (the web's apiClient fires `jarvi:subscription_required`).
 */
function sendSubscriptionRequired(
  req: Request,
  res: Response,
  key: 'errors.subscription.required' | 'errors.subscription.requiredAny',
  subscriptionStatus: string | undefined,
): void {
  const message = t(req.locale, key);
  sendError(res, req, 403, 'SUBSCRIPTION_REQUIRED', key, undefined, {
    message,
    subscriptionStatus,
  });
}

function isTrialStillActive(trialEndsAtIso: string | null): boolean {
  if (!trialEndsAtIso) return false;
  const trialEnd = new Date(trialEndsAtIso);
  if (Number.isNaN(trialEnd.getTime())) return false;
  return trialEnd.getTime() > Date.now();
}

/**
 * Middleware to require an active subscription (trialing or active)
 * Use this middleware on routes that require a paid subscription
 */
export async function requireActiveSubscription(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Local dev skips the paywall so an expired trial can still load tasks.
    if (process.env.NODE_ENV !== 'production') {
      next();
      return;
    }

    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let user = await getUserSubscriptionStatus(userId);

    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    let isActive = computeIsActive(user);

    // Auto-heal: if DB says not-active but we have a Stripe subscription ID, our DB
    // may be stale (e.g. webhooks arrived out of order or an invoice event was missed).
    // Pull live state from Stripe and re-check before rejecting the request.
    if (!isActive && user.stripe_subscription_id) {
      const syncedStatus = await syncSubscriptionFromStripe(
        userId,
        user.stripe_subscription_id
      );
      if (syncedStatus && ACTIVE_STATUSES.has(syncedStatus)) {
        user = await getUserSubscriptionStatus(userId);
        if (user) {
          isActive = computeIsActive(user);
        }
      }
    }

    if (!isActive) {
      sendSubscriptionRequired(req, res, 'errors.subscription.required', user?.subscription_status);
      return;
    }

    next();
  } catch (error) {
    console.error('Subscription check error:', error);
    sendError(res, req, 500, 'SUBSCRIPTION_CHECK_FAILED', 'errors.subscription.verifyFailed');
  }
}

function computeIsActive(user: UserWithSubscription): boolean {
  return (
    user.subscription_status === 'active' ||
    (user.subscription_status === 'trialing' &&
      isTrialStillActive(user.trial_ends_at))
  );
}

/**
 * Middleware to require a subscription (any status except 'none')
 * Use this to check if user has ever subscribed
 */
export async function requireSubscription(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let user = await getUserSubscriptionStatus(userId);

    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    let hasSubscription = computeHasSubscription(user);

    // Same auto-heal path as requireActiveSubscription (see rationale there).
    if (!hasSubscription && user.stripe_subscription_id) {
      const syncedStatus = await syncSubscriptionFromStripe(
        userId,
        user.stripe_subscription_id
      );
      if (syncedStatus) {
        user = await getUserSubscriptionStatus(userId);
        if (user) {
          hasSubscription = computeHasSubscription(user);
        }
      }
    }

    if (!hasSubscription) {
      sendSubscriptionRequired(req, res, 'errors.subscription.requiredAny', user?.subscription_status);
      return;
    }

    next();
  } catch (error) {
    console.error('Subscription check error:', error);
    sendError(res, req, 500, 'SUBSCRIPTION_CHECK_FAILED', 'errors.subscription.verifyFailed');
  }
}

function computeHasSubscription(user: UserWithSubscription): boolean {
  const hasValidTrial =
    user.subscription_status === 'trialing' &&
    isTrialStillActive(user.trial_ends_at);

  return (
    user.subscription_status !== 'none' &&
    (user.subscription_status !== 'trialing' || hasValidTrial)
  );
}

/**
 * Helper function to get user's subscription status
 */
async function getUserSubscriptionStatus(
  userId: string
): Promise<UserWithSubscription | null> {
  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const result = await client.query(
        'SELECT id, subscription_status, trial_ends_at, stripe_subscription_id FROM users WHERE id = $1',
        [userId]
      );
      return result.rows[0] || null;
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    const result = await db.get<UserWithSubscription>(
      'SELECT id, subscription_status, trial_ends_at, stripe_subscription_id FROM users WHERE id = ?',
      [userId]
    );
    return result ?? null;
  }
}

// ---------------------------------------------------------------------------
// Plans (Grátis / Pro). See planService.
// ---------------------------------------------------------------------------

/** Pro-only features: Grátis users get 403 `pro_required`. */
export function requirePro(feature: ProFeature) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      if (!(await isProUser(userId))) {
        res.status(403).json(proRequiredBody(feature, req.locale));
        return;
      }
      next();
    } catch (error) {
      console.error('Plan check error:', error);
      res.status(500).json({ error: 'Failed to verify plan' });
    }
  };
}

/**
 * Grátis monthly limit for something created by this request. The slot is
 * held before the handler runs (so two requests can't both take the last
 * one) and kept only when the request succeeds (2xx) with the created item's
 * id; otherwise it is given back. `idOf` reads that id from the JSON response
 * (default `id`).
 */
export function enforceQuota(
  kind: UsageKind,
  idOf: (body: unknown) => string | null | undefined = (body) =>
    body && typeof body === 'object' ? ((body as { id?: unknown }).id as string | undefined) : undefined,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      const hold = await reserveQuota(userId, kind);
      const { check } = hold;
      if (!check.allowed) {
        res.status(403).json(planLimitBody(kind, check, req.locale));
        return;
      }
      if (check.plan === 'free') {
        let createdId: string | null = null;
        const json = res.json.bind(res);
        res.json = (body: unknown) => {
          const id = idOf(body);
          if (typeof id === 'string' && id) createdId = id;
          return json(body);
        };
        let settled = false;
        const settle = () => {
          if (settled) return;
          settled = true;
          if (res.statusCode >= 200 && res.statusCode < 300 && createdId) void hold.commit([createdId]);
          else void hold.release();
        };
        res.on('finish', settle);
        res.on('close', settle);
      }
      next();
    } catch (error) {
      console.error('Plan check error:', error);
      res.status(500).json({ error: 'Failed to verify plan' });
    }
  };
}
