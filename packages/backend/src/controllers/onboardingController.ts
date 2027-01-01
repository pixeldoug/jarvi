import { offerChanged, signupOffer, recordSignup, registrationOffer } from '../services/chatgptOffer';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { onboardingCompletedAtIso } from '../utils/onboardingTimestamp';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { generateToken } from '../middleware/auth';
import { sendVerificationCode, sendOnboardingWelcomeTemplate } from '../services/whatsappService';
import {
  persistOnboardingLead,
  notifyNewAccountCreated,
} from './earlyAccessController';
import {
  fireMetaCompleteRegistration,
  syncOnboardingLeadWithUser,
  sessionUser,
  getInternalTrialEndsAtIso,
  signupLocale,
} from './authController';
import type { Locale } from '../i18n/locale';
import { t } from '../i18n';
import { composeOnboardingFollowUp, extractOnboardingTasks } from '../services/openaiService';
import { capitalizeTaskTitle } from '../utils/taskTitle';
import { WHATSAPP_PLACEHOLDER_NAME, firstNameForMatching } from '../utils/placeholderName';
import { campaignForAccount, campaignProperties, onboardingAttribution, signupAttributionJson } from '../services/onboardingAttribution';
import { identifyServer, captureServer } from '../services/posthogService';
import { allowsAdConversionEvents, clientPlatformProperties } from '../utils/clientPlatform';
import { getClientIp } from '../services/metaCapiService';
import {
  persistOpenAiClickIds,
  readOpenAiClickIdsFromBody,
  sendOpenAiRegistrationCompleted,
} from '../services/openaiCapiService';
import { getUserTimezone } from '../services/reminderService';
import { recordTaskCreated } from '../services/taskTelemetry';
import { normalizeTaskDueDate } from '../services/agent/core/tasks';
import {
  markOnboardingJourneyComplete,
  readOnboardingTasks,
  onboardingClosingText,
} from '../services/agent/core/onboardingJourney';
import { allowLocalOtpBypass } from '../config/environment';
import { sendError } from '../i18n/http';

const parseDbBoolean = (value: unknown): boolean =>
  value === true || value === 1 || value === '1';

const sanitizeString = (value: unknown, maxLength: number): string => {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
};

const parseStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 16)
    )
  );
};

interface OnboardingUserRow {
  id: string;
  email: string;
  name: string;
  whatsapp_phone?: string | null;
  whatsapp_verified?: boolean | number | null;
  onboarding_completed_at?: string | Date | null;
  signup_attribution_json?: string | null;
  onboarding_task_ids_json?: string | null;
  timezone?: string | null;
}

const getUserForOnboarding = async (userId: string): Promise<OnboardingUserRow | null> => {
  if (isPostgreSQL()) {
    const result = await getPool().query(
      `SELECT id, email, name, whatsapp_phone, whatsapp_verified, onboarding_completed_at, onboarding_task_ids_json, signup_attribution_json, timezone
       FROM users WHERE id = $1`,
      [userId]
    );
    return (result.rows[0] as OnboardingUserRow | undefined) ?? null;
  }

  const row = await getDatabase().get(
    `SELECT id, email, name, whatsapp_phone, whatsapp_verified, onboarding_completed_at, onboarding_task_ids_json, signup_attribution_json, timezone
     FROM users WHERE id = ?`,
    [userId]
  );
  return (row as OnboardingUserRow | undefined) ?? null;
};

/**
 * Wizard steps in flow order. `whatsapp` is skipped for email/Google accounts,
 * which already arrive authenticated.
 */
const ONBOARDING_STEPS = ['whatsapp', 'name', 'tracking', 'pain', 'open', 'first_tasks'] as const;

type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
const stepEvents = {
  started: 'onboarding_started',
  completed: 'onboarding_step_completed',
  skipped: 'onboarding_step_skipped',
} as const;

const parseOnboardingStep = (value: unknown): OnboardingStep | null => {
  const step = sanitizeString(value, 40).toLowerCase();
  return (ONBOARDING_STEPS as readonly string[]).includes(step)
    ? (step as OnboardingStep)
    : null;
};

/**
 * Server-side trail of the authenticated wizard. The browser
 * event almost never arrives — posthog-js is dropped by the in-app WhatsApp and
 * ChatGPT webviews most signups come from — so PostHog had no step trail
 * between `user_registered` and `onboarding_completed`, making every abandoned
 * onboarding look identical.
 */
const recordOnboardingStep = (
  user: Pick<OnboardingUserRow, 'id' | 'email'>,
  step: OnboardingStep,
  action: keyof typeof stepEvents,
  extra: Record<string, unknown> = {},
): void => {
  captureServer(user.id, stepEvents[action], {
    step,
    step_index: ONBOARDING_STEPS.indexOf(step),
    step_count: ONBOARDING_STEPS.length,
    source: 'backend',
    ...extra,
  }, user.email);
};

// An id belongs to one gesture, including any retries of its request.
// A new click (e.g. after going back) gets its own id, even on the same step.
async function claimStepAction(userId: string, actionId: string): Promise<boolean> {
  const sql = `INSERT INTO onboarding_step_actions (user_id, action_id)
    VALUES ($1, $2) ON CONFLICT (user_id, action_id) DO NOTHING RETURNING action_id`;
  const params = [userId, actionId];
  if (isPostgreSQL()) return (await getPool().query(sql, params)).rows.length > 0;
  return Boolean(await getDatabase().get(sql, params));
}

