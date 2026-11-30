/**
 * Backend interpretation of the user's reply to a SYSTEM question.
 *
 * When the client echoes the question the person is answering (the web sends
 * the choice artifact of the last assistant message as `pendingQuestion`), a
 * short reply can be resolved here — deterministically, with no model call:
 *
 *   "Amanhã" / "Ter, 25" / "8 de setembro de 2026"   → due_date value
 *   "9h" / "às 14:30" / "meio-dia"                    → time value
 *   "1 hora antes" / "Na véspera (9h)"                → a reminder
 *   "Ainda não sei" / "Sem horário" / "Sem lembrete"  → skip that field
 *   "ok" / "sim" / "pode ser"                         → bare acknowledgement
 *
 * Anything longer or richer ("amanhã, e anota que é com a Dra. Ana") returns
 * null and goes to the model as before — the fast path never swallows
 * context the person wanted saved. `runAgent` applies the resolved answer
 * through the same executors the model would use.
 */

import { t } from '../../../i18n';
import type { CreateTaskReminderInput } from '../../../types/reminder';
import { ENGLISH_CLOCK_TOKEN_REGEX, clockLabel, extractClockTime } from './clock';
import { detectDateExpressions, type DateExpression } from './dateExpressions';
import type { Locale } from './locale';
import { SKIP_CHOICE_ID, SKIP_LABELS, skipLabel } from './nextQuestion';
import { addDaysToIsoDate } from './tasks';
import { getDateTimeForTimezone } from './time';
import type { AgentPendingQuestionRef, AgentTriadField } from './types';

export type PendingAnswer =
  | { kind: 'due_date'; value: string; expression: DateExpression | null }
  | { kind: 'time'; value: string }
  | { kind: 'reminder'; input: CreateTaskReminderInput; label: string }
  | { kind: 'skip'; field: AgentTriadField }
  | { kind: 'ack' };

// A reply this long is a sentence, not a quick answer — the model reads it.
const MAX_ANSWER_WORDS = 6;

const ACK_RE =
  /^(?:ok(?:ay|ey)?|sim|pode(?:\s+ser)?|isso|t[áa]\s*bom|t[áa]|beleza|blz|claro|vamos|bora|certo|combinado|perfeito|show|fechado|pode\s+ser\s+sim|s|ss|uhum|aham)[.!\s]*$/i;

// English bare acknowledgements ("yes", "sure", "sounds good").
const ACK_RE_EN =
  /^(?:y|yes|yeah|yep|yup|sure|alright|all\s+right|fine|cool|great|perfect|got\s+it|sounds\s+good|ok\s+sure|yes\s+please|go\s+ahead|let['’]?s\s+go|k|kk)[.!\s]*$/i;

// "k" / "kk" is an English "ok" but Brazilian laughter: outside en-US the
// model reads it, as before English acknowledgements were recognised.
const PT_LAUGHTER_RE = /^k+[.!\s]*$/i;

const FILLER_WORDS = new Set([
  'acho', 'que', 'pode', 'ser', 'talvez', 'vou', 'fazer', 'faço', 'faco', 'deixa', 'pra', 'para',
  'no', 'na', 'em', 'o', 'a', 'de', 'dia', 'então', 'entao', 'melhor', 'fica', 'bom', 'ok', 'sim',
  'às', 'as', 'ao', 'hoje', 'mesmo', 'aí', 'ai', 'só', 'so', 'lá', 'la',
  // English
  'i', 'think', 'maybe', 'probably', 'guess', 'lets', "let's", 'do', 'it', 'on', 'the', 'at', 'by',
  'then', 'that', 'works', 'is', 'fine', 'yes', 'sure', 'please', 'how', 'about', 'make', 'for',
]);

/** Words that may surround a time in a bare time answer ("3pm in the afternoon"). */
const TIME_FILLER_WORDS = new Set(['da', 'manhã', 'tarde', 'noite', 'in', 'morning', 'afternoon', 'evening', 'night']);

const MONTHS: Record<string, number> = {
  janeiro: 1, fevereiro: 2, março: 3, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};

const EN_MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};

const SHORT_WEEKDAYS: Record<string, number> = {
  dom: 0, seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, sab: 6, sáb: 6,
};

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Everything in `message` except `matched` must be filler for a bare answer. */
function isBareAnswer(message: string, matched: string): boolean {
  const rest = message.toLowerCase().replace(matched.toLowerCase(), ' ');
  const tokens = rest.replace(/[.,!?;:()]/g, ' ').split(/\s+/).filter(Boolean);
  return tokens.every((t) => FILLER_WORDS.has(t));
}

function isoFromParts(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day, 12));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

