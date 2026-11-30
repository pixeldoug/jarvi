/**
 * Plans: Grátis (free, forever, with monthly limits) and Pro (paid, or the
 * first 7 days of trial). See the pricing page (marketing /precos) for what
 * each plan includes; the limits here must match it.
 *
 * - `getUserPlan` says which plan a user is on right now.
 * - Monthly usage is counted per item in `plan_usage_items`: each task, note,
 *   recording (a note's audio) or conversation a Grátis user creates takes a
 *   slot in the month it was created. Deleting that item gives the slot back
 *   (`releaseUsage`), so a user at the limit can delete to keep going.
 *   Items created while on Pro (the trial included) never take a slot.
 * - Months are calendar months in UTC.
 */
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { syncSubscriptionFromStripe } from './stripeService';
import { DEFAULT_LOCALE, t, type Locale } from '../i18n';

export type Plan = 'free' | 'pro';

/** What the Grátis plan counts each month. */
export type UsageKind = 'task' | 'note' | 'recording' | 'conversation';

export const FREE_LIMITS: Record<UsageKind, number> = {
  task: 15,
  note: 5,
  recording: 2,
  conversation: 10,
};

export const USAGE_KINDS = Object.keys(FREE_LIMITS) as UsageKind[];

/** Only in the Pro plan. */
export type ProFeature = 'whatsapp' | 'assistants' | 'memory' | 'reminder_channels' | 'watch';

interface PlanRow {
  subscription_status: string | null;
  trial_ends_at: string | Date | null;
  stripe_subscription_id: string | null;
}

export interface UserPlan {
  plan: Plan;
  status: string;
  /** End of the 7-day trial, while it lasts. */
  trialEndsAt: string | null;
}

function sql(text: string): string {
  return isPostgreSQL() ? text : text.replace(/\$\d+/g, '?');
}

async function one<T>(text: string, params: unknown[]): Promise<T | null> {
  if (isPostgreSQL()) {
    const result = await getPool().query(text, params);
    return (result.rows[0] as T) ?? null;
  }
  return (await getDatabase().get<T>(sql(text), params)) ?? null;
}

async function many<T>(text: string, params: unknown[]): Promise<T[]> {
  if (isPostgreSQL()) {
    const result = await getPool().query(text, params);
    return result.rows as T[];
  }
  return (await getDatabase().all<T[]>(sql(text), params)) ?? [];
}

async function exec(text: string, params: unknown[]): Promise<void> {
  if (isPostgreSQL()) {
    await getPool().query(text, params);
    return;
  }
  await getDatabase().run(sql(text), params);
}