export const trackOnboardingStep = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const step = parseOnboardingStep(req.body?.step);
    const actionId: unknown = req.body?.actionId;
    // Legacy clients send only { step }. Only the committed /complete request
    // can report the last step, even when the client retries.
    const action: unknown = req.body?.action === undefined ? 'completed' : req.body.action;
    if (
      !step || step === 'first_tasks' ||
      (actionId !== undefined && (typeof actionId !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(actionId))) ||
      (action !== 'started' && action !== 'completed' && action !== 'skipped') ||
      (action === 'started' && step !== 'name') ||
      (action === 'skipped' && step === 'whatsapp')
    ) {
      sendError(res, req, 400, 'INVALID_STEP', 'errors.onboarding.invalidStep');
      return;
    }

    const user = await getUserForOnboarding(userId);
    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    if (actionId !== undefined && !(await claimStepAction(userId, actionId))) {
      res.json({ success: true });
      return;
    }

    recordOnboardingStep(user, step, action, {
      ...clientPlatformProperties(req.headers['user-agent']),
      ...campaignProperties(campaignForAccount(user.signup_attribution_json, req.body)),
    });
    res.json({ success: true });
  } catch (error) {
    console.error('trackOnboardingStep error:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.onboarding.stepFailed');
  }
};

const ONBOARDING_TASK_CAP = 16;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

type OnboardingDraftTask = {
  title: string;
  dueDate: string | null;
  time: string | null;
};

type CreatedOnboardingTask = OnboardingDraftTask & { id: string };

const parseOnboardingDraftTasks = (value: unknown): OnboardingDraftTask[] => {
  if (!Array.isArray(value)) return [];
  const tasks: OnboardingDraftTask[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const title = capitalizeTaskTitle(sanitizeString(row.title, 200));
    if (!title) continue;
    const dueRaw = typeof row.dueDate === 'string' ? row.dueDate.trim() : '';
    const timeRaw = typeof row.time === 'string' ? row.time.trim().slice(0, 5) : '';
    tasks.push({
      title,
      dueDate: DATE_KEY_RE.test(dueRaw) ? dueRaw : null,
      time: TIME_RE.test(timeRaw) ? timeRaw : null,
    });
    if (tasks.length >= ONBOARDING_TASK_CAP) break;
  }
  return tasks;
};

const normalizeTaskTitleKey = (title: string): string => title.trim().toLocaleLowerCase('pt-BR');

const mapOnboardingTaskRow = (row: {
  id: string;
  title: string;
  due_date?: string | Date | null;
  time?: string | Date | null;
}): CreatedOnboardingTask => ({
  id: row.id,
  title: row.title,
  dueDate: normalizeTaskDueDate(row.due_date),
  time: typeof row.time === 'string' && TIME_RE.test(row.time.slice(0, 5)) ? row.time.slice(0, 5) : null,
});

const buildOnboardingCompletePayload = async (params: {
  user: OnboardingUserRow;
  createdTasks: CreatedOnboardingTask[];
  firstTasksText: string;
  completedAt: string | Date;
  alreadyCompleted: boolean;
  hasCreatedTasks?: boolean;
  /** The app shows no interview: no first message about the tasks either. */
  interviewHidden?: boolean;
  aiTelemetry: { email: string; userId: string; traceId: string; locale?: Locale };
}) => {
  const rawFirstName = params.user.name.trim().split(/\s+/)[0] || params.user.name;
  const preferredName = rawFirstName === WHATSAPP_PLACEHOLDER_NAME ? '' : rawFirstName;
  const whatsappVerified = parseDbBoolean(params.user.whatsapp_verified);
  const result = {
    success: true,
    alreadyCompleted: params.alreadyCompleted,
    onboardingCompletedAt: onboardingCompletedAtIso(params.completedAt),
    taskCount: params.createdTasks.length,
    hasCreatedTasks: params.hasCreatedTasks ?? false,
    taskTitles: params.createdTasks.map((task) => task.title),
    createdTasks: params.createdTasks,
    firstName: preferredName || undefined,
    d1ReminderScheduled: false,
  };
  // An empty interview has no task journey, including when replayed on reload.
  if (!params.createdTasks.length || params.interviewHidden) {
    await markOnboardingJourneyComplete(params.user.id, result.onboardingCompletedAt);
    return result;
  }

  const followUp = await composeOnboardingFollowUp(
    params.createdTasks,
    params.firstTasksText,
    params.aiTelemetry,
    { canRemind: whatsappVerified },
  );
  if (followUp.settled) {
    // Every first task already has what the tríade asks for: there is no
    // journey to run, so the backend closes it now and the first message is
    // the closing text (same copy the chat uses).
    await markOnboardingJourneyComplete(params.user.id, new Date().toISOString());
    followUp.question = onboardingClosingText({
      preferredName,
      whatsappVerified,
      locale: params.aiTelemetry.locale,
    });
  }
  return { ...result, followUp, followUpMessage: followUp.question };
};