function weekdayOf(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}

/** "Ter, 25" (a chip from `concreteDayChoices`) → the next such day from today. */
function parseDayChip(message: string, todayIso: string): string | null {
  const m = /^([a-zá]{3}),?\s+(\d{1,2})$/i.exec(message.trim());
  if (!m) return null;
  const weekday = SHORT_WEEKDAYS[m[1].toLowerCase()];
  const day = Number(m[2]);
  if (weekday === undefined || !day) return null;
  // Search the next ~2 months for a matching (weekday, day-of-month).
  for (let i = 0; i < 62; i++) {
    const iso = addDaysToIsoDate(todayIso, i);
    if (Number(iso.slice(8, 10)) === day && weekdayOf(iso) === weekday) return iso;
  }
  return null;
}

/** "8 de setembro de 2026" / "8 de setembro" (web date picker output). */
function parseLongDate(message: string, todayIso: string): string | null {
  const m = /^(\d{1,2})\s+de\s+([a-zç]+)(?:\s+de\s+(\d{4}))?$/i.exec(message.trim());
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (!month) return null;
  const day = Number(m[1]);
  const year = m[3] ? Number(m[3]) : Number(todayIso.slice(0, 4));
  const iso = isoFromParts(year, month, day);
  if (!iso) return null;
  // No year given and the day already passed → the person means next year.
  return !m[3] && iso < todayIso ? isoFromParts(year + 1, month, day) : iso;
}

/**
 * English long dates and day chips: "Tue, Nov 4", "November 4", "Nov 4, 2026",
 * "Tuesday, November 4, 2026" (web date picker / chip output in en-US).
 */
