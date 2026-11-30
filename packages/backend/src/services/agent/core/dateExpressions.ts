/**
 * Deterministic interpretation of the date expressions Jarvi supports, in the
 * user's timezone. One implementation for every surface (general chat, tarefa
 * aberta, WhatsApp) so the rules can't drift between prompts.
 *
 * Two jobs:
 *
 * 1. `detectDateExpressions` — find the expressions the user actually wrote
 *    ("amanhã", "sexta", "em 7 dias", "dia 24", "semana que vem", ...) and
 *    resolve the ones that denote a single day.
 *
 * 2. `reconcileDueDate` — given the model's proposed `due_date` and the user's
 *    message, decide what the backend will persist:
 *      - a PERIOD without a concrete day ("semana que vem") never becomes a
 *        date: the value is held back and the user is asked which day;
 *      - an unambiguous single expression that the model resolved to an
 *        impossible day (wrong weekday, wrong calendar math, timezone slip) is
 *        corrected to the deterministic resolution;
 *      - everything else is left to the model (it has context we don't).
 *
 * The model still does the interpretation; this file only guarantees the
 * result can't contradict what the user said.
 */

import { t } from '../../../i18n';
import { isEnglish, type Locale } from './locale';
import { addDaysToIsoDate } from './tasks';
import { getDateTimeForTimezone } from './time';

export type DateExpressionKind =
  | 'today'
  | 'yesterday'
  | 'tomorrow'
  | 'day_after_tomorrow'
  | 'weekday'
  | 'in_days'
  | 'explicit_day'
  | 'explicit_date'
  | 'period_next_week'
  | 'period_this_week'
  | 'period_this_month'
  | 'period_coming_days';

const PERIOD_KINDS: ReadonlySet<DateExpressionKind> = new Set<DateExpressionKind>([
  'period_next_week',
  'period_this_week',
  'period_this_month',
  'period_coming_days',
]);

export function isPeriodKind(kind: DateExpressionKind): boolean {
  return PERIOD_KINDS.has(kind);
}

export interface DateExpression {
  kind: DateExpressionKind;
  /** The text exactly as the user wrote it. */
  text: string;
  index: number;
  /** YYYY-MM-DD when the expression denotes one day. Undefined for periods. */
  resolved?: string;
  /** 0=domingo … 6=sábado (weekday expressions only). */
  weekday?: number;
  /** "que vem" / "próxima" qualifier on a weekday. */
  nextWeekQualifier?: boolean;
  /**
   * English "next <weekday>" whose plain occurrence is still this week
   * ("next Wednesday" said on a Tuesday): US speakers often mean the one in
   * next week, so a quick-answer path must let the model decide.
   */
  ambiguousNext?: boolean;
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

const WEEKDAY_INDEX: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  terça: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
  sábado: 6,
};

const WEEKDAY_WORDS = 'domingo|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado';

/** 1-based month by name ("março" folded to "marco"). */
const MONTH_INDEX: Record<string, number> = {
  janeiro: 1,
  fevereiro: 2,
  marco: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12,
};

const MONTH_WORDS =
  'janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro';

// English (recognised for every user: the gate must not depend on which
// language the person happened to type in). Outside en-US only the full
// names are read: the abbreviations are Portuguese words or common in
// Portuguese text ("ao mar 2 vezes", "Dec 5 Ltda", "mon amour").
const EN_WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
};

// "sun", "sat" and "wed" are left out on purpose: they are ordinary words
// ("I sat down", "the sun"), never safe as dates without more context.
const EN_WEEKDAY_WORDS =
  'sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tues?|thu(?:rs?)?|fri';
const EN_WEEKDAY_LONG_WORDS = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday';

const EN_MONTH_INDEX: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};

const EN_MONTH_LONG_WORDS =
  'january|february|march|april|may|june|july|august|september|october|november|december';
const EN_MONTH_WORDS = `${EN_MONTH_LONG_WORDS}|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec`;

// Web attachments are appended to the user's turn under this header; their
// contents (PDF text, image descriptions) are not the user's own words and
// must not drive the date guard.
const WEB_ATTACHMENT_BLOCK = '[Arquivos enviados pelo usuário]';