type FinalizeOnboardingResult = {
  claimed: boolean;
  completedAt: string;
  tasks: CreatedOnboardingTask[];
  insertedTasks: CreatedOnboardingTask[];
};

const insertTaskValues = (
  taskId: string,
  userId: string,
  task: OnboardingDraftTask,
  now: string,
  booleanFalse: boolean | number,
) => [
  taskId,
  userId,
  task.title,
  null,
  null,
  null,
  booleanFalse,
  task.time,
  task.dueDate,
  'none',
  now,
  now,
];

const reuseOrPlanInserts = (
  plannedTasks: OnboardingDraftTask[],
  existingTasks: CreatedOnboardingTask[],
): { tasks: CreatedOnboardingTask[]; toInsert: CreatedOnboardingTask[] } => {
  const existingByTitle = new Map(
    existingTasks.map((task) => [normalizeTaskTitleKey(task.title), task]),
  );
  const tasks: CreatedOnboardingTask[] = [];
  const toInsert: CreatedOnboardingTask[] = [];

  const seen = new Set<string>();
  for (const task of plannedTasks) {
    const key = normalizeTaskTitleKey(task.title);
    if (seen.has(key)) continue;
    seen.add(key);
    const reused = existingByTitle.get(key);
    if (reused) {
      tasks.push(reused);
      continue;
    }
    const created = {
      id: uuidv4(),
      title: task.title,
      dueDate: task.dueDate,
      time: task.time,
    };
    tasks.push(created);
    toInsert.push(created);
  }

  return { tasks, toInsert };
};

/**
 * Locks the user row, inserts missing first tasks, and stamps
 * onboarding_completed_at in the same transaction so concurrent completes
 * cannot duplicate work.
 */
const finalizeOnboardingTasks = async (params: {
  userId: string;
  plannedTasks: OnboardingDraftTask[];
  now: string;
}): Promise<FinalizeOnboardingResult> => {
  const taskInsertSql = `INSERT INTO tasks (id, user_id, title, description, priority, category, important, time, due_date, recurrence_type, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;

  if (isPostgreSQL()) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        `SELECT onboarding_completed_at, onboarding_task_ids_json FROM users WHERE id = $1 FOR UPDATE`,
        [params.userId],
      );
      const lockedUser = locked.rows[0] as Pick<OnboardingUserRow, 'onboarding_completed_at' | 'onboarding_task_ids_json'> | undefined;
      if (!lockedUser) {
        await client.query('ROLLBACK');
        throw new Error('User not found');
      }

      if (lockedUser.onboarding_completed_at) {
        const completedAt = onboardingCompletedAtIso(lockedUser.onboarding_completed_at);
        const existing = await readOnboardingTasks(params.userId, lockedUser, ONBOARDING_TASK_CAP, client);
        await client.query('COMMIT');
        return {
          claimed: false,
          completedAt,
          tasks: existing.map(mapOnboardingTaskRow),
          insertedTasks: [],
        };
      }

      const existing = await client.query(
        `SELECT id, title, due_date, time
         FROM tasks
         WHERE user_id = $1 AND (completed = FALSE OR completed IS NULL)
         ORDER BY created_at ASC`,
        [params.userId],
      );
      const { tasks, toInsert } = reuseOrPlanInserts(
        params.plannedTasks,
        (existing.rows as Array<{
          id: string;
          title: string;
          due_date?: string | Date | null;
          time?: string | null;
        }>).map(mapOnboardingTaskRow),
      );

      for (const task of toInsert) {
        await client.query(
          taskInsertSql,
          insertTaskValues(task.id, params.userId, task, params.now, false),
        );
      }

      await client.query(
        `UPDATE users SET onboarding_completed_at = $1, updated_at = $1, onboarding_task_ids_json = $2 WHERE id = $3`,
        [params.now, JSON.stringify(tasks.map((task) => task.id)), params.userId],
      );
      await client.query('COMMIT');
      return { claimed: true, completedAt: params.now, tasks, insertedTasks: toInsert };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw error;
    } finally {
      client.release();
    }
  }

  const db = getDatabase();
  await db.exec('PRAGMA busy_timeout = 5000');
  await db.exec('BEGIN IMMEDIATE');
  try {
    const lockedUser = (await db.get(
      `SELECT onboarding_completed_at, onboarding_task_ids_json FROM users WHERE id = ?`,
      [params.userId],
    )) as Pick<OnboardingUserRow, 'onboarding_completed_at' | 'onboarding_task_ids_json'> | undefined;
    if (!lockedUser) {
      await db.exec('ROLLBACK');
      throw new Error('User not found');
    }

    if (lockedUser.onboarding_completed_at) {
      const completedAt = onboardingCompletedAtIso(lockedUser.onboarding_completed_at);
      const existing = await readOnboardingTasks(params.userId, lockedUser, ONBOARDING_TASK_CAP);
      await db.exec('COMMIT');
      return {
        claimed: false,
        completedAt,
        tasks: existing.map(mapOnboardingTaskRow),
        insertedTasks: [],
      };
    }

    const existing = ((await db.all(
      `SELECT id, title, due_date, time
       FROM tasks
       WHERE user_id = ? AND (completed = 0 OR completed IS NULL)
       ORDER BY created_at ASC`,
      [params.userId],
    )) || []) as Array<{
      id: string;
      title: string;
      due_date?: string | Date | null;
      time?: string | null;
    }>;
    const { tasks, toInsert } = reuseOrPlanInserts(
      params.plannedTasks,
      existing.map(mapOnboardingTaskRow),
    );

    for (const task of toInsert) {
      await db.run(
        `INSERT INTO tasks (id, user_id, title, description, priority, category, important, time, due_date, recurrence_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        insertTaskValues(task.id, params.userId, task, params.now, 0),
      );
    }

    await db.run(
      `UPDATE users SET onboarding_completed_at = ?, updated_at = ?, onboarding_task_ids_json = ? WHERE id = ?`,
      [params.now, params.now, JSON.stringify(tasks.map((task) => task.id)), params.userId],
    );
    await db.exec('COMMIT');
    return { claimed: true, completedAt: params.now, tasks, insertedTasks: toInsert };
  } catch (error) {
    try {
      await db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw error;
  }
};