function parseEnglishLongDate(message: string, todayIso: string): string | null {
  const m = /^(?:[a-z]+\.?,?\s+)?([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i.exec(message.trim());
  if (!m) return null;
  const month = EN_MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  const day = Number(m[2]);
  const year = m[3] ? Number(m[3]) : Number(todayIso.slice(0, 4));
  const iso = isoFromParts(year, month, day);
  if (!iso) return null;
  return !m[3] && iso < todayIso ? isoFromParts(year + 1, month, day) : iso;
}

/** "YYYY-MM-DD" typed or produced by a client. */
function parseIsoDate(message: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(message.trim());
  return m ? isoFromParts(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

function matchesSkip(message: string, field: AgentTriadField): boolean {
  const text = message.toLowerCase().replace(/[.!]/g, '').trim();
  if (text === SKIP_CHOICE_ID) return true;
  // The label in either language (old Portuguese chips still resolve).
  if (text === SKIP_LABELS[field].toLowerCase() || text === skipLabel(field, 'en-US').toLowerCase()) return true;
  switch (field) {
    case 'due_date':
      return (
        /^(ainda\s+)?n[ãa]o\s+sei(\s+ainda)?$/.test(text) ||
        /^sem\s+(prazo|data)$/.test(text) ||
        /^(?:i['’]?m\s+)?not\s+sure(?:\s+yet)?$/.test(text) ||
        /^(?:i\s+)?(?:don['’]?t|do\s+not)\s+know(?:\s+yet)?$/.test(text) ||
        /^(?:idk|no\s+idea|not\s+yet|no\s+(?:due\s+)?date|no\s+deadline)$/.test(text)
      );
    case 'time':
      return (
        /^(sem|n[ãa]o\s+tem|n[ãa]o\s+precisa\s+de)\s+hor[aá]rio$/.test(text) ||
        text === 'sem hora' ||
        /^(?:no|without\s+a?)\s*(?:set\s+|specific\s+)?time$/.test(text) ||
        /^any\s*time$/.test(text)
      );
    case 'reminders':
      return (
        /^(sem|n[ãa]o\s+(quero|precisa|precisa\s+de)|ainda\s+n[ãa]o\s+quero)\s+lembrete$/.test(text) ||
        /^n[ãa]o\s+precisa$/.test(text) ||
        /^n[ãa]o(\s+quero)?$/.test(text) ||
        /^(?:no|nope|no\s+thanks?|no\s+thank\s+you|no\s+need|not\s+needed|no\s+reminders?|don['’]?t\s+remind\s+me)$/.test(text)
      );
    default:
      return false;
  }
}

/** A stable choice id sent back by a client (`date:YYYY-MM-DD`, `today`, `tomorrow`). */
function dueDateFromChoiceId(message: string, todayIso: string): string | null {
  const text = message.trim().toLowerCase();
  const m = /^date:(\d{4}-\d{2}-\d{2})$/.exec(text);
  if (m) return parseIsoDate(m[1]);
  if (text === 'today') return todayIso;
  if (text === 'tomorrow') return addDaysToIsoDate(todayIso, 1);
  return null;
}

function dueDateAnswer(message: string, timezone: string, locale: Locale): PendingAnswer | null {
  const { isoDate: today } = getDateTimeForTimezone(timezone);
  const direct =
    dueDateFromChoiceId(message, today) ??
    parseIsoDate(message) ??
    parseLongDate(message, today) ??
    parseEnglishLongDate(message, today) ??
    parseDayChip(message, today);
  if (direct) return { kind: 'due_date', value: direct, expression: null };

  const expressions = detectDateExpressions(message, timezone, { locale }).filter((e) => e.kind !== 'yesterday');
  if (expressions.length !== 1) return null;
  const only = expressions[0];
  if (!only.resolved) return null; // a period: the bare-period flow narrows it
  if (only.ambiguousNext) return null; // "next Wednesday" on a Tuesday: the model decides
  if (!isBareAnswer(message, only.text)) return null;
  return { kind: 'due_date', value: only.resolved, expression: only };
}

function timeAnswer(message: string): PendingAnswer | null {
  // A stable choice id ("time:14:00").
  const id = /^time:(\d{2}:\d{2})$/i.exec(message.trim());
  if (id) return { kind: 'time', value: id[1] };
  const time = extractClockTime(message);
  if (!time) return null;
  // The message must be essentially just the time ("9h", "às 14:30", "14h30 então", "3pm").
  const stripped = message
    .toLowerCase()
    .replace(ENGLISH_CLOCK_TOKEN_REGEX, ' ')
    .replace(/\d{1,2}\s*(?::|h)\s*(?:\d{2})?(?:\s*min)?/i, ' ')
    .replace(/meio[\s-]?dia|meia[\s-]?noite/, ' ')
    .replace(/[.,!?;:()]/g, ' ');
  const tokens = stripped.split(/\s+/).filter(Boolean);
  if (!tokens.every((tok) => FILLER_WORDS.has(tok) || TIME_FILLER_WORDS.has(tok))) {
    return null;
  }
  return { kind: 'time', value: time };
}

export interface ReminderAnswerContext {
  dueDate: string;
  time: string | null;
}

function reminderAnswer(message: string, ctx: ReminderAnswerContext, locale: Locale): PendingAnswer | null {
  const text = message.toLowerCase().replace(/[.!]/g, '').trim();
  const channel = 'whatsapp' as const;
  const nine = clockLabel('09:00', locale);
  const relative = (amount: number, unit: 'minutes' | 'hours' | 'days', label: string): PendingAnswer => ({
    kind: 'reminder',
    input: { channel, type: 'relative', offset: { amount, unit, direction: 'before' } },
    label,
  });
  const absoluteAt = (isoDate: string, clock: string, label: string): PendingAnswer => ({
    kind: 'reminder',
    input: { channel, type: 'absolute', scheduledAt: `${isoDate}T${clock}` },
    label,
  });
  const atTime = () => relative(0, 'minutes', t(locale, 'agent.reminderLabels.atTime'));
  const dayOf = () => absoluteAt(ctx.dueDate, '09:00', t(locale, 'agent.reminderLabels.dayOf', { time: nine }));

  // Day-only chips (the task has no time → a relative reminder would fire at midnight).
  if (
    /^no\s+dia(\s*\(9h\))?$/.test(text) ||
    /^de\s+manh[ãa],?\s+no\s+dia$/.test(text) ||
    text === 'day_of' ||
    /^(?:that|the|on\s+the)\s+day(\s*\(9\s*am\))?$/.test(text)
  ) {
    return ctx.time ? atTime() : dayOf();
  }
  if (
    /^na\s+v[ée]spera(\s*\(9h\))?$/.test(text) ||
    /^(um|1)\s+dia\s+antes$/.test(text) ||
    text === 'eve' ||
    text === '1d_before' ||
    /^the\s+day\s+before(\s*\(9\s*am\))?$/.test(text) ||
    /^(?:a|one|1)\s+day\s+before$/.test(text)
  ) {
    return ctx.time
      ? relative(1, 'days', t(locale, 'agent.reminderLabels.dayBefore'))
      : absoluteAt(addDaysToIsoDate(ctx.dueDate, -1), '09:00', t(locale, 'agent.reminderLabels.eve', { time: nine }));
  }
  if (/^(no\s+hor[aá]rio|na\s+hora)$/.test(text) || text === 'at_time' || /^(?:at\s+the\s+time|on\s+time|right\s+on\s+time)$/.test(text)) {
    return ctx.time ? atTime() : dayOf();
  }
  if (text === '1h_before') {
    return ctx.time ? relative(1, 'hours', t(locale, 'agent.questions.choices.hourBefore')) : dayOf();
  }
  // "30 min antes", "2 horas antes", "3 dias antes" / "30 minutes before", "an hour before".
  const m =
    /^(\d{1,3})\s*(min(?:utos?)?|h(?:oras?)?|dias?)\s+antes$/.exec(text) ??
    /^(\d{1,3}|an?|one)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?|days?)\s+before$/.exec(text);
  if (m) {
    const amount = /^\d+$/.test(m[1]) ? Number(m[1]) : 1;
    const unit = m[2].startsWith('min') ? 'minutes' : m[2].startsWith('h') ? 'hours' : 'days';
    if (unit !== 'days' && !ctx.time) {
      // No task time to offset from: anchor on 9h of the due day.
      return dayOf();
    }
    if (unit === 'days' && !ctx.time) {
      return absoluteAt(
        addDaysToIsoDate(ctx.dueDate, -amount),
        '09:00',
        t(locale, 'agent.reminderLabels.daysBeforeAt', { count: amount, time: nine }),
      );
    }
    return relative(amount, unit, t(locale, 'agent.reminderLabels.before', { amount, unit: m[2] }));
  }
  return null;
}

/**
 * Resolve the user's message against the question they are answering.
 * Returns null when the reply needs the model.
 */
export function resolvePendingAnswer(
  message: string | undefined | null,
  pending: AgentPendingQuestionRef | undefined,
  timezone: string,
  reminderCtx?: ReminderAnswerContext,
  locale: Locale = 'pt-BR',
): PendingAnswer | null {
  if (!pending || !message) return null;
  // The journey nudge is not a tríade question (see runAgent's resume path).
  const field = pending.field;
  if (field === 'journey') return null;
  const text = normalize(message);
  if (!text || wordCount(text) > MAX_ANSWER_WORDS) return null;

  if (ACK_RE.test(text) || (ACK_RE_EN.test(text) && !(locale !== 'en-US' && PT_LAUGHTER_RE.test(text)))) {
    return { kind: 'ack' };
  }
  if (matchesSkip(text, field)) return { kind: 'skip', field };

  switch (field) {
    case 'due_date':
      return dueDateAnswer(text, timezone, locale);
    case 'time':
      return timeAnswer(text);
    case 'reminders':
      return reminderCtx ? reminderAnswer(text, reminderCtx, locale) : null;
    default:
      return null;
  }
}
