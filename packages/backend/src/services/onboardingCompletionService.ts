/**
 * Onboarding completion outside the web wizard.
 *
 * The wizard (`onboardingController.completeOnboarding`) is the normal way an
 * account gets `onboarding_completed_at`. But a person rescued through
 * WhatsApp finishes the "primeiras tarefas" step by simply sending Jarvi what
 * they need to do. If we did not stamp completion here, they would keep
 * being a ghost in PostHog, keep getting rescue nudges, and the web app would
 * bounce them back to `/criar-conta` when they tried to "organize on the
 * computer".
 *
 * The first task ID is saved with completion. `onboarding_journey_completed_at`
 * stays null on purpose: the first time they open the web chat, the backend
 * still walks them through prazo/horário/lembrete of those first tasks.
 */
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { campaignForAccount, campaignProperties } from './onboardingAttribution';
import { captureServer } from './posthogService';

export interface MarkOnboardingCompletedInput {
  userId: string;
  /** Used to exclude eval accounts. */
  email?: string | null;
  taskId?: string;
  taskCount?: number;
  now?: Date;
}

/**
 * Stamps `onboarding_completed_at` when it is still null. Returns true only
 * for the call that actually flipped it, so telemetry fires once.
 */
export async function markOnboardingCompletedViaWhatsapp(
  input: MarkOnboardingCompletedInput,
): Promise<boolean> {
  const nowIso = (input.now ?? new Date()).toISOString();
  const taskIds = input.taskId ? JSON.stringify([input.taskId]) : null;
  type Account = { email: string; signup_attribution_json: string | null };
  const account = isPostgreSQL()
    ? (await getPool().query<Account>(
        `UPDATE users SET onboarding_completed_at = $1, updated_at = $1, onboarding_task_ids_json = $3
         WHERE id = $2 AND onboarding_completed_at IS NULL
         RETURNING email, signup_attribution_json`,
        [nowIso, input.userId, taskIds],
      )).rows[0]
    : await getDatabase().get<Account>(
        `UPDATE users SET onboarding_completed_at = ?, updated_at = ?, onboarding_task_ids_json = ?
         WHERE id = ? AND onboarding_completed_at IS NULL
         RETURNING email, signup_attribution_json`,
        [nowIso, nowIso, taskIds, input.userId],
      );
  if (!account) return false;

  const context = {
    source: 'whatsapp',
    ...campaignProperties(campaignForAccount(account.signup_attribution_json)),
  };
  const email = account.email || input.email;
  // Match the wizard's last step and use the attribution saved at signup.
  captureServer(input.userId, 'onboarding_step_completed', {
    step: 'first_tasks',
    step_index: 5,
    step_count: 6,
    ...context,
  }, email);
  captureServer(input.userId, 'onboarding_completed', {
    task_count: input.taskCount ?? 1,
    has_created_tasks: (input.taskCount ?? 1) > 0,
    skipped_steps: [],
    d1_reminder_scheduled: false,
    ...context,
  }, email);

  return true;
}