const updateUserName = async (userId: string, name: string): Promise<void> => {
  const now = new Date().toISOString();
  if (isPostgreSQL()) {
    await getPool().query(
      `UPDATE users SET name = $1, preferred_name = $2, updated_at = $3 WHERE id = $4`,
      [name, name, now, userId],
    );
    return;
  }

  await getDatabase().run(
    `UPDATE users SET name = ?, preferred_name = ?, updated_at = ? WHERE id = ?`,
    [name, name, now, userId],
  );
};

export const completeOnboarding = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const user = await getUserForOnboarding(userId);
    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    // The web app goes straight in after the checkout, for now: nothing was asked,
    // and the only tasks are the ones written on the site before signing up.
    const interviewHidden = req.body?.interviewHidden === true;

    // `locale` makes the AI extraction and follow-up answer in the request language.
    const aiTelemetry = { email: user.email, userId, traceId: uuidv4(), locale: req.locale };

    if (user.onboarding_completed_at) {
      const existingTasks = (await readOnboardingTasks(userId, user, ONBOARDING_TASK_CAP)).map(mapOnboardingTaskRow);
      const firstTasksText = sanitizeString(req.body?.firstTasksText, 2000)
        || existingTasks.map((task) => task.title).join('\n');
      res.json(
        await buildOnboardingCompletePayload({
          user,
          createdTasks: existingTasks,
          firstTasksText,
          completedAt: user.onboarding_completed_at,
          alreadyCompleted: true,
          interviewHidden,
          aiTelemetry,
        }),
      );
      return;
    }

    // Only an explicit skip makes a required answer optional. Older clients
    // still get the same validation errors for an incomplete request.
    const requestedSkips = interviewHidden
      ? ['name', 'tracking', 'pain', 'open', ...(parseOnboardingDraftTasks(req.body?.firstTasks).length ? [] : ['first_tasks'])]
      : parseStringArray(req.body?.skippedSteps);
    const skipped = new Set<string>(ONBOARDING_STEPS.filter(
      (step) => step !== 'whatsapp' && requestedSkips.includes(step),
    ));
    const displayName = skipped.has('name') ? '' : sanitizeString(req.body?.name, 80);
    const trackingMethods = skipped.has('tracking') ? [] : parseStringArray(req.body?.trackingMethods);
    const painPoints = skipped.has('pain') ? [] : parseStringArray(req.body?.painPoints);
    const trackingMethodsOther = skipped.has('tracking') ? '' : sanitizeString(req.body?.trackingMethodsOther, 500);
    const painPointsOther = skipped.has('pain') ? '' : sanitizeString(req.body?.painPointsOther, 500);
    const idealOutcomeText = skipped.has('open') ? '' : sanitizeString(req.body?.idealOutcomeText, 2000);
    const firstTasksText = skipped.has('first_tasks') ? '' : sanitizeString(req.body?.firstTasksText, 2000);
    const memorySeedText = sanitizeString(req.body?.memorySeedText, 4000);
    let plannedTasks = skipped.has('first_tasks') ? [] : parseOnboardingDraftTasks(req.body?.firstTasks);

    if (!skipped.has('name') && (!displayName || displayName === WHATSAPP_PLACEHOLDER_NAME)) {
      sendError(res, req, 400, 'NAME_REQUIRED', 'errors.onboarding.nameRequired');
      return;
    }
    if (!skipped.has('tracking') && !trackingMethods.length) {
      sendError(res, req, 400, 'TRACKING_METHOD_REQUIRED', 'errors.onboarding.trackingMethodRequired');
      return;
    }
    if (!skipped.has('pain') && !painPoints.length) {
      sendError(res, req, 400, 'PAIN_POINT_REQUIRED', 'errors.onboarding.painPointRequired');
      return;
    }
    if (!skipped.has('first_tasks') && !firstTasksText && !interviewHidden) {
      sendError(res, req, 400, 'FIRST_TASKS_REQUIRED', 'errors.onboarding.firstTasksRequired');
      return;
    }

    if (!plannedTasks.length && firstTasksText) {
      const extracted = await extractOnboardingTasks(firstTasksText, {
        timezone: user.timezone || (await getUserTimezone(userId)),
        ...aiTelemetry,
      });
      plannedTasks = extracted.map((task) => ({
        title: task.title,
        dueDate: task.due_date,
        time: task.time,
      }));
      if (!plannedTasks.length) {
        sendError(res, req, 400, 'NO_TASKS_FOUND', 'errors.onboarding.noTasksFound');
        return;
      }
    }

    const hasProfile = Boolean(displayName || trackingMethods.length || painPoints.length || idealOutcomeText);
    const attribution = await onboardingAttribution(user, req.body, hasProfile);
    if (hasProfile) {
      const leadPayload: Record<string, unknown> = {
        flowVersion: 'web-onboarding-v3',
        source: 'web-onboarding',
        name: displayName || user.name,
        email: user.email,
        trackingMethods,
        painPoints,
        desiredCapabilities: [],
        otherDetails: {
          trackingMethods: trackingMethodsOther || undefined,
          painPoints: painPointsOther || undefined,
        },
        idealOutcomeText,
        interviewAvailability: 'no',
        contactValue: '',
        contactType: null,
        wantsBroadcastUpdates: false,
        memorySeedText:
          memorySeedText ||
          t(req.locale, 'common.onboarding.memorySeed', {
            name: displayName,
            idealOutcome: idealOutcomeText,
          }).trim(),
        ...attribution,
      };

      const preserveAnswers = new Set(skipped);
      // Continuing past an empty optional answer retains existing information
      // without generating an analytics skip.
      if (!idealOutcomeText) preserveAnswers.add('open');
      const leadResult = await persistOnboardingLead(leadPayload, {
        emailOverride: user.email,
        preserveAnswers,
      });
      if (!leadResult.ok) {
        sendError(
          res,
          req,
          400,
          leadResult.errorCode ?? 'ONBOARDING_SAVE_FAILED',
          leadResult.errorKey ?? 'errors.onboarding.saveFailed',
        );
        return;
      }

      try {
        await syncOnboardingLeadWithUser(user.email, userId, { replaceMemory: !preserveAnswers.size });
      } catch (syncError) {
        console.error('Failed to sync onboarding memory:', syncError);
      }
    }

    if (displayName) {
      await updateUserName(userId, displayName);
      user.name = displayName;
    }

    const now = new Date().toISOString();
    const finalized = await finalizeOnboardingTasks({
      userId,
      plannedTasks,
      now,
    });

    if (finalized.claimed) {
      for (const task of finalized.insertedTasks) {
        recordTaskCreated({
          userId,
          email: user.email,
          source: 'web',
          taskId: task.id,
          hasDueDate: Boolean(task.dueDate),
          hasCategory: false,
          hasRecurrence: false,
        });
      }

      const context = {
        ...clientPlatformProperties(req.headers['user-agent']),
        ...campaignProperties(attribution),
      };
      if (!interviewHidden) recordOnboardingStep(user, 'first_tasks', skipped.has('first_tasks') ? 'skipped' : 'completed', context);
      captureServer(user.id, 'onboarding_completed', {
        task_count: finalized.tasks.length,
        has_created_tasks: finalized.insertedTasks.length > 0,
        // Nobody skipped a question that was never shown.
        skipped_steps: interviewHidden ? [] : [...skipped],
        ...(interviewHidden && { interview_hidden: true }),
        d1_reminder_scheduled: false,
        source: 'backend',
        ...context,
      }, user.email);

      const rawFirstName = user.name.trim().split(/\s+/)[0] || user.name;
      // 'Você' is the stored no-name sentinel. Let the template use its own greeting.
      const firstName = rawFirstName === DEFAULT_WHATSAPP_NAME ? '' : rawFirstName;
      if (parseDbBoolean(user.whatsapp_verified) && user.whatsapp_phone) {
        try {
          await sendOnboardingWelcomeTemplate(user.whatsapp_phone, firstName, req.locale);
        } catch (welcomeError) {
          console.error('Failed to send onboarding welcome WhatsApp:', welcomeError);
        }
      }
    }

    res.json(
      await buildOnboardingCompletePayload({
        user,
        createdTasks: finalized.tasks,
        firstTasksText,
        completedAt: finalized.completedAt,
        alreadyCompleted: !finalized.claimed,
        hasCreatedTasks: finalized.insertedTasks.length > 0,
        interviewHidden,
        aiTelemetry,
      }),
    );
  } catch (error) {
    console.error('completeOnboarding error:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.onboarding.completeFailed');
  }
};

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const WHATSAPP_PLACEHOLDER_EMAIL_SUFFIX = '@users.jarvi.internal';
const WHATSAPP_AUTH_PASSWORD = 'whatsapp-auth';
const DEFAULT_WHATSAPP_NAME = WHATSAPP_PLACEHOLDER_NAME;