function userAuthoredPortion(message: string): string {
  const idx = message.indexOf(WEB_ATTACHMENT_BLOCK);
  return idx === -1 ? message : message.slice(0, idx);
}

function weekdayOf(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

/** Next date >= `fromIso` whose weekday is `target` (0..6). Same-day counts. */
export function nextOccurrenceOfWeekday(fromIso: string, target: number): string {
  const offset = (target - weekdayOf(fromIso) + 7) % 7;
  return addDaysToIsoDate(fromIso, offset);
}

/** Next date >= `fromIso` whose day-of-month is `day` (clamped to month length). */
function nextOccurrenceOfMonthDay(fromIso: string, day: number): string {
  const [y, m, d] = fromIso.split('-').map(Number);
  const candidate = (year: number, month0: number): string => {
    const daysInMonth = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
    const dd = Math.min(day, daysInMonth);
    const date = new Date(Date.UTC(year, month0, dd));
    return date.toISOString().slice(0, 10);
  };
  if (day >= d) return candidate(y, m - 1);
  return candidate(m === 12 ? y + 1 : y, m === 12 ? 0 : m);
}

function resolveExplicitDate(
  dd: number,
  mm: number,
  yyyy: number | undefined,
  todayIso: string,
): string | null {
  const year = yyyy === undefined ? Number(todayIso.slice(0, 4)) : yyyy < 100 ? 2000 + yyyy : yyyy;
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const date = new Date(Date.UTC(year, mm - 1, dd, 12));
  if (date.getUTCMonth() !== mm - 1) return null;
  let iso = date.toISOString().slice(0, 10);
  // "DD/MM" with no year that already passed this year → the user means next year.
  if (yyyy === undefined && iso < todayIso) {
    iso = new Date(Date.UTC(year + 1, mm - 1, dd, 12)).toISOString().slice(0, 10);
  }
  return iso;
}

interface Matcher {
  kind: DateExpressionKind;
  regex: RegExp;
  build: (m: RegExpExecArray, todayIso: string, locale: Locale) => Partial<DateExpression> | null;
}

function englishMonthDay(
  monthWord: string,
  day: number,
  year: string | undefined,
  today: string,
): Partial<DateExpression> | null {
  const month = EN_MONTH_INDEX[monthWord.toLowerCase().replace('.', '')];
  if (!month || day < 1 || day > 31) return null;
  const resolved = resolveExplicitDate(day, month, year !== undefined ? Number(year) : undefined, today);
  return resolved ? { resolved } : null;
}

/**
 * English expressions, same kinds and semantics as the Portuguese ones.
 * `abbreviations` adds "Mon", "Fri", "Dec 5"... (en-US only, see above).
 */
function ENGLISH_MATCHERS(abbreviations: boolean): Matcher[] {
  const weekdayWords = abbreviations ? EN_WEEKDAY_WORDS : EN_WEEKDAY_LONG_WORDS;
  const monthWords = abbreviations ? EN_MONTH_WORDS : EN_MONTH_LONG_WORDS;
  return [
    {
      kind: 'day_after_tomorrow',
      regex: /\b(?:the\s+)?day\s+after\s+tomorrow\b/gi,
      build: (_m, today) => ({ resolved: addDaysToIsoDate(today, 2) }),
    },
    {
      kind: 'tomorrow',
      regex: /(?<!day\s+after\s)\b(?:tomorrow|tmrw|tmr)\b/gi,
      build: (_m, today) => ({ resolved: addDaysToIsoDate(today, 1) }),
    },
    {
      kind: 'today',
      regex: /\b(?:today|tonight)\b/gi,
      build: (_m, today) => ({ resolved: today }),
    },
    {
      kind: 'yesterday',
      regex: /\b(the\s+day\s+before\s+)?yesterday\b/gi,
      build: (m, today) => ({ resolved: addDaysToIsoDate(today, m[1] ? -2 : -1) }),
    },
    {
      kind: 'period_next_week',
      regex: /(?<!before\s)\b(?:next\s+week|the\s+following\s+week|the\s+week\s+after)\b/gi,
      build: () => ({}),
    },
    {
      kind: 'period_this_week',
      regex: /(?<!before\s)\b(?:this|later\s+this)\s+week\b/gi,
      build: () => ({}),
    },
    {
      kind: 'period_this_month',
      regex:
        /(?<!before\s)\b(?:this\s+month|(?:by\s+|at\s+|before\s+)?(?:the\s+)?end\s+of\s+(?:the|this)\s+month)\b/gi,
      build: () => ({}),
    },
    {
      kind: 'period_coming_days',
      regex: /\b(?:in|over|within)\s+the\s+(?:next|coming)\s+(?:few\s+)?days\b/gi,
      build: () => ({}),
    },
    {
      kind: 'weekday',
      // "last Friday" is narrative about the past, not a date.
      regex: new RegExp(
        `(?:\\b(next|this|on)\\s+)?(?<!last\\s)\\b(${weekdayWords})\\b\\.?(\\s+(?:next\\s+week|of\\s+next\\s+week|after\\s+next))?`,
        'gi',
      ),
      build: (m, today) => {
        const weekday = EN_WEEKDAY_INDEX[m[2].toLowerCase()];
        if (weekday === undefined) return null;
        const prefixNext = (m[1] ?? '').toLowerCase() === 'next';
        const suffix = (m[3] ?? '').trim().toLowerCase();
        const qualifier = prefixNext || Boolean(suffix);
        let resolved = nextOccurrenceOfWeekday(today, weekday);
        if (qualifier && resolved === today) resolved = addDaysToIsoDate(resolved, 7);
        // Monday that starts next week (a Sunday counts as the end of its week).
        const nextMonday = addDaysToIsoDate(today, 7 - ((weekdayOf(today) + 6) % 7));
        let ambiguousNext = false;
        if (suffix) {
          // "Friday next week": that day inside next week (Monday to Sunday);
          // "Thursday after next": one week later still.
          if (resolved < nextMonday) resolved = addDaysToIsoDate(resolved, 7);
          if (suffix.startsWith('after')) resolved = addDaysToIsoDate(resolved, 7);
        } else if (prefixNext && resolved < nextMonday) {
          ambiguousNext = true;
        }
        return {
          resolved,
          weekday,
          nextWeekQualifier: qualifier,
          ...(ambiguousNext ? { ambiguousNext } : {}),
        };
      },
    },
    {
      kind: 'in_days',
      regex: /\b(?:in|within|in\s+the\s+next)\s+(\d{1,3})\s+days?\b|\b(\d{1,3})\s+days?\s+from\s+now\b/gi,
      build: (m, today) => {
        const n = Number(m[1] ?? m[2]);
        if (!Number.isFinite(n) || n < 0 || n > 366) return null;
        return { resolved: addDaysToIsoDate(today, n) };
      },
    },
    {
      // "Nov 4", "November 4th", "November 4, 2026".
      kind: 'explicit_day',
      regex: new RegExp(
        `\\b(${monthWords})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?`,
        'gi',
      ),
      build: (m, today) => englishMonthDay(m[1], Number(m[2]), m[3], today),
    },
    {
      // "4th of November", "the 4th of Nov 2026".
      kind: 'explicit_day',
      regex: new RegExp(
        `\\b(\\d{1,2})(?:st|nd|rd|th)\\s+(?:of\\s+)?(${monthWords})\\b\\.?(?:,?\\s+(\\d{4})\\b)?`,
        'gi',
      ),
      build: (m, today) => englishMonthDay(m[2], Number(m[1]), m[3], today),
    },
    {
      // "on the 24th", "the 24th" (no month): next such day of the month.
      kind: 'explicit_day',
      regex: new RegExp(
        `\\b(?:on\\s+)?the\\s+(\\d{1,2})(?:st|nd|rd|th)\\b(?!\\s+(?:of\\s+)?(?:${EN_MONTH_WORDS})\\b)`,
        'gi',
      ),
      build: (m, today) => {
        const day = Number(m[1]);
        if (day < 1 || day > 31) return null;
        return { resolved: nextOccurrenceOfMonthDay(today, day) };
      },
    },
  ];
}

const PORTUGUESE_MATCHERS: Matcher[] = [
  // JS `\b` is ASCII-only: `amanh[ãa]\b` never matched the accented spelling
  // ("ã" is not a word char, so there is no boundary before the end of the
  // string). These two use a Unicode-aware lookahead instead.
  {
    kind: 'day_after_tomorrow',
    regex: /\bdepois\s+de\s+amanh[ãa](?![\p{L}\p{N}])/giu,
    build: (_m, today) => ({ resolved: addDaysToIsoDate(today, 2) }),
  },
  {
    kind: 'tomorrow',
    // "amanhã" not preceded by "depois de" (handled above).
    regex: /(?<!depois\s+de\s)\bamanh[ãa](?![\p{L}\p{N}])/giu,
    build: (_m, today) => ({ resolved: addDaysToIsoDate(today, 1) }),
  },
  {
    kind: 'today',
    regex: /\bhoje\b/gi,
    build: (_m, today) => ({ resolved: today }),
  },
  {
    // Past days the user names on purpose ("esqueci de pagar ontem"). Never
    // used to override the model; their presence only means a past due_date
    // is the user's choice, not a copied-in official date.
    kind: 'yesterday',
    regex: /\b(ante)?ontem\b/gi,
    build: (m, today) => ({ resolved: addDaysToIsoDate(today, m[1] ? -2 : -1) }),
  },
  {
    kind: 'period_next_week',
    // Standalone period. A weekday right before it ("sexta da semana que vem")
    // is captured by the weekday matcher, which makes the period concrete.
    // "antes da semana que vem" is a deadline BEFORE the period, not the
    // period itself — the model's earlier date is legitimate there.
    regex:
      /(?<!antes\s+d[ae]\s)\b(?:semana\s+que\s+vem|pr[óo]xima\s+semana|semana\s+pr[óo]xima|semana\s+seguinte)\b/gi,
    build: () => ({}),
  },
  {
    // "essa semana", "nessa semana", "ainda esta semana". A weekday next to
    // it ("sexta dessa semana") is caught by the weekday matcher and makes
    // the period concrete. "essa semana foi puxada" is narrative, but it only
    // matters when the model also proposed a date — holding is the safe side.
    kind: 'period_this_week',
    regex:
      /(?<!antes\s+d[ae]\s)\b(?:ess[ae]|est[ae]|ness[ae]|nest[ae])\s+semana\b(?!\s+(?:passad|retrasad))/gi,
    build: () => ({}),
  },
  {
    // "esse mês", "até o fim do mês", "final do mês", "no fim do mês".
    kind: 'period_this_month',
    regex:
      /(?<!antes\s+d[ae]\s)\b(?:(?:ess[ae]|est[ae]|ness[ae]|nest[ae])\s+m[êe]s|(?:at[ée]\s+o\s+|no\s+|pro\s+|para\s+o\s+)?(?:fim|final)\s+d[oe]\s+m[êe]s)\b(?!\s+(?:passad|retrasad))/gi,
    build: () => ({}),
  },
  {
    // "nos próximos dias", "nesses próximos dias", "nos próximos dias úteis".
    kind: 'period_coming_days',
    regex: /\b(?:nos|nesses|nestes|nas)\s+pr[óo]xim[oa]s\s+dias\b/gi,
    build: () => ({}),
  },
  {
    kind: 'weekday',
    // "sexta passada" / "sexta retrasada" is narrative about the past, not a date.
    // The second lookahead keeps "sexta-feira passada" / "sexta feira passada"
    // from matching as a bare "sexta" (backtracking off the optional "-feira").
    regex: new RegExp(
      `(?:\\b(pr[óo]xim[ao])\\s+)?\\b(${WEEKDAY_WORDS})(?!(?:-|\\s+)feira\\s+(?:passad|retrasad))(?:-feira)?\\b(?!\\s+(?:passad|retrasad))(\\s+(?:que\\s+vem|da\\s+semana\\s+que\\s+vem|da\\s+pr[óo]xima\\s+semana|pr[óo]xim[ao]))?`,
      'gi',
    ),
    build: (m, today) => {
      const key = m[2].toLowerCase().replace('ç', 'c').replace('á', 'a');
      const weekday = WEEKDAY_INDEX[key];
      if (weekday === undefined) return null;
      const qualifier = Boolean(m[1] || m[3]);
      let resolved = nextOccurrenceOfWeekday(today, weekday);
      // "sexta que vem" said ON a Friday means next week's Friday, not today.
      if (qualifier && resolved === today) resolved = addDaysToIsoDate(resolved, 7);
      return { resolved, weekday, nextWeekQualifier: qualifier };
    },
  },
  {
    kind: 'in_days',
    regex:
      /\b(?:em\s+at[ée]|em|daqui\s+(?:a\s+)?|dentro\s+de|antes\s+de|at[ée])\s+(\d{1,3})\s+dias?\b/gi,
    build: (m, today) => {
      const n = Number(m[1]);
      if (!Number.isFinite(n) || n < 0 || n > 366) return null;
      return { resolved: addDaysToIsoDate(today, n) };
    },
  },
  {
    kind: 'explicit_date',
    // DD/MM for pt-BR, MM/DD for en-US (the user's own convention).
    regex: /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g,
    build: (m, today, locale) => {
      const [dd, mm] = isEnglish(locale) ? [Number(m[2]), Number(m[1])] : [Number(m[1]), Number(m[2])];
      const resolved = resolveExplicitDate(
        dd,
        mm,
        m[3] !== undefined ? Number(m[3]) : undefined,
        today,
      );
      return resolved ? { resolved } : null;
    },
  },
  {
    kind: 'explicit_day',
    // "dia 24" — but not "dia 24/07" (explicit_date) nor "24 dias" (in_days).
    // "dia 5 de dezembro [de 2027]" names the month (and year): same rules as
    // "05/12[/2027]"; an impossible day ("dia 31 de fevereiro") is no date.
    regex: new RegExp(
      `\\bdia\\s+(\\d{1,2})\\b(?!\\s*\\/)(?:\\s+de\\s+(${MONTH_WORDS})(?![\\p{L}\\p{N}])(?:\\s+de\\s+(\\d{4})(?!\\p{N}))?)?`,
      'giu',
    ),
    build: (m, today) => {
      const day = Number(m[1]);
      if (day < 1 || day > 31) return null;
      if (m[2]) {
        const month = MONTH_INDEX[m[2].toLowerCase().replace('ç', 'c')];
        const resolved = resolveExplicitDate(
          day,
          month,
          m[3] !== undefined ? Number(m[3]) : undefined,
          today,
        );
        return resolved ? { resolved } : null;
      }
      return { resolved: nextOccurrenceOfMonthDay(today, day) };
    },
  },
];

const MATCHERS_BY_LOCALE: Record<Locale, Matcher[]> = {
  'pt-BR': [...PORTUGUESE_MATCHERS, ...ENGLISH_MATCHERS(false)],
  'en-US': [...PORTUGUESE_MATCHERS, ...ENGLISH_MATCHERS(true)],
};

export interface DetectDateOptions {
  /**
   * YYYY-MM-DD the relative expressions resolve against, instead of today in
   * `timezone` (e.g. a note's day: "amanhã" said in that meeting).
   */
  todayIso?: string;
  /**
   * The user's language. Changes how an ambiguous numeric date is read
   * ("04/11" = 4 Nov in pt-BR, Apr 11 in en-US) and whether English
   * abbreviations ("Fri", "Dec 5") count (en-US only); full words are
   * recognised in both languages regardless. Defaults to pt-BR.
   */
  locale?: Locale;
}

/**
 * Find every supported date expression in `message`, in order of appearance.
 * Overlapping matches keep the earliest, longest one.
 */
export function detectDateExpressions(
  message: string | undefined | null,
  timezone: string,
  options: DetectDateOptions = {},
): DateExpression[] {
  if (!message) return [];
  const text = userAuthoredPortion(message);
  const today =
    options.todayIso && /^\d{4}-\d{2}-\d{2}$/.test(options.todayIso)
      ? options.todayIso
      : getDateTimeForTimezone(timezone).isoDate;

  const locale: Locale = options.locale ?? 'pt-BR';
  const found: DateExpression[] = [];
  for (const matcher of MATCHERS_BY_LOCALE[locale] ?? MATCHERS_BY_LOCALE['pt-BR']) {
    matcher.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = matcher.regex.exec(text)) !== null) {
      const extra = matcher.build(m, today, locale);
      if (!extra) continue;
      found.push({ kind: matcher.kind, text: m[0], index: m.index, ...extra });
      if (m[0].length === 0) matcher.regex.lastIndex++;
    }
  }

  // Drop expressions fully contained in an earlier/longer one (e.g. the bare
  // "semana que vem" inside "sexta da semana que vem").
  found.sort((a, b) => a.index - b.index || b.text.length - a.text.length);
  const kept: DateExpression[] = [];
  for (const expr of found) {
    const end = expr.index + expr.text.length;
    const covered = kept.some(
      (k) => expr.index >= k.index && end <= k.index + k.text.length,
    );
    if (!covered) kept.push(expr);
  }
  return kept;
}

