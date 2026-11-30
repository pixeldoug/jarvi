/**
 * Backend-owned "next question" policy.
 *
 * The task tríade (o quê / quando / como lembrar) is product policy derived
 * from PERSISTED state — not something the model has to remember to ask via
 * `offer_choices`. This module decides the question and its quick replies;
 * `runAgent` emits it (structured on the web, text on WhatsApp) and the
 * sentence gate drops any re-ask by the model.
 *
 * The tríade is a small STATE MACHINE over the task row (`decideNextQuestion`):
 *
 *   due_date missing  → "Quando você pretende fazer isso?"   (or the person skipped: stop)
 *   time missing      → "Qual horário?"                      (or skipped: go on)
 *   reminders = 0     → "Quer que eu te lembre?"             (only if we can deliver one)
 *   otherwise         → nothing to ask
 *
 * Explicit skips ("Ainda não sei", "Sem horário", "Sem lembrete") are persisted
 * on the task (`agent_triad_skips`) so a declined field is never asked again.
 * Two special due_date reasons come from the date guard, not from the state:
 *   - the user named a period without a day       → "Qual dia dessa semana?" + concrete days
 *   - a past day the model proposed was held      → the prazo question again
 *
 * The machine only runs at tríade TRANSITIONS — task creation, an answer to a
 * system question, the onboarding queue — never on arbitrary later edits, so
 * moving an old task's date does not reopen the horário question.
 */

import { t } from '../../../i18n';
import { clockLabel } from './clock';
import { isEnglish, type Locale } from './locale';
import { addDaysToIsoDate, normalizeTaskDueDate, normalizeTaskTime, parseTriadSkips } from './tasks';
import { getDateTimeForTimezone } from './time';
import {
  detectDateExpressions,
  periodNeedingDay,
  questionForPeriod,
  type DateExpression,
} from './dateExpressions';
import type { AgentOperation, AgentPendingQuestion, AgentTriadField, TaskRow } from './types';

// pt-BR copy, kept as exported constants for callers that predate i18n. New
// code builds the localized versions through the functions below.
export const DUE_DATE_QUESTION = 'Quando você pretende fazer isso?';
export const DUE_DATE_CHOICES = ['Hoje', 'Amanhã', 'Esta semana', 'Ainda não sei'];
export const TIME_QUESTION = 'Qual horário?';
/** The web adds its own "Escolher horário" chip (time picker), so the list stays short. */
export const TIME_CHOICES = ['9h', '14h', '18h', 'Sem horário'];
export const REMINDER_QUESTION = 'Quer que eu te lembre no WhatsApp?';
/** Task has a time: offsets are relative to it. */
export const REMINDER_CHOICES_WITH_TIME = ['No horário', '1 hora antes', '1 dia antes', 'Sem lembrete'];
/** Day-only task: a relative reminder would fire at midnight, so these are 9h absolutes. */
export const REMINDER_CHOICES_DAY_ONLY = ['No dia (9h)', 'Na véspera (9h)', 'Sem lembrete'];

/** The quick reply that means "don't ask me this again for this task". */
export const SKIP_LABELS: Record<AgentTriadField, string> = {
  due_date: 'Ainda não sei',
  time: 'Sem horário',
  reminders: 'Sem lembrete',
};

/** Stable choice id that means "skip this field" (see `AgentPendingQuestion.choiceIds`). */
export const SKIP_CHOICE_ID = 'skip';

/** Skip label in the locale ("Ainda não sei" / "Not sure yet"). */
export function skipLabel(field: AgentTriadField, locale: Locale = 'pt-BR'): string {
  switch (field) {
    case 'due_date':
      return t(locale, 'agent.questions.choices.dueSkip');
    case 'time':
      return t(locale, 'agent.questions.choices.timeSkip');
    default:
      return t(locale, 'agent.questions.choices.reminderSkip');
  }
}

interface Choice {
  id: string;
  label: string;
}

function withChoices(choices: Choice[]): Pick<AgentPendingQuestion, 'choices' | 'choiceIds'> {
  return { choices: choices.map((c) => c.label), choiceIds: choices.map((c) => c.id) };
}

/** Quick-reply hours offered for the time question (24h "HH:MM"). */
const TIME_CHOICE_CLOCKS = ['09:00', '14:00', '18:00'];

function dueDateChoices(locale: Locale): Choice[] {
  return [
    { id: 'today', label: t(locale, 'agent.questions.choices.today') },
    { id: 'tomorrow', label: t(locale, 'agent.questions.choices.tomorrow') },
    { id: 'this_week', label: t(locale, 'agent.questions.choices.thisWeek') },
    { id: SKIP_CHOICE_ID, label: skipLabel('due_date', locale) },
  ];
}