const generateWhatsappLinkCode = (): string =>
  Math.floor(100000 + Math.random() * 900000).toString();

const normalizeWhatsappPhone = (input: string): string => {
  const digits = input.replace(/\D/g, '');
  return digits ? `+${digits}` : '';
};

const placeholderEmailForPhone = (phone: string): string =>
  `wa.${phone.replace(/\D/g, '')}${WHATSAPP_PLACEHOLDER_EMAIL_SUFFIX}`;

const readOptionalUserId = (req: Request): string | null => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token || !process.env.JWT_SECRET) return null;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET) as { id?: string };
    return decoded.id || null;
  } catch {
    return null;
  }
};

const upsertOnboardingOtp = async (phone: string, code: string, expiresAt: string): Promise<void> => {
  const now = new Date().toISOString();
  if (isPostgreSQL()) {
    await getPool().query(
      `INSERT INTO onboarding_whatsapp_otps (phone, code, expires_at, attempt_count, created_at, updated_at)
       VALUES ($1, $2, $3, 0, $4, $5)
       ON CONFLICT (phone) DO UPDATE SET
         code = EXCLUDED.code,
         expires_at = EXCLUDED.expires_at,
         attempt_count = 0,
         updated_at = EXCLUDED.updated_at`,
      [phone, code, expiresAt, now, now]
    );
    return;
  }

  const db = getDatabase();
  const existing = await db.get('SELECT phone FROM onboarding_whatsapp_otps WHERE phone = ?', [phone]);
  if (existing) {
    await db.run(
      `UPDATE onboarding_whatsapp_otps
       SET code = ?, expires_at = ?, attempt_count = 0, updated_at = ?
       WHERE phone = ?`,
      [code, expiresAt, now, phone]
    );
    return;
  }
  await db.run(
    `INSERT INTO onboarding_whatsapp_otps (phone, code, expires_at, attempt_count, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)`,
    [phone, code, expiresAt, now, now]
  );
};

