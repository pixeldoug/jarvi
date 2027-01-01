import { randomInt, randomUUID } from 'node:crypto';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { isWebBrowser } from '../utils/clientPlatform';

// One immutable cohort. A new hypothesis needs a new experiment (including cookie and tables).
export const OFFER = 'chatgpt_pro_v2';
export const VISIT_TTL = 90 * 86400_000;
export type Visit = { id: string; variant: 'A' | 'B' | 'C' };
export type AccountOffer = Visit & {
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string;
  trial_ends_at: Date | string | null;
  checkout_attempt: string | null;
  checkout_session: string | null;
};

// JARVI_OFFICIAL_OFFER=A|B|C is the one offer every new web account gets. It
// replaces the draw: while it is set nobody enters the experiment, and changing
// the value swaps the offer for the next accounts only. A is Grátis/Pro.
const OFFICIAL_CAMPAIGN = 'official';

function officialChoice() {
  const value = process.env.JARVI_OFFICIAL_OFFER?.trim();
  return value === 'A' || value === 'B' || value === 'C' ? value : undefined;
}

let warnedOfficial = false;

/** B or C when it can really be sold. Else undefined, which is Grátis/Pro. */
export function officialVariant(): 'B' | 'C' | undefined {
  const choice = officialChoice();
  if (!choice || choice === 'A') return;
  if (checkoutEnabled() && process.env.STRIPE_PRICE_ID && process.env.STRIPE_PRICE_ID_ANNUAL) return choice;
  // Never hold new accounts behind a checkout that cannot open.
  if (!warnedOfficial) {
    warnedOfficial = true;
    console.error('[official offer] ' + choice + ' is set but checkout is not ready: new accounts get Grátis/Pro');
  }
  return;
}

/** Names the terms a sign-up form showed, like a visit id does in the experiment. */
export const officialToken = (variant: 'B' | 'C') => OFFICIAL_CAMPAIGN + ':' + variant;

export function enrolling() {
  const env = process.env;
  return !officialChoice() && env.JARVI_CHATGPT_OFFER_V2 === 'running' && checkoutEnabled() && !!env.JARVI_CHATGPT_PROXY_KEY
    && !!env.JARVI_CHATGPT_CAMPAIGN?.trim() && !/[{}]/.test(env.JARVI_CHATGPT_CAMPAIGN)
    && !!env.STRIPE_PRICE_ID && !!env.STRIPE_PRICE_ID_ANNUAL;
}

