/**
 * Task reminder engine — JAR-14
 *
 * Persists reminders linked to tasks, computes trigger_at from the user's
 * timezone, and fires them on a node-cron schedule (no Redis dependency).
 */
import cron from 'node-cron';
import { v4 as uuidv4 } from 'uuid';
import type {
  CreateTaskReminderInput,
  RelativeReminderOffset,
  RelativeReminderOffsetUnit,
  ReminderChannel,
  ReminderStatus,
  TaskReminder,
  TaskReminderDraft,
  TaskReminderSchedule,
} from '../types/reminder';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { withSqliteTransaction } from '../database/sqliteWrites';
import { getDateTimeForTimezone } from './agent/core/time';
import { resolveReminderTemplateLocale, sendReminderTemplateMessage } from './whatsappService';
import { initiateReminderCall } from './voiceService';
import { sanitizeTimeString } from '../utils/taskTime';
import { isProUser } from './planService';
import { DEFAULT_LOCALE, getUserLocale, normalizeLocale, t, type Locale } from '../i18n';
import { formatClockString, formatDate, formatMonth } from '../i18n/format';

const FALLBACK_TIMEZONE = 'America/Sao_Paulo';
const VALID_CHANNELS: ReminderChannel[] = ['whatsapp', 'call'];
const ACTIVE_STATUSES: ReminderStatus[] = ['pending', 'scheduled'];

// ---------------------------------------------------------------------------
// Delivery guardrails
//
// Every WhatsApp message and voice call costs money, and Twilio bills a
// processing fee even for messages it rejects. The scheduler below runs every
// minute over the same due rows, so an undeliverable reminder must be pushed
// out of the due window on its first failure — otherwise it is retried ~1440
// times a day, billed each time, until someone notices.
// ---------------------------------------------------------------------------

/** Attempts allowed for a *transient* failure before the reminder is failed. */
const MAX_DELIVERY_ATTEMPTS = Number(process.env.REMINDER_MAX_DELIVERY_ATTEMPTS || 3);

/** Delay applied after attempt N (index N-1) before the row becomes due again. */
const RETRY_BACKOFF_MINUTES = [5, 15, 60];

/** Failures within the window that trip the breaker and halt all deliveries. */
const FAILURE_BREAKER_THRESHOLD = Number(process.env.REMINDER_FAILURE_BREAKER_THRESHOLD || 20);
const FAILURE_BREAKER_WINDOW_MS =
  Number(process.env.REMINDER_FAILURE_BREAKER_WINDOW_MINUTES || 10) * 60_000;

/** Hard ceiling on paid deliveries per UTC day, regardless of what is due. */
const MAX_DELIVERIES_PER_DAY = Number(process.env.REMINDER_MAX_DELIVERIES_PER_DAY || 200);

/**
 * How late a reminder may be delivered. Past this, the moment it was meant to
 * announce has gone by and sending it is worse than useless — the user pays for
 * a message or call about something already in the past. It also bounds the
 * damage of a row that becomes due retroactively (a restart, a clock jump, or a
 * reminder created for a time that has already passed).
 */
const MAX_DELIVERY_DELAY_MS =
  Number(process.env.REMINDER_MAX_DELIVERY_DELAY_MINUTES || 15) * 60_000;

/**
 * Twilio error codes that will never succeed on retry: bad template reference,
 * malformed template variables, unreachable/unsubscribed recipient, sender not
 * allowed. Retrying these only repeats the charge.
 */
const PERMANENT_PROVIDER_ERROR_CODES = new Set([
  21211, // invalid 'To' number
  21408, // permission to send to this region not enabled
  21606, // 'From' number not a valid sender
  21610, // recipient unsubscribed
  21612, // recipient not reachable on this channel
  21655, // ContentSid not found / not usable
  21656, // ContentVariables invalid for the template
  21659, // 'From' number not owned by the account
  63003, // channel could not find the 'To' address
  63007, // channel could not find the 'From' address
  63016, // freeform message outside the customer-service window
]);

type DeliveryOutcome = 'delivered' | 'skipped' | 'retrying' | 'failed' | 'blocked';

interface ProviderErrorShape {
  code?: unknown;
  status?: unknown;
  message?: unknown;
}

/**
 * Transient means "worth paying for another attempt": network blips, Twilio 5xx
 * and rate limiting. Everything else is treated as permanent so the default for
 * an unrecognized 4xx is to stop spending rather than to keep retrying.
 */
const isTransientProviderError = (error: unknown): boolean => {
  const { code, status } = (error ?? {}) as ProviderErrorShape;

  const numericCode = typeof code === 'number' ? code : Number(code);
  if (Number.isFinite(numericCode) && PERMANENT_PROVIDER_ERROR_CODES.has(numericCode)) {
    return false;
  }

  const numericStatus = typeof status === 'number' ? status : Number(status);
  if (Number.isFinite(numericStatus) && numericStatus >= 400 && numericStatus < 500) {
    return numericStatus === 429;
  }

  // No HTTP status at all (DNS failure, socket hang up, thrown TypeError) or a
  // 5xx: retry, but always bounded by MAX_DELIVERY_ATTEMPTS.
  return true;
};

const describeProviderError = (error: unknown): string => {
  const { code, status, message } = (error ?? {}) as ProviderErrorShape;
  const parts: string[] = [];
  if (code !== undefined && code !== null) parts.push(`code=${String(code)}`);
  if (status !== undefined && status !== null) parts.push(`status=${String(status)}`);
  parts.push(error instanceof Error ? error.message : String(message ?? error));
  return parts.join(' ').slice(0, 500);
};

// --- Circuit breaker -------------------------------------------------------

let recentFailureTimestamps: number[] = [];
let breakerTrippedAt: number | null = null;
let breakerTripReason: string | null = null;
let breakerLastLogAt = 0;
const BREAKER_LOG_INTERVAL_MS = 15 * 60_000;

/**
 * Stays tripped until the process restarts or `resetReminderDeliveryBreaker` is
 * called. This is deliberate: a silent auto-reset would let a systemic failure
 * resume burning credit on the next tick.
 */
const isBreakerTripped = (): boolean => breakerTrippedAt !== null;

const tripBreaker = (reason: string): void => {
  if (breakerTrippedAt !== null) return;
  breakerTrippedAt = Date.now();
  breakerTripReason = reason;
  breakerLastLogAt = Date.now();
  console.error(
    `[reminderService] CRITICAL: reminder delivery halted — ${reason}. ` +
      'No further reminders will be delivered until the service is restarted or the breaker is reset.',
  );
};