const getOnboardingOtp = async (phone: string) => {
  if (isPostgreSQL()) {
    const result = await getPool().query(
      `SELECT phone, code, expires_at, attempt_count FROM onboarding_whatsapp_otps WHERE phone = $1`,
      [phone]
    );
    return result.rows[0] as
      | { phone: string; code: string; expires_at: string | Date; attempt_count: number }
      | undefined;
  }
  return getDatabase().get(
    `SELECT phone, code, expires_at, attempt_count FROM onboarding_whatsapp_otps WHERE phone = ?`,
    [phone]
  ) as Promise<
    { phone: string; code: string; expires_at: string | Date; attempt_count: number } | undefined
  >;
};

const bumpOtpAttempts = async (phone: string, nextCount: number): Promise<void> => {
  const now = new Date().toISOString();
  if (isPostgreSQL()) {
    await getPool().query(
      `UPDATE onboarding_whatsapp_otps SET attempt_count = $1, updated_at = $2 WHERE phone = $3`,
      [nextCount, now, phone]
    );
    return;
  }
  await getDatabase().run(
    `UPDATE onboarding_whatsapp_otps SET attempt_count = ?, updated_at = ? WHERE phone = ?`,
    [nextCount, now, phone]
  );
};

const deleteOnboardingOtp = async (phone: string): Promise<void> => {
  if (isPostgreSQL()) {
    await getPool().query('DELETE FROM onboarding_whatsapp_otps WHERE phone = $1', [phone]);
    return;
  }
  await getDatabase().run('DELETE FROM onboarding_whatsapp_otps WHERE phone = ?', [phone]);
};

const getUserById = async (userId: string) => {
  if (isPostgreSQL()) {
    const result = await getPool().query('SELECT * FROM users WHERE id = $1', [userId]);
    return result.rows[0];
  }
  return getDatabase().get('SELECT * FROM users WHERE id = ?', [userId]);
};

const getUserByPhone = async (phone: string) => {
  if (isPostgreSQL()) {
    const result = await getPool().query(
      'SELECT * FROM users WHERE whatsapp_phone = $1 AND whatsapp_verified = TRUE',
      [phone]
    );
    return result.rows[0];
  }
  return getDatabase().get(
    'SELECT * FROM users WHERE whatsapp_phone = ? AND whatsapp_verified = 1',
    [phone]
  );
};

/**
 * The caller has just proven they own `phone` via OTP. Any account that saved
 * this number without verifying it (settings stores it before the link code is
 * confirmed) was squatting on it, and logging the owner into that account
 * would hand their data to the squatter. Detach the number from it instead.
 */
const releaseUnverifiedPhoneClaim = async (phone: string): Promise<void> => {
  const now = new Date().toISOString();
  if (isPostgreSQL()) {
    await getPool().query(
      `UPDATE users
       SET whatsapp_phone = NULL, whatsapp_link_code = NULL,
           whatsapp_link_code_expires_at = NULL, updated_at = $1
       WHERE whatsapp_phone = $2 AND (whatsapp_verified IS NULL OR whatsapp_verified = FALSE)`,
      [now, phone]
    );
    return;
  }
  await getDatabase().run(
    `UPDATE users
     SET whatsapp_phone = NULL, whatsapp_link_code = NULL,
         whatsapp_link_code_expires_at = NULL, updated_at = ?
     WHERE whatsapp_phone = ? AND (whatsapp_verified IS NULL OR whatsapp_verified = 0)`,
    [now, phone]
  );
};