export function hasConcreteDay(expressions: DateExpression[]): boolean {
  // "ontem" is narrative ("ontem o médico pediu, marco semana que vem"), never
  // the day the user is picking — it must not silence a period question.
  return expressions.some((e) => !isPeriodKind(e.kind) && e.kind !== 'yesterday');
}

/** The period expression that still needs a day, if any. */
export function periodNeedingDay(expressions: DateExpression[]): DateExpression | null {
  if (hasConcreteDay(expressions)) return null;
  return expressions.find((e) => isPeriodKind(e.kind)) ?? null;
}

// ---------------------------------------------------------------------------
// Reconciliation of the model's due_date with what the user wrote
// ---------------------------------------------------------------------------

export interface DueDateDecision {
  /**
   * - keep_model_value: persist whatever the model proposed (or nothing);
   * - correct: persist `value` instead of the model's proposal;
   * - hold: do NOT persist the model's proposal (create → no due_date;
   *   update → previous due_date stays).
   */
  action: 'keep_model_value' | 'correct' | 'hold';
  value?: string;
  reason?: string;
  expression?: DateExpression;
  /** hold because the proposal is a past day the user never named. */
  pastDate?: boolean;
  /**
   * Present whenever the user named a period that still needs a day, whether
   * or not the model guessed one — the backend asks, the model must not.
   */
  pendingQuestion?: { expression: DateExpression; text: string };
}