function timeChoices(locale: Locale): Choice[] {
  return [
    ...TIME_CHOICE_CLOCKS.map((clock) => ({ id: `time:${clock}`, label: clockLabel(clock, locale) })),
    { id: SKIP_CHOICE_ID, label: skipLabel('time', locale) },
  ];
}

function reminderChoices(hasTime: boolean, locale: Locale): Choice[] {
  const nine = clockLabel('09:00', locale);
  return hasTime
    ? [
        { id: 'at_time', label: t(locale, 'agent.questions.choices.atTime') },
        { id: '1h_before', label: t(locale, 'agent.questions.choices.hourBefore') },
        { id: '1d_before', label: t(locale, 'agent.questions.choices.dayBefore') },
        { id: SKIP_CHOICE_ID, label: skipLabel('reminders', locale) },
      ]
    : [
        { id: 'day_of', label: t(locale, 'agent.questions.choices.dayOf', { time: nine }) },
        { id: 'eve', label: t(locale, 'agent.questions.choices.eve', { time: nine }) },
        { id: SKIP_CHOICE_ID, label: skipLabel('reminders', locale) },
      ];
}

const SHORT_WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function weekdayOf(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

/** pt-BR "Ter, 25"; en-US "Tue, Nov 25". */
export function dayChip(isoDate: string, locale: Locale = 'pt-BR'): string {
  if (isEnglish(locale)) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d, 12)));
  }
  const day = Number(isoDate.slice(8, 10));
  return `${SHORT_WEEKDAYS[weekdayOf(isoDate)]}, ${day}`;
}

function lastDayOfMonth(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0, 12)).getUTCDate();
  return `${isoDate.slice(0, 8)}${String(last).padStart(2, '0')}`;
}

/**
 * 2–4 concrete days inside the period the user named, as chips ("Ter, 25").
 * The web adds its own "Escolher data" chip, so the list stays short.
 */
export function concreteDayChoices(
  expression: DateExpression,
  todayIso: string,
  locale: Locale = 'pt-BR',
): string[] {
  return concreteDays(expression, todayIso).map((iso) => dayChip(iso, locale));
}

/** The ISO days behind `concreteDayChoices`. */
function concreteDays(expression: DateExpression, todayIso: string): string[] {
  const tomorrow = addDaysToIsoDate(todayIso, 1);
  const out: string[] = [];
  const push = (iso: string) => {
    if (iso > todayIso && !out.includes(iso)) out.push(iso);
  };

  switch (expression.kind) {
    case 'period_this_week': {
      // Remaining days up to Saturday (Sunday is the week's last day here).
      const daysToSaturday = (6 - weekdayOf(todayIso) + 7) % 7;
      for (let i = 1; i <= daysToSaturday && out.length < 4; i++) push(addDaysToIsoDate(todayIso, i));
      if (out.length === 0) push(tomorrow);
      break;
    }
    case 'period_next_week': {
      const daysToMonday = ((1 - weekdayOf(todayIso) + 7) % 7) || 7;
      const monday = addDaysToIsoDate(todayIso, daysToMonday);
      push(monday);
      push(addDaysToIsoDate(monday, 2));
      push(addDaysToIsoDate(monday, 4));
      break;
    }
    case 'period_this_month': {
      const last = lastDayOfMonth(todayIso);
      for (const offset of [2, 7, 14]) {
        const iso = addDaysToIsoDate(todayIso, offset);
        if (iso <= last) push(iso);
      }
      push(last);
      break;
    }
    default:
      push(tomorrow);
      push(addDaysToIsoDate(todayIso, 2));
      push(addDaysToIsoDate(todayIso, 3));
  }
  return out.slice(0, 4);
}

/** Task the question is about, when known. */
export interface TaskRef {
  id?: string;
  title?: string;
}

function withTask(question: AgentPendingQuestion, task?: TaskRef): AgentPendingQuestion {
  return {
    ...question,
    ...(task?.id ? { taskId: task.id } : {}),
    ...(task?.title ? { taskTitle: task.title } : {}),
  };
}

export function periodQuestion(
  expression: DateExpression,
  timezone: string,
  task?: TaskRef | string,
  locale: Locale = 'pt-BR',
): AgentPendingQuestion {
  const { isoDate: today } = getDateTimeForTimezone(timezone);
  const days = concreteDays(expression, today);
  return withTask(
    {
      field: 'due_date',
      reason: 'period_needs_day',
      expression: expression.text,
      text: questionForPeriod(expression, locale),
      ...withChoices(days.map((iso) => ({ id: `date:${iso}`, label: dayChip(iso, locale) }))),
    },
    typeof task === 'string' ? { id: task } : task,
  );
}