const markUserWhatsappVerified = async (userId: string, phone: string): Promise<void> => {
  const now = new Date().toISOString();
  if (isPostgreSQL()) {
    await getPool().query(
      `UPDATE users
       SET whatsapp_phone = $1, whatsapp_verified = TRUE, pending_whatsapp_phone = NULL, whatsapp_link_code = NULL,
           whatsapp_link_code_expires_at = NULL, updated_at = $2
       WHERE id = $3`,
      [phone, now, userId]
    );
    return;
  }
  await getDatabase().run(
    `UPDATE users
     SET whatsapp_phone = ?, whatsapp_verified = 1, pending_whatsapp_phone = NULL, whatsapp_link_code = NULL,
         whatsapp_link_code_expires_at = NULL, updated_at = ?
     WHERE id = ?`,
    [phone, now, userId]
  );
};

const createWhatsappUser = async (phone: string, locale: Locale, campaign: string | null, req: Request) => {
  const now = new Date().toISOString();
  const userId = uuidv4();
  const offer = await signupOffer(req.body?.offerVisit, getInternalTrialEndsAtIso(), req.body, req.headers['user-agent']);
  const email = placeholderEmailForPhone(phone);
  const fbc = sanitizeString(req.body?.fbc, 500) || null;
  const fbp = sanitizeString(req.body?.fbp, 500) || null;

  if (isPostgreSQL()) {
    await getPool().query(
      `INSERT INTO users (
         id, email, name, password, auth_provider, has_password, email_verified,
         subscription_status, trial_ends_at, whatsapp_phone, whatsapp_verified, created_at, updated_at, overdue_recap_enabled, locale, signup_attribution_json, offer_v2_visit_id, meta_fbc, meta_fbp
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, FALSE, $14, $15, $16, $17, $18)`,
      [
        userId,
        email,
        DEFAULT_WHATSAPP_NAME,
        WHATSAPP_AUTH_PASSWORD,
        'whatsapp',
        false,
        true,
        offer.status,
        offer.trialEndsAt,
        phone,
        true,
        now,
        now,
        locale,
        campaign,
        offer.id,
        fbc,
        fbp,
      ]
    );
  } else {
    await getDatabase().run(
      `INSERT INTO users (
         id, email, name, password, auth_provider, has_password, email_verified,
         subscription_status, trial_ends_at, whatsapp_phone, whatsapp_verified, created_at, updated_at, overdue_recap_enabled, locale, signup_attribution_json, offer_v2_visit_id, meta_fbc, meta_fbp
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?, ?, ?, ?, ?)`,
      [
        userId,
        email,
        DEFAULT_WHATSAPP_NAME,
        WHATSAPP_AUTH_PASSWORD,
        'whatsapp',
        0,
        1,
        offer.status,
        offer.trialEndsAt,
        phone,
        1,
        now,
        now,
        locale,
        campaign,
        offer.id,
        fbc,
        fbp,
      ]
    );
  }

  await recordSignup(offer, now);
  return getUserById(userId);
};

export const requestOnboardingWhatsapp = async (req: Request, res: Response): Promise<void> => {
  try {
    const phone = normalizeWhatsappPhone(typeof req.body?.phone === 'string' ? req.body.phone : '');
    if (!phone || phone.length < 12) {
      sendError(res, req, 400, 'INVALID_PHONE', 'errors.onboarding.invalidWhatsappNumber');
      return;
    }

    const code = generateWhatsappLinkCode();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();
    await upsertOnboardingOtp(phone, code, expiresAt);

    const localOtpBypass = allowLocalOtpBypass();
    let deliveredViaWhatsapp = false;

    if (localOtpBypass) {
      console.warn(`[onboarding] Local OTP for ${phone}: ${code}`);
    } else {
      await sendVerificationCode(phone, code, req.locale);
      deliveredViaWhatsapp = true;
    }

    res.json({
      success: true,
      message: deliveredViaWhatsapp
        ? t(req.locale, 'common.messages.account.whatsappCodeSent')
        : t(req.locale, 'common.messages.account.whatsappLocalCode'),
      expiresAt,
      phone,
      ...(!deliveredViaWhatsapp ? { delivery: 'local', devCode: code } : {}),
    });
  } catch (error) {
    console.error('requestOnboardingWhatsapp error:', error);
    sendError(res, req, 500, 'SEND_CODE_FAILED', 'errors.onboarding.sendCodeFailed');
  }
};