export function questionForPeriod(expression: DateExpression, locale: Locale = 'pt-BR'): string {
  const lowered = expression.text.toLowerCase();
  switch (expression.kind) {
    case 'period_this_week':
      return t(locale, 'agent.questions.periodThisWeek');
    case 'period_this_month':
      return t(locale, 'agent.questions.periodThisMonth');
    case 'period_coming_days':
      return t(locale, 'agent.questions.periodComingDays');
    default:
      if (/pr[óo]xima\s+semana|semana\s+pr[óo]xima|seguinte/.test(lowered)) {
        return t(locale, 'agent.questions.periodFollowingWeek');
      }
      return t(locale, 'agent.questions.periodNextWeek');
  }
}

/**
 * Days the model may legitimately pick for a single unambiguous expression.
 * The set deliberately includes "the day before" for future events, because
 * Jarvi's convention is that a task's due_date is when it must be DONE, which
 * for appointments and trips is often the eve.
 */
function allowedDatesFor(expr: DateExpression, todayIso: string): Set<string> | null {
  if (!expr.resolved) return null;
  const allowed = new Set<string>();
  switch (expr.kind) {
    case 'today':
      allowed.add(todayIso);
      return allowed;
    case 'tomorrow':
      allowed.add(todayIso);
      allowed.add(expr.resolved);
      return allowed;
    case 'day_after_tomorrow':
      allowed.add(addDaysToIsoDate(expr.resolved, -1));
      allowed.add(expr.resolved);
      return allowed;
    case 'weekday': {
      // Any matching weekday in the next two weeks (the model may know from
      // history whether "sexta" is this week or next), plus its eve.
      if (expr.weekday === undefined) return null;
      // "Thursday after next" can land past the two-week window.
      allowed.add(expr.resolved);
      allowed.add(addDaysToIsoDate(expr.resolved, -1));
      for (let i = 0; i <= 14; i++) {
        const iso = addDaysToIsoDate(todayIso, i);
        if (weekdayOf(iso) === expr.weekday) {
          allowed.add(iso);
          allowed.add(addDaysToIsoDate(iso, -1));
        }
      }
      return allowed;
    }
    case 'in_days':
    case 'explicit_day':
    case 'explicit_date': {
      // Deadline semantics: anything from today up to the day itself.
      let cursor = todayIso;
      let guard = 0;
      while (cursor <= expr.resolved && guard < 400) {
        allowed.add(cursor);
        cursor = addDaysToIsoDate(cursor, 1);
        guard++;
      }
      return allowed;
    }
    default:
      return null;
  }
}