function toIso(value: string | Date | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isPro(row: PlanRow): boolean {
  if (row.subscription_status === 'active') return true;
  if (row.subscription_status !== 'trialing') return false;
  const end = toIso(row.trial_ends_at);
  return Boolean(end && new Date(end).getTime() > Date.now());
}

async function readPlanRow(userId: string): Promise<PlanRow | null> {
  return one<PlanRow>(
    'SELECT subscription_status, trial_ends_at, stripe_subscription_id FROM users WHERE id = $1',
    [userId],
  );
}

/**
 * The user's plan. A paying user whose row looks inactive is checked against
 * Stripe first (webhooks can arrive late), so they are never limited by
 * mistake. `JARVI_FORCE_PLAN=free|pro` overrides it outside production.
 */
export async function getUserPlan(userId: string): Promise<UserPlan> {
  const forced = process.env.JARVI_FORCE_PLAN;
  let row = await readPlanRow(userId);
  if (!row) return { plan: 'free', status: 'none', trialEndsAt: null };

  if (!isPro(row) && row.stripe_subscription_id) {
    const synced = await syncSubscriptionFromStripe(userId, row.stripe_subscription_id).catch(() => null);
    if (synced) row = (await readPlanRow(userId)) ?? row;
  }

  let plan: Plan = isPro(row) ? 'pro' : 'free';
  if (process.env.NODE_ENV !== 'production' && (forced === 'free' || forced === 'pro')) plan = forced;

  return {
    plan,
    status: row.subscription_status || 'none',
    trialEndsAt: row.subscription_status === 'trialing' ? toIso(row.trial_ends_at) : null,
  };
}

export async function isProUser(userId: string): Promise<boolean> {
  return (await getUserPlan(userId)).plan === 'pro';
}

// ---------------------------------------------------------------------------
// Monthly usage
// ---------------------------------------------------------------------------

/** '2026-11' for November 2026 (UTC). */
export function usagePeriod(date = new Date()): string {
  return date.toISOString().slice(0, 7);
}

/** First moment of the next month (UTC), when the counts start over. */
export function usageResetsAt(date = new Date()): string {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString();
}

export async function getUsage(userId: string): Promise<Record<UsageKind, number>> {
  const rows = await many<{ kind: string; count: number | string }>(
    'SELECT kind, COUNT(*) AS count FROM plan_usage_items WHERE user_id = $1 AND period = $2 GROUP BY kind',
    [userId, usagePeriod()],
  );
  const usage = { task: 0, note: 0, recording: 0, conversation: 0 } as Record<UsageKind, number>;
  for (const row of rows) {
    if (row.kind in usage) usage[row.kind as UsageKind] = Number(row.count) || 0;
  }
  return usage;
}

/** Takes a slot for each item (an item already counted is left as it is). */
export async function recordUsage(userId: string, kind: UsageKind, itemIds: string[]): Promise<void> {
  const ids = [...new Set(itemIds.filter(Boolean))];
  for (const id of ids) {
    await exec(
      `INSERT INTO plan_usage_items (user_id, kind, item_id, period, created_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [userId, kind, id, usagePeriod(), new Date().toISOString()],
    );
  }
}

/**
 * Gives back the slots of deleted items (whoever owned them; ids are unique).
 * Call it after a task, note or conversation is deleted. Never throws.
 */
export async function releaseUsage(kinds: UsageKind[], itemIds: string[]): Promise<void> {
  const ids = [...new Set(itemIds.filter(Boolean))];
  if (ids.length === 0 || kinds.length === 0) return;
  try {
    const kindList = kinds.map((_, i) => `$${i + 1}`).join(', ');
    const idList = ids.map((_, i) => `$${kinds.length + i + 1}`).join(', ');
    await exec(`DELETE FROM plan_usage_items WHERE kind IN (${kindList}) AND item_id IN (${idList})`, [
      ...kinds,
      ...ids,
    ]);
  } catch (err) {
    console.error('[plan] failed to release usage:', err);
  }
}

export interface QuotaCheck {
  allowed: boolean;
  plan: Plan;
  used: number;
  /** null in Pro (no limit). */
  limit: number | null;
}

/** Whether `amount` more of `kind` fit in this month's plan. Records nothing. */
export async function checkQuota(userId: string, kind: UsageKind, amount = 1): Promise<QuotaCheck> {
  const { plan } = await getUserPlan(userId);
  if (plan === 'pro') return { allowed: true, plan, used: 0, limit: null };
  const used = (await getUsage(userId))[kind];
  const limit = FREE_LIMITS[kind];
  return { allowed: used + amount <= limit, plan, used, limit };
}

/** Takes a slot per item for a Grátis user (Pro is not counted). Never throws. */
export async function recordFreeUsage(userId: string, kind: UsageKind, itemIds: string[]): Promise<void> {
  try {
    if ((await getUserPlan(userId)).plan === 'pro') return;
    await recordUsage(userId, kind, itemIds);
  } catch (err) {
    console.error('[plan] failed to record usage:', err);
  }
}

// ---------------------------------------------------------------------------
// Errors the API answers with (the web and the apps open the upgrade dialog)
// ---------------------------------------------------------------------------

export function planLimitBody(
  kind: UsageKind,
  check: Pick<QuotaCheck, 'used' | 'limit'>,
  locale: Locale = DEFAULT_LOCALE,
) {
  return {
    error: 'plan_limit_reached',
    kind,
    used: check.used,
    limit: check.limit,
    resetsAt: usageResetsAt(),
    message: t(locale, `errors.plans.limit_${kind}`, { limit: FREE_LIMITS[kind] }),
  };
}

export function proRequiredBody(feature: ProFeature, locale: Locale = DEFAULT_LOCALE) {
  return { error: 'pro_required', feature, message: t(locale, 'errors.plans.proRequired') };
}