export const verifyOnboardingWhatsapp = async (req: Request, res: Response): Promise<void> => {
  try {
    const phone = normalizeWhatsappPhone(typeof req.body?.phone === 'string' ? req.body.phone : '');
    const providedCode = String(req.body?.code || '').replace(/\D/g, '').slice(0, 6);
    if (!phone || phone.length < 12) {
      sendError(res, req, 400, 'INVALID_PHONE', 'errors.onboarding.invalidWhatsappNumberShort');
      return;
    }
    if (providedCode.length !== 6) {
      sendError(res, req, 400, 'INVALID_CODE', 'errors.onboarding.invalidCode');
      return;
    }

    const otp = await getOnboardingOtp(phone);
    if (!otp) {
      sendError(res, req, 400, 'CODE_NOT_FOUND', 'errors.onboarding.requestNewCode');
      return;
    }

    const expiresAt = new Date(otp.expires_at).getTime();
    if (Number.isNaN(expiresAt) || expiresAt <= Date.now()) {
      await deleteOnboardingOtp(phone);
      sendError(res, req, 400, 'CODE_EXPIRED', 'errors.onboarding.codeExpired');
      return;
    }

    const attempts = Number(otp.attempt_count || 0);
    if (attempts >= OTP_MAX_ATTEMPTS) {
      await deleteOnboardingOtp(phone);
      sendError(res, req, 429, 'TOO_MANY_ATTEMPTS', 'errors.onboarding.tooManyAttempts');
      return;
    }

    if (String(otp.code) !== providedCode) {
      await bumpOtpAttempts(phone, attempts + 1);
      sendError(res, req, 400, 'INVALID_CODE', 'errors.onboarding.invalidCode');
      return;
    }

    const optionalUserId = readOptionalUserId(req);
    await releaseUnverifiedPhoneClaim(phone);
    const existingByPhone = await getUserByPhone(phone);
    // A new account can still be refused below, when the offer changed while the
    // form was open. Its code is used up only once the account exists, so the
    // person confirms the new terms and sends the same code again.
    if (optionalUserId || existingByPhone) await deleteOnboardingOtp(phone);
    let user = existingByPhone;
    let isNewUser = false;

    if (optionalUserId) {
      if (existingByPhone && existingByPhone.id !== optionalUserId) {
        sendError(res, req, 409, 'PHONE_TAKEN', 'errors.onboarding.whatsappNumberTaken');
        return;
      }
      await markUserWhatsappVerified(optionalUserId, phone);
      user = await getUserById(optionalUserId);
    } else if (existingByPhone) {
      await markUserWhatsappVerified(existingByPhone.id, phone);
      user = await getUserById(existingByPhone.id);
    } else {
      user = await createWhatsappUser(phone, signupLocale(req), signupAttributionJson(req.body), req);
      await deleteOnboardingOtp(phone);
      isNewUser = true;
    }

    if (!user) {
      sendError(res, req, 500, 'INTERNAL', 'errors.onboarding.sessionFailed');
      return;
    }

    if (isNewUser) {
      identifyServer(user.id, {
        email: user.email,
        user_id: user.id,
        auth_provider: 'whatsapp',
        whatsapp_phone: phone,
        subscription_status: user.subscription_status,
      });
      captureServer(user.id, 'user_registered', {
        ...await registrationOffer(user),
        method: 'whatsapp',
        source: 'backend',
        ...campaignProperties(req.body),
        ...clientPlatformProperties(req.headers['user-agent']),
      }, user.email);

      const clickIds = readOpenAiClickIdsFromBody(req.body);
      try {
        await persistOpenAiClickIds(user.id, clickIds);
      } catch (clickIdError) {
        console.error('Failed to persist OpenAI click ids during WhatsApp signup:', clickIdError);
      }
      fireMetaCompleteRegistration(req, user);
      if (allowsAdConversionEvents(req.headers['user-agent'])) {
        void sendOpenAiRegistrationCompleted({
          eventId: `cr_${user.id}`,
          sourceUrl: clickIds.sourceUrl,
          oppref: clickIds.oppref,
          user: {
            email: user.email,
            phone,
            externalId: user.id,
            firstName: firstNameForMatching(user.name),
            obref: clickIds.obref,
            ip: getClientIp(req.ip, req.headers['x-forwarded-for']),
            userAgent: req.headers['user-agent'] || undefined,
          },
        });
      }
      void notifyNewAccountCreated(user.email, user.id, {
        name: user.name,
        phone,
        source: 'whatsapp',
        flowVersion: 'whatsapp-otp',
        utmSource: sanitizeString(req.body?.utmSource, 200) || null,
        utmMedium: sanitizeString(req.body?.utmMedium, 200) || null,
        utmCampaign: sanitizeString(req.body?.utmCampaign, 200) || null,
        referringDomain: sanitizeString(req.body?.referringDomain, 200) || null,
        oppref: clickIds.oppref || null,
      });
    }

    // Only the wizard counts as a step; linking a number from settings or the
    // login screen hits the same endpoint.
    if (sanitizeString(req.body?.context, 40) === 'onboarding') {
      const campaign = campaignForAccount(user.signup_attribution_json, req.body);
      recordOnboardingStep(user, 'whatsapp', 'completed', campaignProperties(campaign));
    }

    const token = generateToken(user);

    res.json({
      success: true,
      token,
      user: await sessionUser(user),
      isNewUser,
      phone,
    });
  } catch (error: unknown) {
    if (offerChanged(error)) return sendError(res, req, 409, 'OFFER_CHANGED', 'errors.subscription.offerChanged');
    const errorMessage = String((error as { message?: string })?.message || '');
    const isUniqueViolation =
      (error as { code?: string })?.code === '23505' || errorMessage.includes('UNIQUE constraint failed');
    if (isUniqueViolation) {
      sendError(res, req, 409, 'PHONE_TAKEN', 'errors.onboarding.whatsappNumberTaken');
      return;
    }
    console.error('verifyOnboardingWhatsapp error:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.onboarding.verifyCodeFailed');
  }
};