/**
 * Decide what to do with the model's proposed `due_date` for a create/update.
 *
 * `proposed` is the model's value (already validated as YYYY-MM-DD) or
 * undefined when the model sent none. The user's message is the ONLY signal
 * used here — task descriptions, memory and history are not consulted.
 */
export function reconcileDueDate(
  proposed: string | undefined,
  userMessage: string | undefined | null,
  timezone: string,
  locale: Locale = 'pt-BR',
): DueDateDecision {
  const expressions = detectDateExpressions(userMessage, timezone, { locale });
  if (expressions.length === 0) {
    // 0. A day in the past the user never mentioned is not a deadline — it is
    //    the model copying an official date it just looked up ("prazo do IRPF
    //    era 29/05") into due_date, which would make the task born overdue.
    //    "ontem", "dia 30/05" etc. in the message are expressions and skip this.
    if (proposed && /^\d{4}-\d{2}-\d{2}$/.test(proposed)) {
      const { isoDate: today } = getDateTimeForTimezone(timezone);
      if (proposed < today) {
        return {
          action: 'hold',
          reason: `${proposed} já passou e o usuário não mencionou essa data`,
          pastDate: true,
        };
      }
    }
    return { action: 'keep_model_value' };
  }

  // 1. Period without a concrete day → never guess. The question is pending
  //    even when the model (correctly) left due_date empty.
  const period = periodNeedingDay(expressions);
  if (period) {
    const pendingQuestion = { expression: period, text: questionForPeriod(period, locale) };
    if (proposed === undefined) return { action: 'keep_model_value', pendingQuestion };
    return {
      action: 'hold',
      reason: `"${period.text}" não define um dia; o usuário precisa escolher`,
      expression: period,
      pendingQuestion,
    };
  }

  if (proposed === undefined) return { action: 'keep_model_value' };

  // 2. Exactly ONE expression in the whole message, and an unambiguous one →
  //    the model's date must be consistent with it; otherwise snap to the
  //    deterministic resolution. Multi-clause messages ("amanhã ele responde,
  //    cobro sexta") are left to the model — it has the context.
  if (expressions.length !== 1) return { action: 'keep_model_value' };
  const only = expressions[0];
  // Narrative "hoje" ("hoje falei com o João") is far more common than
  // "hoje" as a deadline, so it is never used to override the model.
  if (only.kind === 'today' || !only.resolved) return { action: 'keep_model_value' };

  const { isoDate: today } = getDateTimeForTimezone(timezone);
  const allowed = allowedDatesFor(only, today);
  if (!allowed || allowed.has(proposed)) return { action: 'keep_model_value' };

  return {
    action: 'correct',
    value: only.resolved,
    reason: `"${only.text}" resolve para ${only.resolved} no fuso ${timezone}; o modelo propôs ${proposed}`,
    expression: only,
  };
}
