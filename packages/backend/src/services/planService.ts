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
import { randomUUID } from 'node:crypto';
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

/**
 * Inserts the hold rows only if they fit under the limit, as one step no
 * other request can interleave with: a single INSERT … SELECT … WHERE count
 * on SQLite (statements run one at a time), and a transaction under a
 * per-user, per-kind advisory lock on Postgres. `used` = the count before.
 */
async function takeSlots(
  userId: string,
  kind: UsageKind,
  period: string,
  ids: string[],
  limit: number,
  createdAt: string,
): Promise<{ ok: boolean; used: number }> {
  const countSql = 'SELECT COUNT(*) AS count FROM plan_usage_items WHERE user_id = $1 AND kind = $2 AND period = $3';
  if (isPostgreSQL()) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`plan_usage:${userId}:${kind}`]);
      const used = Number((await client.query(countSql, [userId, kind, period])).rows[0]?.count) || 0;
      if (used + ids.length > limit) {
        await client.query('ROLLBACK');
        return { ok: false, used };
      }
      for (const id of ids) {
        await client.query(
          'INSERT INTO plan_usage_items (user_id, kind, item_id, period, created_at) VALUES ($1, $2, $3, $4, $5)',
          [userId, kind, id, period, createdAt],
        );
      }
      await client.query('COMMIT');
      return { ok: true, used };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  const db = getDatabase();
  const rows = ids.map(() => '(?, ?, ?, ?, ?)').join(', ');
  const result = await db.run(
    `INSERT INTO plan_usage_items (user_id, kind, item_id, period, created_at)
     SELECT * FROM (VALUES ${rows})
     WHERE (SELECT COUNT(*) FROM plan_usage_items WHERE user_id = ? AND kind = ? AND period = ?) + ? <= ?`,
    [...ids.flatMap((id) => [userId, kind, id, period, createdAt]), userId, kind, period, ids.length, limit],
  );
  const inserted = (result?.changes ?? 0) > 0;
  const after = Number((await db.get<{ count: number }>(sql(countSql), [userId, kind, period]))?.count) || 0;
  return { ok: inserted, used: inserted ? after - ids.length : after };
}

/** Slots held by a request that is still creating its items. */
const HOLD_PREFIX = 'hold:';
/** A hold left behind by a crash stops counting after this long. */
const HOLD_TTL_MS = 10 * 60 * 1000;

export interface UsageHold {
  check: QuotaCheck;
  /** The items were created: the held slots become theirs. Never throws. */
  commit(itemIds: string[]): Promise<void>;
  /** Bind one reserved slot in the item's own transaction. Call release after commit or rollback. */
  bindInTransaction(itemId: string, db: { exec(sql: string, params: unknown[]): Promise<number> }): Promise<void>;
  /** Nothing (more) was created: frees what is still held. Never throws. */
  release(): Promise<void>;
}

const NO_OP_HOLD = {
  commit: async () => undefined,
  bindInTransaction: async () => undefined,
  release: async () => undefined,
};

/**
 * Checks the limit and, on Grátis, takes the slots right away (before the
 * items exist) in one protected step: the count and the insert can't
 * interleave with another request, so of two requests for the last slot
 * exactly one gets it. Call `commit(ids)` once the items exist, or
 * `release()` if they were not created (release after commit does nothing,
 * so it fits a `finally`).
 */
export async function reserveQuota(userId: string, kind: UsageKind, amount = 1): Promise<UsageHold> {
  const { plan } = await getUserPlan(userId);
  if (plan === 'pro') return { check: { allowed: true, plan, used: 0, limit: null }, ...NO_OP_HOLD };
  const limit = FREE_LIMITS[kind];
  if (amount <= 0) {
    return { check: { allowed: true, plan, used: (await getUsage(userId))[kind], limit }, ...NO_OP_HOLD };
  }

  const period = usagePeriod();
  const now = new Date();
  // Holds a crashed request never committed or released.
  await exec(`DELETE FROM plan_usage_items WHERE user_id = $1 AND item_id LIKE $2 AND created_at < $3`, [
    userId,
    `${HOLD_PREFIX}%`,
    new Date(now.getTime() - HOLD_TTL_MS).toISOString(),
  ]);

  let held = Array.from({ length: amount }, () => `${HOLD_PREFIX}${randomUUID()}`);
  const taken = await takeSlots(userId, kind, period, held, limit, now.toISOString());

  const drop = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    const list = ids.map((_, i) => `$${i + 2}`).join(', ');
    await exec(`DELETE FROM plan_usage_items WHERE user_id = $1 AND item_id IN (${list})`, [userId, ...ids]);
  };

  if (!taken.ok) {
    held = [];
    return { check: { allowed: false, plan, used: taken.used, limit }, ...NO_OP_HOLD };
  }

  return {
    check: { allowed: true, plan, used: taken.used, limit },
    async bindInTransaction(itemId, db) {
      // Keep the hold ID until release. After a commit it no longer exists,
      // after a rollback it must still be released by the caller.
      if (held.length !== 1 || !itemId) throw new Error('Expected one usage reservation');
      const changed = await db.exec(
        'UPDATE plan_usage_items SET item_id = $1 WHERE user_id = $2 AND kind = $3 AND item_id = $4',
        [itemId, userId, kind, held[0]],
      );
      if (!changed) throw new Error('Usage reservation expired');
    },
    async commit(itemIds) {
      try {
        const ids = [...new Set(itemIds.filter(Boolean))];
        const pairs = ids.slice(0, held.length);
        for (let i = 0; i < pairs.length; i += 1) {
          await exec('UPDATE plan_usage_items SET item_id = $1 WHERE user_id = $2 AND item_id = $3', [
            pairs[i],
            userId,
            held[i],
          ]);
        }
        const unused = held.slice(pairs.length);
        held = [];
        await drop(unused);
        // More items than held slots (should not happen): count them anyway.
        if (ids.length > pairs.length) await recordUsage(userId, kind, ids.slice(pairs.length));
      } catch (err) {
        console.error('[plan] failed to commit usage:', err);
      }
    },
    async release() {
      try {
        const ids = held;
        held = [];
        await drop(ids);
      } catch (err) {
        console.error('[plan] failed to release held usage:', err);
      }
    },
  };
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