export function checkoutEnabled() {
  const env = process.env;
  // Operational approval only. This flag cannot restrict Stripe itself.
  // Validate rejection of non-credit methods BEFORE subscription creation.
  if (env.JARVI_CHATGPT_CREDIT_ONLY_VERIFIED !== 'true') return false;
  // An official offer (A included) keeps checkout open for accounts already on B or C.
  if ((!officialChoice() && !['running', 'drain'].includes(env.JARVI_CHATGPT_OFFER_V2 ?? '')) ||
      env.JARVI_CHATGPT_TERMS_V2_APPROVED !== 'true' || !env.STRIPE_SECRET_KEY ||
      !env.STRIPE_WEBHOOK_SECRET || !env.APP_URL) return false;
  try {
    const url = new URL(env.APP_URL);
    return url.protocol === 'https:' ||
      (env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch {
    return false;
  }
}

// Both drivers support RETURNING. Bind every parameter once, in order.
async function one<T>(sql: string, args: unknown[]): Promise<T | undefined> {
  if (isPostgreSQL()) {
    let index = 0;
    return (await getPool().query(sql.replace(/\?/g, () => '$' + ++index), args)).rows[0];
  }
  return getDatabase().get<T>(sql, args);
}

export async function expose(input: {
  visit?: unknown; source?: unknown; medium?: unknown; campaign?: unknown;
}): Promise<Visit | undefined> {
  if (!enrolling()) return;
  const campaign = process.env.JARVI_CHATGPT_CAMPAIGN!;
  if (input.campaign != null && input.campaign !== campaign) return;
  if (typeof input.visit === 'string' && input.visit.length === 36) {
    const existing = await one<Visit & { consumed: number }>(
      `SELECT id, variant,
        CASE WHEN EXISTS (SELECT 1 FROM users WHERE offer_v2_visit_id = v.id)
               OR EXISTS (SELECT 1 FROM chatgpt_offer_v2_events WHERE visit_id = v.id AND kind = 'signup')
             THEN 1 ELSE 0 END AS consumed
       FROM chatgpt_offer_v2_visits v WHERE id = ? AND campaign = ? AND exposed_ms >= ?`,
      [input.visit, campaign, Date.now() - VISIT_TTL],
    );
    if (existing) return existing.consumed ? undefined : { id: existing.id, variant: existing.variant };
  }
  if (input.source !== 'chatgpt' || input.medium !== 'cpc' || input.campaign !== campaign) return;
  return one<Visit>(
    'INSERT INTO chatgpt_offer_v2_visits (id, campaign, variant, exposed_ms) VALUES (?, ?, ?, ?) RETURNING id, variant',
    [randomUUID(), campaign, (['A', 'B', 'C'] as const)[randomInt(3)], Date.now()],
  );
}

// Only called by INSERT paths. The opaque visit can select a stored offer, never a user.
// The unique index on users is the final arbiter for concurrent signups.
export class OfferChanged extends Error {}

export function offerChanged(error: unknown) {
  if (error instanceof OfferChanged) return true;
  const dbError = error as { constraint?: string; message?: string } | null;
  return dbError?.constraint === 'users_offer_v2_visit' ||
    dbError?.message?.includes('UNIQUE constraint failed: users.offer_v2_visit_id');
}

export async function signupOffer(token: unknown, internalEnd: string, attrs?: {
  utmSource?: unknown; utmMedium?: unknown; utmCampaign?: unknown;
}, userAgent?: string | string[]) {
  const official = officialVariant();
  if (official) {
    const web = isWebBrowser(userAgent);
    // The form showed other terms (an old tab, or a visit from the experiment) or
    // none: it was open before the offer was turned on. Ask for a new confirmation.
    if (token ? token !== officialToken(official) : web) throw new OfferChanged();
    // The native apps cannot sell a subscription: accounts created there keep
    // Grátis/Pro instead of being locked out with no way to add a card.
    if (!web) return { id: null, status: 'trialing', trialEndsAt: internalEnd };
    // One row per account, not per visitor. It fixes the terms of this account.
    const row = await one<Visit>(
      'INSERT INTO chatgpt_offer_v2_visits (id, campaign, variant, exposed_ms) VALUES (?, ?, ?, ?) RETURNING id, variant',
      [randomUUID(), OFFICIAL_CAMPAIGN, official, Date.now()],
    );
    if (!row) throw new Error('Official offer was not recorded');
    return { id: row.id, ...firstAccess(official, internalEnd) };
  }
  const { utmSource, utmMedium, utmCampaign } = attrs ?? {};
  // Campaign fields can veto a conflicting handoff. They never confer eligibility.
  if (token && [utmSource, utmMedium, utmCampaign].some(Boolean) &&
      (utmSource !== 'chatgpt' || utmMedium !== 'cpc' || utmCampaign !== process.env.JARVI_CHATGPT_CAMPAIGN)) {
    throw new OfferChanged();
  }
  const visit = enrolling() && typeof token === 'string' && token.length === 36
    ? await one<Visit>(
        `SELECT v.id, v.variant FROM chatgpt_offer_v2_visits v
         WHERE v.id = ? AND v.campaign = ? AND v.exposed_ms >= ?
           AND NOT EXISTS (SELECT 1 FROM users WHERE offer_v2_visit_id = v.id)
           AND NOT EXISTS (SELECT 1 FROM chatgpt_offer_v2_events WHERE visit_id = v.id AND kind = 'signup')`,
        [token, process.env.JARVI_CHATGPT_CAMPAIGN, Date.now() - VISIT_TTL],
      )
    : undefined;
  // A stale tab must not create an account on different terms without a new confirmation.
  if (token && !visit) throw new OfferChanged();
  return { id: visit?.id ?? null, ...firstAccess(visit?.variant, internalEnd) };
}

/** C starts with nothing until Stripe confirms the card. A and B start the internal trial. */
function firstAccess(variant: Visit['variant'] | undefined, internalEnd: string) {
  return variant === 'C'
    ? { status: 'none', trialEndsAt: null }
    : { status: 'trialing', trialEndsAt: internalEnd };
}

export async function accountOffer(userId: string) {
  return one<AccountOffer>(
    `SELECT v.id, v.variant, v.checkout_attempt, v.checkout_session, u.stripe_customer_id,
            u.stripe_subscription_id, u.subscription_status, u.trial_ends_at
     FROM users u JOIN chatgpt_offer_v2_visits v ON v.id = u.offer_v2_visit_id WHERE u.id = ?`, [userId],
  );
}

// Best effort enrichment for the existing registration event. The SQL ledger
// remains the measurement source even when product analytics is disabled.
export async function registrationOffer(user: { id: string; offer_v2_visit_id?: string | null }) {
  if (!user.offer_v2_visit_id) return {};
  const visit = await accountOffer(user.id).catch(() => undefined);
  return visit ? { [OFFER]: visit.variant } : {};
}

export function isSinglePlan(offer?: AccountOffer): offer is AccountOffer & { variant: 'B' | 'C' } {
  return offer?.variant === 'B' || offer?.variant === 'C';
}

export function needsSubscription(offer: AccountOffer) {
  if (!isSinglePlan(offer)) return false;
  const linked = !!offer.stripe_subscription_id;
  if (offer.subscription_status === 'active') return !linked;
  // B only has an internal trial. C only has a verified Stripe trial.
  const validTrial = offer.subscription_status === 'trialing' && offer.trial_ends_at &&
    new Date(offer.trial_ends_at).getTime() > Date.now();
  return !(validTrial && (offer.variant === 'C' ? linked : !linked));
}

// Stripe never reopens these. Past due, unpaid or paused ones are settled in the Portal.
const ENDED = ['canceled', 'incomplete_expired'];

/** The account already had its subscription (and C its trial) and may buy again, paying at once. */
export function subscriptionEnded(offer: AccountOffer) {
  return !!offer.stripe_subscription_id && ENDED.includes(offer.subscription_status);
}

export async function linkedIntegrations(userId: string) {
  const row = await one<{ gmail: boolean | number; calendar: boolean | number }>(
    `SELECT u.google_refresh_token IS NOT NULL AS gmail,
       EXISTS (SELECT 1 FROM google_calendar_connections g WHERE g.user_id = u.id) AS calendar
     FROM users u WHERE u.id = ?`, [userId],
  );
  return { gmail: !!row?.gmail, calendar: !!row?.calendar };
}

export async function offerBlocksSync(userId: string) {
  const offer = await accountOffer(userId);
  return !!offer && needsSubscription(offer);
}

type Kind = 'signup' | 'trial_started' | 'checkout_started' | 'checkout_completed'
  | 'checkout_unattributed' | 'direct_subscription'
  | 'checkout_closed' | 'payment' | 'cancel_scheduled' | 'canceled' | 'payment_failed';

/** True only the first time: a repeated Stripe delivery records nothing. */
export async function recordOfferEvent(
  id: string, kind: Kind, source: string, ms: number, amount?: number, currency?: string,
) {
  return !!await one(
    `INSERT INTO chatgpt_offer_v2_events (visit_id, kind, source_id, occurred_ms, amount_minor, currency)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING kind`,
    [id, kind, source, ms, amount ?? null, currency?.toUpperCase() ?? null],
  );
}

export async function recordSignup(offer: { id: string | null; status: string }, now: string) {
  if (!offer.id) return;
  try {
    await recordOfferEvent(offer.id, 'signup', offer.id, Date.parse(now));
    if (offer.status === 'trialing') {
      await recordOfferEvent(offer.id, 'trial_started', offer.id, Date.parse(now));
    }
  } catch {
    // The account was already inserted. Never prevent verification or login.
    console.error('[chatgpt_pro_v2] Reconcile missing signup events with users.offer_v2_visit_id');
  }
}

// Only a signed Checkout or a subscription created by our authenticated API
// can establish this mapping. The existing email fallback never does.
// Keep it after account deletion so the eventual cancellation is still measurable.
export function visitForSubscription(subscriptionId: string) {
  return one<Visit>(
    `SELECT v.id, v.variant FROM chatgpt_offer_v2_events e JOIN chatgpt_offer_v2_visits v ON v.id = e.visit_id
     WHERE e.kind IN ('checkout_completed', 'direct_subscription') AND e.source_id = ?`,
    [subscriptionId],
  );
}

export function checkoutUnattributed(subscriptionId: string) {
  return one(
    "SELECT 1 FROM chatgpt_offer_v2_events WHERE kind = 'checkout_unattributed' AND source_id = ?",
    [subscriptionId],
  );
}

// CAS protects simultaneous tabs. Stripe idempotency also covers a lost creation response.
export async function reserveCheckout(offer: AccountOffer, attempt: string) {
  return one<{ id: string }>(
    `UPDATE chatgpt_offer_v2_visits SET checkout_attempt = ?, checkout_session = NULL
     WHERE id = ? AND COALESCE(checkout_attempt, '') = ? AND COALESCE(checkout_attempt, '') <> 'deleting'
       AND EXISTS (SELECT 1 FROM users WHERE offer_v2_visit_id = ? AND COALESCE(stripe_subscription_id, '') = ?)
     RETURNING id`, [attempt, offer.id, offer.checkout_attempt ?? '', offer.id, offer.stripe_subscription_id ?? ''],
  );
}

export async function rememberCheckout(visit: string, attempt: string, session: string) {
  const saved = await one(
    'UPDATE chatgpt_offer_v2_visits SET checkout_session = ? WHERE id = ? AND checkout_attempt = ? RETURNING id',
    [session, visit, attempt],
  );
  if (!saved) throw new Error('Checkout attempt superseded');
  await recordOfferEvent(visit, 'checkout_started', session, Date.now());
}

// The deletion fence and session reservation update the same visit row. A
// creation still in flight can no longer publish its URL after deletion starts.
export async function fenceDeletion(visit: string) {
  const row = await one<{ checkout_session: string | null }>(
    `UPDATE chatgpt_offer_v2_visits SET checkout_attempt = 'deleting' WHERE id = ? RETURNING checkout_session`,
    [visit],
  );
  if (!row) throw new Error('Offer visit missing during deletion');
  return row.checkout_session;
}

export type Cleanup = {
  visit_id: string;
  owner_id: string;
  session_id: string | null;
  subscription_id: string | null;
  reason: 'deletion' | 'rejected';
};

export async function queueCleanup(job: Cleanup) {
  await one(
    `INSERT INTO chatgpt_offer_v2_cleanup (visit_id, owner_id, session_id, subscription_id, reason, retry_ms)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (visit_id, reason) DO NOTHING RETURNING visit_id`,
    [job.visit_id, job.owner_id, job.session_id, job.subscription_id, job.reason, Date.now() + 60000],
  );
}

export async function claimCleanup() {
  const now = Date.now();
  return one<Cleanup>(
    `UPDATE chatgpt_offer_v2_cleanup SET retry_ms = ?
     WHERE (visit_id, reason) = (SELECT visit_id, reason FROM chatgpt_offer_v2_cleanup
       WHERE retry_ms <= ? ORDER BY retry_ms LIMIT 1) AND retry_ms <= ?
     RETURNING visit_id, owner_id, session_id, subscription_id, reason`,
    [now + 60000, now, now],
  );
}

export async function cleanupKnown(subscription: string, includePending = true) {
  return !!await one(
    `SELECT 1 FROM chatgpt_offer_v2_events WHERE kind = 'checkout_closed' AND source_id = ?
     UNION ALL SELECT 1 FROM chatgpt_offer_v2_cleanup WHERE subscription_id = ? AND ? = 1 LIMIT 1`,
    [subscription, subscription, includePending ? 1 : 0],
  );
}

export async function finishCleanup(job: Cleanup, subscriptionId?: string) {
  if (subscriptionId) await recordOfferEvent(job.visit_id, 'checkout_closed', subscriptionId, Date.now());
  if (job.reason === 'rejected') {
    // Only release this exact rejected checkout. Never clear a newer one.
    await one(
      `UPDATE chatgpt_offer_v2_visits SET checkout_attempt = 'rejected', checkout_session = NULL
       WHERE id = ? AND checkout_session = ? AND checkout_attempt <> 'deleting'
       AND NOT EXISTS (SELECT 1 FROM users WHERE offer_v2_visit_id = ? AND stripe_subscription_id IS NOT NULL
         AND subscription_status NOT IN ('canceled', 'incomplete_expired'))
       RETURNING id`, [job.visit_id, job.session_id, job.visit_id],
    );
  }
  await removeCleanup(job);
}

export async function removeCleanup(job: Cleanup) {
  await one(
    `DELETE FROM chatgpt_offer_v2_cleanup WHERE visit_id = ? AND reason = ?
     AND COALESCE(session_id, '') = ? AND COALESCE(subscription_id, '') = ? RETURNING visit_id`,
    [job.visit_id, job.reason, job.session_id ?? '', job.subscription_id ?? ''],
  );
}