const registerDeliveryFailure = (): void => {
  const now = Date.now();
  recentFailureTimestamps = recentFailureTimestamps.filter(
    (ts) => now - ts < FAILURE_BREAKER_WINDOW_MS,
  );
  recentFailureTimestamps.push(now);

  if (recentFailureTimestamps.length >= FAILURE_BREAKER_THRESHOLD) {
    tripBreaker(
      `${recentFailureTimestamps.length} delivery failures in the last ` +
        `${Math.round(FAILURE_BREAKER_WINDOW_MS / 60_000)} minutes`,
    );
  }
};

/** Clears the breaker and the failure window. Intended for ops/tests. */
export function resetReminderDeliveryBreaker(): void {
  breakerTrippedAt = null;
  breakerTripReason = null;
  recentFailureTimestamps = [];
  breakerLastLogAt = 0;
}

export function getReminderDeliveryHealth(): {
  breakerTripped: boolean;
  trippedAt: string | null;
  reason: string | null;
  recentFailures: number;
  deliveriesToday: number;
  dailyLimit: number;
} {
  return {
    breakerTripped: isBreakerTripped(),
    trippedAt: breakerTrippedAt ? new Date(breakerTrippedAt).toISOString() : null,
    reason: breakerTripReason,
    recentFailures: recentFailureTimestamps.length,
    deliveriesToday: dailyDeliveryCount,
    dailyLimit: MAX_DELIVERIES_PER_DAY,
  };
}

// --- Daily spend ceiling ---------------------------------------------------

let dailyDeliveryDate = '';
let dailyDeliveryCount = 0;

/**
 * Counts every *attempted* delivery, not just the successful ones: a rejected
 * message is still billed, so the ceiling has to cover failures too.
 */
const claimDailyDeliverySlot = (): boolean => {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dailyDeliveryDate) {
    dailyDeliveryDate = today;
    dailyDeliveryCount = 0;
  }

  if (dailyDeliveryCount >= MAX_DELIVERIES_PER_DAY) return false;

  dailyDeliveryCount += 1;
  return true;
};

export interface ReminderTaskRow {
  id: string;
  user_id: string;
  title: string;
  due_date: string | null;
  time: string | null;
  completed: boolean | number;
}

interface ReminderRow {
  id: string;
  task_id: string;
  user_id: string;
  channel: string;
  schedule_type: string;
  config: string;
  timezone: string;
  trigger_at: string | null;
  status: string;
  sent_at: string | null;
  attempt_count: number | null;
  last_error: string | null;
  last_attempt_at: string | null;
  created_at: string;
  updated_at: string;
}

interface UserDeliveryRow {
  whatsapp_phone: string | null;
  whatsapp_verified: boolean | number | null;
  timezone: string | null;
}

// ---------------------------------------------------------------------------
// Timezone helpers
// ---------------------------------------------------------------------------

const getZonedParts = (
  date: Date,
  timezone: string,
): { year: number; month: number; day: number; hour: number; minute: number } => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
  };
};

export function localWallClockToUtcIso(
  datePart: string,
  timePart: string,
  timezone: string,
): string | null {
  const dateMatch = datePart.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const timeMatch = timePart.match(/^(\d{1,2}):(\d{2})/);
  if (!dateMatch || !timeMatch) return null;

  const target = {
    year: Number(dateMatch[1]),
    month: Number(dateMatch[2]),
    day: Number(dateMatch[3]),
    hour: Number(timeMatch[1]),
    minute: Number(timeMatch[2]),
  };

  let guessMs = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute, 0);

  for (let i = 0; i < 4; i++) {
    const zoned = getZonedParts(new Date(guessMs), timezone);
    const desiredMs = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute);
    const actualMs = Date.UTC(zoned.year, zoned.month - 1, zoned.day, zoned.hour, zoned.minute);
    const diffMs = desiredMs - actualMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }

  return new Date(guessMs).toISOString();
}