export function dueDateQuestion(
  reason: 'missing_due_date' | 'past_date_held',
  task?: TaskRef | string,
  locale: Locale = 'pt-BR',
): AgentPendingQuestion {
  return withTask(
    { field: 'due_date', reason, text: t(locale, 'agent.questions.dueDate'), ...withChoices(dueDateChoices(locale)) },
    typeof task === 'string' ? { id: task } : task,
  );
}

/**
 * Tríade, passo 2 (QUANDO), second half: the person just told us the day, so
 * the natural next question is the time — asked by the system, with quick
 * replies, instead of the model offering "posso ajudar com horário…".
 */
export function timeQuestion(task?: TaskRef | string, locale: Locale = 'pt-BR'): AgentPendingQuestion {
  return withTask(
    { field: 'time', reason: 'missing_time', text: t(locale, 'agent.questions.time'), ...withChoices(timeChoices(locale)) },
    typeof task === 'string' ? { id: task } : task,
  );
}

/** Tríade, passo 3 (COMO LEMBRAR). The chips depend on whether the task has a time. */
export function reminderQuestion(hasTime: boolean, task?: TaskRef, locale: Locale = 'pt-BR'): AgentPendingQuestion {
  return withTask(
    {
      field: 'reminders',
      reason: 'missing_reminder',
      text: t(locale, 'agent.questions.reminder'),
      ...withChoices(reminderChoices(hasTime, locale)),
    },
    task,
  );
}

// ---------------------------------------------------------------------------
// The state machine
// ---------------------------------------------------------------------------

export interface TriadState {
  taskId?: string;
  taskTitle?: string;
  dueDate: string | null;
  time: string | null;
  remindersCount: number;
  /** Fields the user explicitly declined (see `agent_triad_skips`). */
  skips: string[];
}

export interface TriadPolicy {
  /** Whether a reminder can actually reach the person (verified WhatsApp). */
  canRemind: boolean;
  /**
   * The user's message already names a time the executor did not persist;
   * never guess it and never ask for it in the same turn (the model may still
   * save it). Nothing further is asked either — the tríade is not settled.
   */
  timeNamedButUnsaved?: boolean;
  /** Language of the question and its quick replies (pt-BR when omitted). */
  locale?: Locale;
}

export function triadStateOf(task: TaskRow, remindersCount: number): TriadState {
  return {
    taskId: task.id,
    taskTitle: task.title,
    dueDate: normalizeTaskDueDate(task.due_date),
    time: normalizeTaskTime(task.time),
    remindersCount,
    skips: parseTriadSkips(task.agent_triad_skips),
  };
}

/**
 * Pure: task state → the ONE question to ask next, or null when the tríade is
 * settled (every field filled or explicitly skipped, or nothing applies).
 */
export function decideNextQuestion(state: TriadState, policy: TriadPolicy): AgentPendingQuestion | null {
  const task: TaskRef = { id: state.taskId, title: state.taskTitle };
  const locale = policy.locale ?? 'pt-BR';
  if (!state.dueDate) {
    // Without a day, neither the time nor a reminder makes sense yet.
    return state.skips.includes('due_date') ? null : dueDateQuestion('missing_due_date', task, locale);
  }
  if (!state.time) {
    if (policy.timeNamedButUnsaved) return null;
    if (!state.skips.includes('time')) return timeQuestion(task, locale);
  }
  if (policy.canRemind && state.remindersCount === 0 && !state.skips.includes('reminders')) {
    return reminderQuestion(state.time !== null, task, locale);
  }
  return null;
}

/** True when nothing is left to ask for this task (given the same policy). */
export function isTriadSettled(state: TriadState, policy: TriadPolicy): boolean {
  return decideNextQuestion(state, policy) === null;
}

// A reply that is essentially just the period ("essa semana", "acho que
// semana que vem") — the user answering the prazo question. Longer messages
// use "essa semana" narratively far more often, so they never trigger this.
const BARE_PERIOD_MAX_WORDS = 6;

/**
 * When the user's whole message is a period without a day, the prazo question
 * continues with concrete days — even if the model made no tool call (the
 * prompt forbids `update_task` for periods, so there is no executor hook).
 */
export function bareperiodReply(
  message: string | undefined | null,
  timezone: string,
  locale: Locale = 'pt-BR',
): DateExpression | null {
  if (!message) return null;
  const words = message.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > BARE_PERIOD_MAX_WORDS) return null;
  return periodNeedingDay(detectDateExpressions(message, timezone, { locale }));
}

/** Unique questions in a batch, last one per (field, taskId) wins. */
export function collectQuestions(operations: AgentOperation[]): AgentPendingQuestion[] {
  const byKey = new Map<string, AgentPendingQuestion>();
  for (const op of operations) {
    const q = op.pendingQuestion;
    if (!q) continue;
    byKey.set(`${q.field}:${q.taskId ?? ''}`, q);
  }
  return Array.from(byKey.values());
}
