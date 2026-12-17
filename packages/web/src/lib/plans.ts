/**
 * Plans: Grátis (free, monthly limits) and Pro. The limits and the month's
 * usage come from the API (`/api/subscriptions/status`); prices and checkout
 * from `usePlanOptions`; the words from the `subscription` catalog.
 *
 * The API answers a Grátis limit or a Pro-only feature with 403
 * `plan_limit_reached` / `pro_required`; `notifyPlanError` turns that into
 * PLAN_EVENT, which opens the UpgradeDialog.
 */

export type UsageKind = 'task' | 'note' | 'recording' | 'conversation';
export type ProFeature = 'whatsapp' | 'assistants' | 'memory' | 'reminder_channels' | 'watch';

/** Why the upgrade dialog opened. */
export type UpgradeReason =
  | { type: 'limit'; kind: UsageKind; limit: number | null; resetsAt?: string | null }
  | { type: 'pro'; feature: ProFeature }
  | { type: 'trial_ended' }
  | { type: 'manual' };

/**
 * Whole-percent saving of the yearly price over twelve monthly ones (both in
 * the same currency and unit): R$ 298,80 against 12 × R$ 34,90 is 29;
 * US$ 48 against 12 × US$ 6 is 33. The site's billing switch shows the same
 * number (`annualSavingsPercent` in
 * packages/marketing/app/[locale]/(site)/precos/pricingData.ts): change both
 * together. 0 when the prices give no saving.
 */
export function annualSavingsPercent(monthly: number, annual: number): number {
  if (!(monthly > 0) || !(annual > 0)) return 0;
  return Math.max(0, Math.round((1 - annual / (monthly * 12)) * 100));
}

/** Event the API client and the chat stream fire on a plan refusal. */
export const PLAN_EVENT = 'jarvi:plan_required';

/** `?checkout=success`: the query parameter Stripe Checkout returns to the app with. */
export const CHECKOUT_RETURN_PARAM = 'checkout';

/** When the API last refused a request for the plan (see planRefusedRecently). */
let lastPlanRefusalAt = 0;

/**
 * The API refused a request for the plan a moment ago: the upgrade dialog
 * explains it, so callers' generic error toasts are skipped.
 */
export function planRefusedRecently(windowMs = 2000): boolean {
  return Date.now() - lastPlanRefusalAt < windowMs;
}

/** Fires PLAN_EVENT for a plan error body. Returns whether it was one. */
export function notifyPlanError(status: number, body: unknown): boolean {
  if (status !== 403 || typeof body !== 'object' || body === null) return false;
  const data = body as Record<string, unknown>;
  let reason: UpgradeReason | null = null;
  if (data.error === 'plan_limit_reached' && typeof data.kind === 'string') {
    reason = {
      type: 'limit',
      kind: data.kind as UsageKind,
      limit: typeof data.limit === 'number' ? data.limit : null,
      resetsAt: typeof data.resetsAt === 'string' ? data.resetsAt : null,
    };
  } else if (data.error === 'pro_required' && typeof data.feature === 'string') {
    reason = { type: 'pro', feature: data.feature as ProFeature };
  }
  if (!reason) return false;
  lastPlanRefusalAt = Date.now();
  window.dispatchEvent(new CustomEvent<UpgradeReason>(PLAN_EVENT, { detail: reason }));
  return true;
}

/** Opens the upgrade dialog from anywhere (UpgradeButton, links). */
export function openUpgrade(reason: UpgradeReason = { type: 'manual' }): void {
  window.dispatchEvent(new CustomEvent<UpgradeReason>(PLAN_EVENT, { detail: reason }));
}