const addDaysToIsoDate = (isoDate: string, days: number): string => {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const offsetToMs = (offset: RelativeReminderOffset): number => {
  const unitMs: Record<RelativeReminderOffsetUnit, number> = {
    minutes: 60_000,
    hours: 3_600_000,
    days: 86_400_000,
  };
  const signed = offset.direction === 'before' ? -1 : 1;
  return signed * offset.amount * unitMs[offset.unit];
};

const normalizeDueDate = (dueDate: string | null | undefined): string | null => {
  if (!dueDate) return null;
  const match = String(dueDate).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
};

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

const parseScheduleConfig = (scheduleType: string, configJson: string): TaskReminderSchedule | null => {
  try {
    const config = JSON.parse(configJson) as Record<string, unknown>;
    if (scheduleType === 'relative' && config.offset) {
      return { type: 'relative', offset: config.offset as RelativeReminderOffset };
    }
    if (scheduleType === 'absolute' && typeof config.scheduledAt === 'string') {
      return { type: 'absolute', scheduledAt: config.scheduledAt };
    }
    if (scheduleType === 'recurring' && typeof config.time === 'string' && config.frequency) {
      return {
        type: 'recurring',
        time: config.time,
        frequency: config.frequency as 'daily' | 'weekly',
        weekday: typeof config.weekday === 'number' ? config.weekday : undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
};

const rowToReminder = (row: ReminderRow): TaskReminder | null => {
  const schedule = parseScheduleConfig(row.schedule_type, row.config);
  if (!schedule) return null;

  return {
    id: row.id,
    taskId: row.task_id,
    userId: row.user_id,
    channel: row.channel as ReminderChannel,
    schedule,
    status: row.status as ReminderStatus,
    triggerAt: row.trigger_at,
    timezone: row.timezone,
    sentAt: row.sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

/**
 * Stable identity for a reminder: two reminders with the same channel and the
 * same schedule are the same reminder, regardless of row id. Used to reconcile
 * the client's list against what is already stored — the client generates a
 * fresh draft id on every edit, so row ids cannot be matched on.
 */
const scheduleIdentity = (schedule: TaskReminderSchedule): string => {
  if (schedule.type === 'relative') {
    const { amount, unit, direction } = schedule.offset;
    return `relative:${amount}:${unit}:${direction}`;
  }
  if (schedule.type === 'absolute') {
    return `absolute:${schedule.scheduledAt}`;
  }
  return `recurring:${schedule.time}:${schedule.frequency}:${schedule.weekday ?? ''}`;
};

const identityKey = (channel: ReminderChannel, schedule: TaskReminderSchedule): string =>
  `${channel}|${scheduleIdentity(schedule)}`;

const rowIdentityKey = (row: ReminderRow): string | null => {
  const schedule = parseScheduleConfig(row.schedule_type, row.config);
  return schedule ? identityKey(row.channel as ReminderChannel, schedule) : null;
};

const inputIdentityKey = (input: CreateTaskReminderInput): string =>
  identityKey(input.channel, input);

const scheduleToStorage = (
  schedule: TaskReminderSchedule,
): { scheduleType: string; config: string } => {
  if (schedule.type === 'relative') {
    return { scheduleType: 'relative', config: JSON.stringify({ offset: schedule.offset }) };
  }
  if (schedule.type === 'absolute') {
    return { scheduleType: 'absolute', config: JSON.stringify({ scheduledAt: schedule.scheduledAt }) };
  }
  return {
    scheduleType: 'recurring',
    config: JSON.stringify({
      time: schedule.time,
      frequency: schedule.frequency,
      weekday: schedule.weekday,
    }),
  };
};

// ---------------------------------------------------------------------------
// Validation + trigger computation
// ---------------------------------------------------------------------------

export function parseReminderInput(value: unknown): CreateTaskReminderInput | null {
  if (!value || typeof value !== 'object') return null;
  const draft = value as Record<string, unknown>;
  if (draft.type === 'unset') return null;
  if (!VALID_CHANNELS.includes(draft.channel as ReminderChannel)) return null;

  const channel = draft.channel as ReminderChannel;

  if (draft.type === 'relative' && draft.offset && typeof draft.offset === 'object') {
    const offset = draft.offset as RelativeReminderOffset;
    if (!['minutes', 'hours', 'days'].includes(offset.unit)) return null;
    if (!['before', 'after'].includes(offset.direction)) return null;
    if (typeof offset.amount !== 'number' || offset.amount < 0) return null;
    return { channel, type: 'relative', offset };
  }

  if (draft.type === 'absolute' && typeof draft.scheduledAt === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(draft.scheduledAt)) return null;
    return { channel, type: 'absolute', scheduledAt: draft.scheduledAt };
  }

  if (draft.type === 'recurring' && typeof draft.time === 'string' && draft.frequency) {
    if (!/^\d{1,2}:\d{2}$/.test(draft.time)) return null;
    if (draft.frequency !== 'daily' && draft.frequency !== 'weekly') return null;
    if (draft.frequency === 'weekly' && typeof draft.weekday !== 'number') return null;
    return {
      channel,
      type: 'recurring',
      time: draft.time,
      frequency: draft.frequency,
      weekday: typeof draft.weekday === 'number' ? draft.weekday : undefined,
    };
  }

  return null;
}

export function parseReminderDrafts(value: unknown): CreateTaskReminderInput[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => parseReminderInput(item))
    .filter((item): item is CreateTaskReminderInput => item !== null);
}

const computeRecurringTriggerAt = (
  schedule: Extract<TaskReminderSchedule, { type: 'recurring' }>,
  timezone: string,
  now: Date = new Date(),
): string | null => {
  const { isoDate } = getDateTimeForTimezone(timezone, now);

  if (schedule.frequency === 'daily') {
    const todayTrigger = localWallClockToUtcIso(isoDate, schedule.time, timezone);
    if (todayTrigger && new Date(todayTrigger) > now) return todayTrigger;
    return localWallClockToUtcIso(addDaysToIsoDate(isoDate, 1), schedule.time, timezone);
  }

  if (schedule.weekday === undefined) return null;

  for (let offset = 0; offset < 8; offset++) {
    const candidateDate = addDaysToIsoDate(isoDate, offset);
    const [y, m, d] = candidateDate.split('-').map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
    if (weekday !== schedule.weekday) continue;

    const trigger = localWallClockToUtcIso(candidateDate, schedule.time, timezone);
    if (trigger && new Date(trigger) > now) return trigger;
  }

  return null;
};

export function computeTriggerAt(
  schedule: TaskReminderSchedule,
  task: ReminderTaskRow,
  timezone: string,
  now: Date = new Date(),
): string | null {
  if (task.completed) return null;

  if (schedule.type === 'absolute') {
    const [datePart, timePart = '00:00'] = schedule.scheduledAt.split('T');
    return localWallClockToUtcIso(datePart, timePart, timezone);
  }

  if (schedule.type === 'recurring') {
    return computeRecurringTriggerAt(schedule, timezone, now);
  }

  const dueDate = normalizeDueDate(task.due_date);
  if (!dueDate) return null;

  const time = sanitizeTimeString(task.time) || '00:00';
  const baseUtc = localWallClockToUtcIso(dueDate, time, timezone);
  if (!baseUtc) return null;

  const triggerMs = new Date(baseUtc).getTime() + offsetToMs(schedule.offset);
  return new Date(triggerMs).toISOString();
}

// ---------------------------------------------------------------------------
// Database access
// ---------------------------------------------------------------------------

export async function getUserTimezone(userId: string): Promise<string> {
  if (isPostgreSQL()) {
    const result = await getPool().query<{ timezone: string | null }>(
      'SELECT timezone FROM users WHERE id = $1',
      [userId],
    );
    return result.rows[0]?.timezone || FALLBACK_TIMEZONE;
  }

  const row = await getDatabase().get<UserDeliveryRow>(
    'SELECT timezone FROM users WHERE id = ?',
    [userId],
  );
  return row?.timezone || FALLBACK_TIMEZONE;
}

const fetchTaskForUser = async (
  taskId: string,
  userId: string,
): Promise<ReminderTaskRow | null> => {
  if (isPostgreSQL()) {
    const result = await getPool().query<ReminderTaskRow>(
      'SELECT id, user_id, title, due_date, time, completed FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, userId],
    );
    return result.rows[0] ?? null;
  }

  return (
    (await getDatabase().get<ReminderTaskRow>(
      'SELECT id, user_id, title, due_date, time, completed FROM tasks WHERE id = ? AND user_id = ?',
      [taskId, userId],
    )) ?? null
  );
};

const fetchTaskById = async (taskId: string): Promise<ReminderTaskRow | null> => {
  if (isPostgreSQL()) {
    const result = await getPool().query<ReminderTaskRow>(
      'SELECT id, user_id, title, due_date, time, completed FROM tasks WHERE id = $1',
      [taskId],
    );
    return result.rows[0] ?? null;
  }

  return (
    (await getDatabase().get<ReminderTaskRow>(
      'SELECT id, user_id, title, due_date, time, completed FROM tasks WHERE id = ?',
      [taskId],
    )) ?? null
  );
};

const fetchReminderRowById = async (reminderId: string): Promise<ReminderRow | null> => {
  if (isPostgreSQL()) {
    const result = await getPool().query<ReminderRow>(
      'SELECT * FROM task_reminders WHERE id = $1',
      [reminderId],
    );
    return result.rows[0] ?? null;
  }

  return (
    (await getDatabase().get<ReminderRow>('SELECT * FROM task_reminders WHERE id = ?', [
      reminderId,
    ])) ?? null
  );
};

const fetchReminderRowsForTask = async (
  taskId: string,
  userId: string,
): Promise<ReminderRow[]> => {
  if (isPostgreSQL()) {
    const result = await getPool().query<ReminderRow>(
      'SELECT * FROM task_reminders WHERE task_id = $1 AND user_id = $2 ORDER BY created_at ASC',
      [taskId, userId],
    );
    return result.rows;
  }

  return (await getDatabase().all(
    'SELECT * FROM task_reminders WHERE task_id = ? AND user_id = ? ORDER BY created_at ASC',
    [taskId, userId],
  )) as ReminderRow[];
};

export async function listRemindersForTask(
  taskId: string,
  userId: string,
): Promise<TaskReminder[]> {
  const task = await fetchTaskForUser(taskId, userId);
  if (!task) return [];

  const rows = await fetchReminderRowsForTask(taskId, userId);
  return rows.map(rowToReminder).filter((r): r is TaskReminder => r !== null);
}

type ReminderQuery = <T>(sql: string, params: unknown[]) => Promise<T[]>;

// Undo can reuse a task ID. Lock the owned row on the first read and keep
// it locked through the entire batch, including replacement deletions.
async function withReminderTask(
  taskId: string, userId: string,
  work: (query: ReminderQuery, task: ReminderTaskRow, timezone: string) => Promise<TaskReminder[]>,
): Promise<TaskReminder[]> {
  const run = async (query: ReminderQuery) => {
    const [task] = await query<ReminderTaskRow & { timezone: string | null }>(
      `SELECT t.id, t.user_id, t.title, CAST(t.due_date AS TEXT) AS due_date, t.time, t.completed, u.timezone
       FROM tasks t JOIN users u ON u.id = t.user_id
       WHERE t.id = $1 AND t.user_id = $2 ${isPostgreSQL() ? 'FOR UPDATE OF t' : ''}`,
      [taskId, userId],
    );
    if (!task) throw new Error('Task not found');
    return work(query, task, task.timezone || FALLBACK_TIMEZONE);
  };

  if (!isPostgreSQL()) {
    return withSqliteTransaction(db => run(<T>(sql: string, params: unknown[]) =>
      db.all<T[]>(sql.replace(/\$\d+/g, '?'), params)));
  }
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await run(async (sql, params) => (await client.query(sql, params)).rows);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const insertReminder = async (
  query: ReminderQuery,
  input: CreateTaskReminderInput,
  timezone: string,
  task: ReminderTaskRow,
): Promise<TaskReminder> => {
  const { id: taskId, user_id: userId } = task;
  const id = uuidv4();
  const now = new Date().toISOString();
  const { scheduleType, config } = scheduleToStorage(input);
  const schedule: TaskReminderSchedule =
    input.type === 'relative'
      ? { type: 'relative', offset: input.offset }
      : input.type === 'absolute'
        ? { type: 'absolute', scheduledAt: input.scheduledAt }
        : {
            type: 'recurring',
            time: input.time,
            frequency: input.frequency,
            weekday: input.weekday,
          };

  const triggerAt = computeTriggerAt(schedule, task, timezone);
  const status: ReminderStatus = triggerAt ? 'scheduled' : 'pending';

  await query(
    `INSERT INTO task_reminders
     (id, task_id, user_id, channel, schedule_type, config, timezone, trigger_at, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, taskId, userId, input.channel, scheduleType, config, timezone, triggerAt, status, now, now],
  );

  return {
    id,
    taskId,
    userId,
    channel: input.channel,
    schedule,
    status,
    triggerAt,
    timezone,
    sentAt: null,
    createdAt: now,
    updatedAt: now,
  };
};

export async function createRemindersForTask(
  taskId: string,
  userId: string,
  inputs: CreateTaskReminderInput[],
): Promise<TaskReminder[]> {
  if (inputs.length === 0) return [];

  return withReminderTask(taskId, userId, async (query, task, timezone) => {
    const created: TaskReminder[] = [];
    for (const input of inputs) {
      created.push(await insertReminder(query, input, timezone, task));
    }
    return created;
  });
}

/**
 * Reconciles the stored reminders against the list the client just submitted.
 *
 * The client sends the whole list on every edit and has no notion of delivery
 * state, so a delete-and-recreate would resurrect already-delivered reminders
 * as fresh `scheduled` rows with a `trigger_at` in the past — the next
 * scheduler tick then re-sends them, and the user is billed again for a
 * message or call they already received. Matching on identity keeps
 * `status`/`sent_at` intact, so only genuinely new reminders are ever armed.
 */
export async function replaceRemindersForTask(
  taskId: string,
  userId: string,
  inputs: CreateTaskReminderInput[],
): Promise<TaskReminder[]> {
  return withReminderTask(taskId, userId, async (query, task, timezone) => {
    const read = () => query<ReminderRow>(
      'SELECT * FROM task_reminders WHERE task_id = $1 AND user_id = $2 ORDER BY created_at ASC',
      [taskId, userId],
    );
    const existingRows = await read();

    // Several rows can share one identity (the same reminder added twice), so
    // each incoming input consumes at most one of them.
    const survivorsByKey = new Map<string, ReminderRow[]>();
    for (const row of existingRows) {
      const key = rowIdentityKey(row);
      if (!key) continue;
      const bucket = survivorsByKey.get(key);
      if (bucket) bucket.push(row);
      else survivorsByKey.set(key, [row]);
    }

    const keptRowIds = new Set<string>();
    const toInsert: CreateTaskReminderInput[] = [];

    for (const input of inputs) {
      const match = survivorsByKey.get(inputIdentityKey(input))?.shift();
      if (match) keptRowIds.add(match.id);
      else toInsert.push(input);
    }

    for (const row of existingRows) {
      if (!keptRowIds.has(row.id)) {
        await query('DELETE FROM task_reminders WHERE id = $1 AND task_id = $2 AND user_id = $3', [row.id, taskId, userId]);
      }
    }
    for (const input of toInsert) {
      await insertReminder(query, input, timezone, task);
    }
    return (await read()).map(rowToReminder).filter((r): r is TaskReminder => r !== null);
  });
}

export async function deleteReminder(
  taskId: string,
  reminderId: string,
  userId: string,
): Promise<boolean> {
  if (isPostgreSQL()) {
    const result = await getPool().query(
      'DELETE FROM task_reminders WHERE id = $1 AND task_id = $2 AND user_id = $3 RETURNING id',
      [reminderId, taskId, userId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  const existing = await getDatabase().get(
    'SELECT id FROM task_reminders WHERE id = ? AND task_id = ? AND user_id = ?',
    [reminderId, taskId, userId],
  );
  if (!existing) return false;

  await getDatabase().run(
    'DELETE FROM task_reminders WHERE id = ? AND task_id = ? AND user_id = ?',
    [reminderId, taskId, userId],
  );
  return true;
}

const setReminderSchedule = async (
  reminderId: string,
  triggerAt: string | null,
  status: ReminderStatus,
): Promise<void> => {
  const now = new Date().toISOString();

  if (isPostgreSQL()) {
    await getPool().query(
      'UPDATE task_reminders SET trigger_at = $1, status = $2, updated_at = $3 WHERE id = $4',
      [triggerAt, status, now, reminderId],
    );
  } else {
    await getDatabase().run(
      'UPDATE task_reminders SET trigger_at = ?, status = ?, updated_at = ? WHERE id = ?',
      [triggerAt, status, now, reminderId],
    );
  }
};

// A task changed in a transaction must be read and rescheduled on that
// same connection. The caller supplies the timezone used for the change.
interface ReminderTransaction {
  timezone: string;
  db: {
    one<T>(sql: string, params: unknown[]): Promise<T | null>;
    many<T>(sql: string, params: unknown[]): Promise<T[]>;
    exec(sql: string, params: unknown[]): Promise<number>;
  };
}

export type UndoReminder = Pick<ReminderRow,
  'channel' | 'schedule_type' | 'config' | 'timezone' | 'trigger_at' | 'status' | 'attempt_count'>;

export async function restoreTaskReminders(
  db: ReminderTransaction['db'], userId: string, taskId: string, reminders: UndoReminder[],
): Promise<void> {
  let currentTimezone: string | null | undefined;
  for (const row of reminders) {
    const schedule = parseScheduleConfig(row.schedule_type, row.config);
    if (!schedule) continue;
    let timezone = row.timezone;
    let trigger = row.trigger_at;
    let attempts = row.attempt_count ?? 0;
    // PostgreSQL stores UTC in a timestamp without zone. Never interpret a
    // saved trigger in the worker's local timezone or replay an old delivery.
    const now = new Date(Date.now());
    const utc = trigger && isPostgreSQL() ? trigger.replace(' ', 'T') + 'Z' : trigger;
    const future = utc && Date.parse(utc) > now.getTime();
    if (!future) {
      if (schedule.type === 'recurring') {
        // Only a new occurrence follows a timezone change. Preserve all
        // future instants exactly as they were before deletion.
        if (currentTimezone === undefined) {
          const owner = await db.one<{ timezone: string | null }>('SELECT timezone FROM users WHERE id = $1', [userId]);
          currentTimezone = owner?.timezone || null;
        }
        timezone = currentTimezone || row.timezone || FALLBACK_TIMEZONE;
        trigger = computeRecurringTriggerAt(schedule, timezone, now);
        if (!trigger) continue;
        attempts = 0;
      } else if (trigger || row.status !== 'pending' || schedule.type !== 'relative') {
        continue;
      }
    }
    // An in-flight provider callback may still hold the deleted ID.
    await db.exec(
      `INSERT INTO task_reminders
       (id, user_id, task_id, channel, schedule_type, config, timezone, trigger_at, status, attempt_count, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [uuidv4(), userId, taskId, row.channel, row.schedule_type, row.config, timezone, trigger,
        trigger ? 'scheduled' : 'pending', attempts, now.toISOString(), now.toISOString()],
    );
  }
}

export async function rescheduleRemindersForTask(taskId: string, tx?: ReminderTransaction): Promise<void> {
  const task = tx
    ? await tx.db.one<ReminderTaskRow>(
        // Keep the calendar day as text even when pg parses timestamps as Date.
        'SELECT id, user_id, title, CAST(due_date AS TEXT) AS due_date, time, completed FROM tasks WHERE id = $1', [taskId],
      )
    : await fetchTaskById(taskId);
  if (!task) return;

  const timezone = tx?.timezone ?? await getUserTimezone(task.user_id);

  let rows: ReminderRow[] = [];
  if (tx) {
    rows = await tx.db.many<ReminderRow>(
      `SELECT * FROM task_reminders WHERE task_id = $1 AND user_id = $2 AND status IN ('pending', 'scheduled')`,
      [taskId, task.user_id],
    );
  } else if (isPostgreSQL()) {
    const result = await getPool().query<ReminderRow>(
      `SELECT * FROM task_reminders
       WHERE task_id = $1 AND status IN ('pending', 'scheduled')`,
      [taskId],
    );
    rows = result.rows;
  } else {
    rows = (await getDatabase().all(
      `SELECT * FROM task_reminders
       WHERE task_id = ? AND status IN ('pending', 'scheduled')`,
      [taskId],
    )) as ReminderRow[];
  }

  for (const row of rows) {
    const schedule = parseScheduleConfig(row.schedule_type, row.config);
    if (!schedule) continue;

    const triggerAt = computeTriggerAt(schedule, task, timezone);
    const status: ReminderStatus = task.completed
      ? 'cancelled'
      : triggerAt
        ? 'scheduled'
        : 'pending';

    if (tx) {
      await tx.db.exec(
        `UPDATE task_reminders SET trigger_at = $1, status = $2, updated_at = $3
         WHERE id = $4 AND task_id = $5 AND status IN ('pending', 'scheduled')`,
        [triggerAt, status, new Date().toISOString(), row.id, taskId],
      );
    } else {
      await setReminderSchedule(row.id, triggerAt, status);
    }
  }
}

export async function cancelPendingRemindersForTask(
  taskId: string, userId: string, reason: 'completed' | 'deleting' = 'completed',
): Promise<void> {
  // A completion can resume after recurrence generation, by which time the
  // task may have been restored and reopened. Check at the write itself.
  const completed = reason === 'completed' ? `AND EXISTS (
    SELECT 1 FROM tasks t WHERE t.id = task_reminders.task_id
      AND t.user_id = task_reminders.user_id AND t.completed = TRUE
  )` : '';
  const sql = `UPDATE task_reminders SET status = 'cancelled', updated_at = $1
    WHERE task_id = $2 AND user_id = $3 AND status IN ('pending', 'scheduled') ${completed}`;
  const params = [new Date().toISOString(), taskId, userId];
  if (isPostgreSQL()) await getPool().query(sql, params);
  else await getDatabase().run(sql.replace(/\$\d+/g, '?'), params);
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

const fetchUserDeliveryInfo = async (userId: string): Promise<UserDeliveryRow | null> => {
  if (isPostgreSQL()) {
    const result = await getPool().query<UserDeliveryRow>(
      'SELECT whatsapp_phone, whatsapp_verified, timezone FROM users WHERE id = $1',
      [userId],
    );
    return result.rows[0] ?? null;
  }

  return (
    (await getDatabase().get<UserDeliveryRow>(
      'SELECT whatsapp_phone, whatsapp_verified, timezone FROM users WHERE id = ?',
      [userId],
    )) ?? null
  );
};

/** A plain YYYY-MM-DD as a UTC instant, so formatting with timeZone 'UTC' never shifts the day. */
const calendarDayUtc = (isoDate: string): Date => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
};

/**
 * Builds the `{{2}}` variable for the "task_reminder" WhatsApp template — never empty.
 * No leading calendar emoji here: the approved template body already prefixes this
 * variable with "🗓️ Agendado para:", so adding one would show two calendar icons.
 * `locale` is the template's language (resolveReminderTemplateLocale): pt-BR
 * "24/04/2026 ⏰ 09:30", en-US "04/24/2026 ⏰ 9:30 AM".
 */
const buildReminderScheduleLabel = (task: ReminderTaskRow, locale: Locale = DEFAULT_LOCALE): string => {
  const parts: string[] = [];

  const dueDate = normalizeDueDate(task.due_date);
  if (dueDate) parts.push(formatDate(calendarDayUtc(dueDate), locale, 'UTC'));

  const time = sanitizeTimeString(task.time);
  // pt-BR keeps the stored string as is (what it always showed); others get their clock style.
  if (time) parts.push(`⏰ ${locale === DEFAULT_LOCALE ? time : formatClockString(time, locale)}`);

  return parts.length > 0 ? parts.join(' ') : t(locale, 'notifications.reminder.noDate');
};

/** Natural-language sentence spoken by the Twilio Voice call, in the user's language. */
const buildReminderVoiceMessage = (task: ReminderTaskRow, locale: Locale): string => {
  const parts = [t(locale, 'notifications.reminderCall.intro', { title: task.title })];

  const dueDate = normalizeDueDate(task.due_date);
  if (dueDate) {
    const date = calendarDayUtc(dueDate);
    parts.push(
      t(locale, 'notifications.reminderCall.date', {
        day: date.getUTCDate(),
        month: formatMonth(date, locale, 'UTC'),
      }),
    );
  }

  const time = sanitizeTimeString(task.time);
  if (time) {
    const [hh, mm] = time.split(':');
    const vars = { hours: Number(hh), minutes: Number(mm), time: formatClockString(time, locale) };
    parts.push(
      Number(mm) > 0
        ? t(locale, 'notifications.reminderCall.timeHoursMinutes', vars)
        : t(locale, 'notifications.reminderCall.timeHours', vars),
    );
  }

  parts.push(t(locale, 'notifications.reminderCall.outro'));
  return parts.join(' ');
};

export interface ReminderCallMessage {
  message: string;
  /** Language of `message`; the TwiML voice must match it. */
  locale: Locale;
}

/**
 * Resolves the spoken message for a reminder call, in the reminder owner's
 * language. Called by the Twilio Voice webhook once the call connects —
 * looked up by `reminderId` alone since the request is authenticated via
 * Twilio's request signature.
 */
export async function getReminderCallMessage(reminderId: string): Promise<ReminderCallMessage | null> {
  // Read the exact call and its task in one snapshot. Undo reuses task IDs.
  type CallTask = ReminderTaskRow & { locale: string | null };
  const query = `SELECT t.id, t.user_id, t.title, t.due_date, t.time, t.completed, u.locale
    FROM task_reminders r JOIN tasks t ON t.id = r.task_id AND t.user_id = r.user_id
    JOIN users u ON u.id = r.user_id
    WHERE r.id = $1 AND r.channel = 'call' AND r.status <> 'cancelled'`;
  const task = isPostgreSQL()
    ? (await getPool().query<CallTask>(query, [reminderId])).rows[0]
    : await getDatabase().get<CallTask>(query.replace('$1', '?'), [reminderId]);
  if (!task) return null;

  const locale = normalizeLocale(task.locale) ?? DEFAULT_LOCALE;
  return { message: buildReminderVoiceMessage(task, locale), locale };
}

const markReminderSent = async (
  reminderId: string,
  nextTriggerAt: string | null,
  nextStatus: ReminderStatus,
): Promise<void> => {
  const now = new Date().toISOString();

  // Reset the attempt budget so a recurring reminder that hit a transient blip
  // once does not carry that count into its next occurrence.
  if (isPostgreSQL()) {
    await getPool().query(
      `UPDATE task_reminders
       SET status = $1, trigger_at = $2, sent_at = $3, updated_at = $4,
           attempt_count = 0, last_error = NULL
       WHERE id = $5`,
      [nextStatus, nextTriggerAt, now, now, reminderId],
    );
  } else {
    await getDatabase().run(
      `UPDATE task_reminders
       SET status = ?, trigger_at = ?, sent_at = ?, updated_at = ?,
           attempt_count = 0, last_error = NULL
       WHERE id = ?`,
      [nextStatus, nextTriggerAt, now, now, reminderId],
    );
  }
};

/**
 * Records a delivery failure and takes the row out of the due window.
 *
 * Permanent provider errors and an exhausted attempt budget end in `failed`
 * (never retried). A transient error pushes `trigger_at` forward with a
 * backoff, so at most MAX_DELIVERY_ATTEMPTS charges can ever be incurred for
 * one reminder occurrence.
 */
const recordDeliveryFailure = async (row: ReminderRow, error: unknown): Promise<DeliveryOutcome> => {
  const now = new Date();
  const nowIso = now.toISOString();
  const attempt = (row.attempt_count ?? 0) + 1;
  const transient = isTransientProviderError(error);
  const detail = describeProviderError(error);
  const retryable = transient && attempt < MAX_DELIVERY_ATTEMPTS;

  registerDeliveryFailure();

  if (retryable) {
    const backoffMinutes =
      RETRY_BACKOFF_MINUTES[attempt - 1] ?? RETRY_BACKOFF_MINUTES[RETRY_BACKOFF_MINUTES.length - 1];
    const nextTriggerAt = new Date(now.getTime() + backoffMinutes * 60_000).toISOString();

    console.warn(
      `[reminderService] Delivery attempt ${attempt}/${MAX_DELIVERY_ATTEMPTS} failed for reminder ` +
        `${row.id} (${row.channel}); retrying in ${backoffMinutes}min: ${detail}`,
    );

    if (isPostgreSQL()) {
      await getPool().query(
        `UPDATE task_reminders
         SET trigger_at = $1, attempt_count = $2, last_error = $3, last_attempt_at = $4, updated_at = $5
         WHERE id = $6`,
        [nextTriggerAt, attempt, detail, nowIso, nowIso, row.id],
      );
    } else {
      await getDatabase().run(
        `UPDATE task_reminders
         SET trigger_at = ?, attempt_count = ?, last_error = ?, last_attempt_at = ?, updated_at = ?
         WHERE id = ?`,
        [nextTriggerAt, attempt, detail, nowIso, nowIso, row.id],
      );
    }

    return 'retrying';
  }

  console.error(
    `[reminderService] Giving up on reminder ${row.id} (${row.channel}) after ${attempt} attempt(s) — ` +
      `${transient ? 'retry budget exhausted' : 'permanent provider error'}: ${detail}`,
  );

  if (isPostgreSQL()) {
    await getPool().query(
      `UPDATE task_reminders
       SET status = 'failed', attempt_count = $1, last_error = $2, last_attempt_at = $3, updated_at = $4
       WHERE id = $5`,
      [attempt, detail, nowIso, nowIso, row.id],
    );
  } else {
    await getDatabase().run(
      `UPDATE task_reminders
       SET status = 'failed', attempt_count = ?, last_error = ?, last_attempt_at = ?, updated_at = ?
       WHERE id = ?`,
      [attempt, detail, nowIso, nowIso, row.id],
    );
  }

  return 'failed';
};

const markReminderSkipped = async (reminderId: string, reason: string): Promise<void> => {
  const now = new Date().toISOString();
  console.warn(`[reminderService] Skipped reminder ${reminderId}: ${reason}`);

  if (isPostgreSQL()) {
    await getPool().query(
      `UPDATE task_reminders SET status = 'skipped', updated_at = $1 WHERE id = $2`,
      [now, reminderId],
    );
  } else {
    await getDatabase().run(
      `UPDATE task_reminders SET status = 'skipped', updated_at = ? WHERE id = ?`,
      [now, reminderId],
    );
  }
};

type ReminderWhatsappSender = typeof sendReminderTemplateMessage;
let reminderWhatsappSender: ReminderWhatsappSender = sendReminderTemplateMessage;

/**
 * Swap the WhatsApp transport for deterministic tests (no Twilio, no cost).
 * Pass `null` to restore the real sender.
 */
export function __setReminderWhatsappSenderForTesting(sender: ReminderWhatsappSender | null): void {
  reminderWhatsappSender = sender ?? sendReminderTemplateMessage;
}

const deliverReminder = async (
  row: ReminderRow,
  task: ReminderTaskRow,
): Promise<DeliveryOutcome> => {
  const schedule = parseScheduleConfig(row.schedule_type, row.config);
  if (!schedule) {
    await markReminderSkipped(row.id, 'invalid schedule config');
    return 'skipped';
  }

  const user = await fetchUserDeliveryInfo(row.user_id);
  if (!user) {
    await markReminderSkipped(row.id, 'user not found');
    return 'skipped';
  }

  if (!user.whatsapp_phone || !user.whatsapp_verified) {
    await markReminderSkipped(row.id, `${row.channel} channel requires a verified phone number`);
    return 'skipped';
  }

  // Lembretes por WhatsApp ou ligação are Pro: a Grátis user's reminder is
  // skipped (e.g. one set during the trial that fires after it ended).
  if (!(await isProUser(row.user_id))) {
    await markReminderSkipped(row.id, 'pro plan required');
    return 'skipped';
  }

  const locale = await getUserLocale(row.user_id);
  // Undo reuses the task ID, but never the deleted reminder. Recheck the
  // selected delivery after all asynchronous lookups and before spending a slot.
  const current = await fetchReminderRowById(row.id);
  if (!current || current.task_id !== task.id || current.user_id !== task.user_id ||
      current.user_id !== row.user_id || current.channel !== row.channel ||
      !ACTIVE_STATUSES.includes(current.status as ReminderStatus) ||
      current.trigger_at?.valueOf() !== row.trigger_at?.valueOf()) {
    return 'skipped';
  }

  // Claimed before the provider call because a rejected send is billed too.
  if (!claimDailyDeliverySlot()) {
    tripBreaker(`daily delivery ceiling of ${MAX_DELIVERIES_PER_DAY} reached`);
    return 'blocked';
  }

  try {
    if (row.channel === 'call') {
      await initiateReminderCall(user.whatsapp_phone, row.id, locale);
    } else {
      // {{2}} is written in the language of the template actually sent.
      const scheduleLabel = buildReminderScheduleLabel(task, resolveReminderTemplateLocale(locale));
      await reminderWhatsappSender(user.whatsapp_phone, task.title, scheduleLabel, locale);
    }
  } catch (error) {
    return recordDeliveryFailure(row, error);
  }

  const timezone = user.timezone || row.timezone || FALLBACK_TIMEZONE;

  if (schedule.type === 'recurring') {
    const nextTriggerAt = computeRecurringTriggerAt(schedule, timezone);
    await markReminderSent(row.id, nextTriggerAt, nextTriggerAt ? 'scheduled' : 'sent');
    return 'delivered';
  }

  await markReminderSent(row.id, null, 'sent');
  return 'delivered';
};

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

/**
 * Takes reminders that are past their delivery window out of the queue so the
 * sweep below never pays to deliver them.
 *
 * All timestamp comparisons stay in SQL: `trigger_at` is a naive TIMESTAMP on
 * PostgreSQL, so reading it back into a JS `Date` would reinterpret it in the
 * server's local zone and shift the comparison by the UTC offset.
 *
 * Recurring reminders roll forward to their next occurrence — missing one
 * morning must not silently disable every morning after it.
 */
const closeOutStaleReminders = async (staleBefore: string): Promise<number> => {
  let staleRecurring: ReminderRow[] = [];
  if (isPostgreSQL()) {
    const result = await getPool().query<ReminderRow>(
      `SELECT * FROM task_reminders
       WHERE status IN ('pending', 'scheduled')
         AND trigger_at IS NOT NULL
         AND trigger_at < $1
         AND schedule_type = 'recurring'`,
      [staleBefore],
    );
    staleRecurring = result.rows;
  } else {
    staleRecurring = (await getDatabase().all(
      `SELECT * FROM task_reminders
       WHERE status IN ('pending', 'scheduled')
         AND trigger_at IS NOT NULL
         AND trigger_at < ?
         AND schedule_type = 'recurring'`,
      [staleBefore],
    )) as ReminderRow[];
  }

  for (const row of staleRecurring) {
    const schedule = parseScheduleConfig(row.schedule_type, row.config);
    if (schedule?.type !== 'recurring') {
      await markReminderSkipped(row.id, 'invalid recurring schedule config');
      continue;
    }

    const nextTriggerAt = computeRecurringTriggerAt(schedule, row.timezone || FALLBACK_TIMEZONE);
    await setReminderSchedule(row.id, nextTriggerAt, nextTriggerAt ? 'scheduled' : 'pending');
  }

  let oneShotClosed = 0;
  if (isPostgreSQL()) {
    const result = await getPool().query(
      `UPDATE task_reminders
       SET status = 'skipped', updated_at = $1
       WHERE status IN ('pending', 'scheduled')
         AND trigger_at IS NOT NULL
         AND trigger_at < $2
         AND schedule_type <> 'recurring'`,
      [new Date().toISOString(), staleBefore],
    );
    oneShotClosed = result.rowCount ?? 0;
  } else {
    const result = await getDatabase().run(
      `UPDATE task_reminders
       SET status = 'skipped', updated_at = ?
       WHERE status IN ('pending', 'scheduled')
         AND trigger_at IS NOT NULL
         AND trigger_at < ?
         AND schedule_type <> 'recurring'`,
      [new Date().toISOString(), staleBefore],
    );
    oneShotClosed = result.changes ?? 0;
  }

  return staleRecurring.length + oneShotClosed;
};

export async function processDueReminders(): Promise<{
  processed: number;
  sent: number;
  failed: number;
}> {
  if (isBreakerTripped()) {
    if (Date.now() - breakerLastLogAt >= BREAKER_LOG_INTERVAL_MS) {
      breakerLastLogAt = Date.now();
      console.error(
        `[reminderService] Delivery still halted (${breakerTripReason}). ` +
          'Reminders are queued but not being sent.',
      );
    }
    return { processed: 0, sent: 0, failed: 0 };
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const staleBefore = new Date(now - MAX_DELIVERY_DELAY_MS).toISOString();

  const staleCount = await closeOutStaleReminders(staleBefore);
  if (staleCount > 0) {
    console.warn(
      `[reminderService] ${staleCount} reminder(s) were past the ` +
        `${Math.round(MAX_DELIVERY_DELAY_MS / 60_000)}min delivery window and were not sent.`,
    );
  }

  let dueRows: ReminderRow[] = [];

  if (isPostgreSQL()) {
    const result = await getPool().query<ReminderRow>(
      `SELECT r.*
       FROM task_reminders r
       INNER JOIN tasks t ON t.id = r.task_id
       WHERE r.status IN ('pending', 'scheduled')
         AND r.trigger_at IS NOT NULL
         AND r.trigger_at <= $1
         AND r.trigger_at >= $2
         AND t.completed = FALSE`,
      [nowIso, staleBefore],
    );
    dueRows = result.rows;
  } else {
    dueRows = (await getDatabase().all(
      `SELECT r.*
       FROM task_reminders r
       INNER JOIN tasks t ON t.id = r.task_id
       WHERE r.status IN ('pending', 'scheduled')
         AND r.trigger_at IS NOT NULL
         AND r.trigger_at <= ?
         AND r.trigger_at >= ?
         AND t.completed = 0`,
      [nowIso, staleBefore],
    )) as ReminderRow[];
  }

  let sent = 0;
  let failed = 0;
  for (const row of dueRows) {
    const task = await fetchTaskById(row.task_id);
    if (!task || task.completed) {
      // An undo may already have populated this task with fresh reminders.
      const query = `UPDATE task_reminders SET status = 'cancelled', updated_at = $1
        WHERE id = $2 AND user_id = $3 AND task_id = $4 AND status IN ('pending', 'scheduled')`;
      const args = [new Date().toISOString(), row.id, row.user_id, row.task_id];
      if (isPostgreSQL()) await getPool().query(query, args);
      else await getDatabase().run(query.replace(/\$\d+/g, '?'), args);
      continue;
    }

    const outcome = await deliverReminder(row, task);
    if (outcome === 'delivered') sent += 1;
    if (outcome === 'failed' || outcome === 'retrying') failed += 1;

    // The ceiling or breaker fired mid-batch: stop instead of walking the rest
    // of the queue and taking a charge for each one.
    if (outcome === 'blocked' || isBreakerTripped()) break;
  }

  return { processed: dueRows.length, sent, failed };
}

let scheduledTask: cron.ScheduledTask | null = null;

export function startReminderScheduler(): cron.ScheduledTask {
  if (scheduledTask) return scheduledTask;

  scheduledTask = cron.schedule('* * * * *', () => {
    processDueReminders()
      .then(({ processed, sent, failed }) => {
        if (processed > 0) {
          console.log(
            `[reminderService] Processed ${processed} reminder(s), sent ${sent}, failed ${failed}.`,
          );
        }
      })
      .catch((error) => {
        console.error('[reminderService] Scheduler run failed:', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  });

  return scheduledTask;
}

/** Accept drafts from the web UI (TaskReminderDraft[]). */
export function parseReminderDraftList(drafts: TaskReminderDraft[]): CreateTaskReminderInput[] {
  return parseReminderDrafts(drafts);
}
