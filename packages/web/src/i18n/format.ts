/**
 * Dates, times, numbers, money and lists in the active language (Intl).
 *
 * Never write month or weekday names by hand, and never call
 * `toLocaleDateString('pt-BR')`: use these helpers. Each one takes an
 * optional `locale` as its last argument and defaults to the current UI
 * language. In components prefer `useFormat()` (src/i18n/hooks.ts), which
 * re-renders when the language changes.
 *
 * The pt-BR output of every preset is exactly what the app showed before
 * i18n (capitalized months without the trailing period, "14h00", Monday
 * as the first weekday…). `npm run check:format` asserts it.
 */

import { enUS as dateFnsEnUS, ptBR as dateFnsPtBR } from 'date-fns/locale';
import type { Locale as DateFnsLocale } from 'date-fns';
import { localeLanguage, type Locale } from '@jarvi/shared';
import i18n, { getCurrentLocale } from './instance';

export type DateInput = Date | string | number;

/**
 * Named date formats. Examples are for Tue 3 Nov 2026.
 *
 * | preset              | pt-BR                    | en-US             | used for |
 * |---------------------|--------------------------|-------------------|----------|
 * | `dayMonth`          | `3 Nov`                  | `Nov 3`           | task chips, date pills |
 * | `dayMonthLower`     | `3 nov`                  | `Nov 3`           | Overdue Recap |
 * | `dayMonthAuto`      | `3 Nov` / `3 Nov 2025`   | `Nov 3` / `Nov 3, 2025` | year only when not the current one (notes) |
 * | `dayMonthYear`      | `3 Nov 2026`             | `Nov 3, 2026`     | reminders custom date |
 * | `dayMonthShortYear` | `3 Nov, 26`              | `Nov 3, 26`       | attachments |
 * | `dayLongMonth`      | `3 Novembro`             | `November 3`      | recurrence toast, calendar day title |
 * | `longDate`          | `3 de novembro de 2026`  | `November 3, 2026`| billing dates, picked dates |
 * | `numeric`           | `03/11/2026`             | `11/3/2026`       | compact dates, aria-labels |
 * | `monthYear`         | `Novembro 2026`          | `November 2026`   | calendar / week navigator header |
 * | `weekday`           | `Terça`                  | `Tuesday`         | "this week" task dates |
 * | `weekdayFull`       | `terça-feira`            | `Tuesday`         | "Toda terça-feira às 09:00" |
 * | `weekdayShort`      | `Ter`                    | `Tue`             | calendar column heads |
 * | `weekdayDay`        | `Ter, 3`                 | `Tue 3`           | week view day labels |
 */
export type DatePreset =
  | 'dayMonth'
  | 'dayMonthLower'
  | 'dayMonthAuto'
  | 'dayMonthYear'
  | 'dayMonthShortYear'
  | 'dayLongMonth'
  | 'longDate'
  | 'numeric'
  | 'monthYear'
  | 'weekday'
  | 'weekdayFull'
  | 'weekdayShort'
  | 'weekdayDay';

/**
 * Time styles. Examples for 14:05 / 14:00 / 09:00.
 *
 * | style          | pt-BR                     | en-US                       |
 * |----------------|---------------------------|-----------------------------|
 * | `clock`        | `14:05`, `09:00`          | `2:05 PM`, `9:00 AM`        |
 * | `hours`        | `14h05`, `14h00`          | `2:05 PM`, `2:00 PM`        |
 * | `hoursCompact` | `14h05`, `14h`            | `2:05 PM`, `2 PM`           |
 */
export type TimeStyle = 'clock' | 'hours' | 'hoursCompact';

/** 0 = Sunday, 1 = Monday (date-fns `weekStartsOn`). */
export type WeekStartsOn = 0 | 1;

export type WeekdayStyle = 'short' | 'long' | 'full' | 'narrow';
export type MonthStyle = 'short' | 'long';

// ── Internals ───────────────────────────────────────────────────────────────

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function dateTimeFormat(locale: Locale, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

function resolve(locale?: Locale): Locale {
  return locale ?? getCurrentLocale();
}

function isPortuguese(locale: Locale): boolean {
  return localeLanguage(locale) === 'pt';
}

function capitalize(value: string, locale: Locale): string {
  return value.replace(/^./u, (char) => char.toLocaleUpperCase(locale));
}

/**
 * `Date` from a Date, a timestamp or a string. A bare `YYYY-MM-DD` is read
 * as a local day (not UTC midnight), like `parseDateString` in lib/utils.
 * Returns null when the value is not a valid date.
 */
export function toDate(value: DateInput): Date | null {
  let date: Date;
  if (value instanceof Date) {
    date = new Date(value.getTime());
  } else if (typeof value === 'string') {
    const dayOnly = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    date = dayOnly
      ? new Date(Number(dayOnly[1]), Number(dayOnly[2]) - 1, Number(dayOnly[3]))
      : new Date(value);
  } else {
    date = new Date(value);
  }
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Nov" / pt "Nov" (period removed, capitalized, as the app always showed). */
function shortMonth(date: Date, locale: Locale): string {
  const raw = dateTimeFormat(locale, { month: 'short' }).format(date);
  return isPortuguese(locale) ? capitalize(raw.replace('.', ''), locale) : raw;
}

/** "November" / pt "Novembro". */
function longMonth(date: Date, locale: Locale): string {
  return capitalize(dateTimeFormat(locale, { month: 'long' }).format(date), locale);
}

/** Weekday names in pt drop "-feira" for `long` ("Terça") as the app did. */
function weekdayName(date: Date, style: WeekdayStyle, locale: Locale, timeZone?: string): string {
  const tz = timeZone ? { timeZone } : {};
  if (style === 'narrow') return dateTimeFormat(locale, { weekday: 'narrow', ...tz }).format(date);
  if (style === 'short') {
    const raw = dateTimeFormat(locale, { weekday: 'short', ...tz }).format(date);
    return isPortuguese(locale) ? capitalize(raw.replace('.', ''), locale) : raw;
  }
  const full = dateTimeFormat(locale, { weekday: 'long', ...tz }).format(date);
  if (style === 'full') return full;
  return isPortuguese(locale) ? capitalize(full.replace(/-feira$/u, ''), locale) : full;
}

const PRESETS: Record<DatePreset, (date: Date, locale: Locale) => string> = {
  dayMonth: (date, locale) =>
    isPortuguese(locale)
      ? `${date.getDate()} ${shortMonth(date, locale)}`
      : dateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date),
  dayMonthLower: (date, locale) =>
    isPortuguese(locale)
      ? `${date.getDate()} ${shortMonth(date, locale).toLocaleLowerCase(locale)}`
      : dateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date),
  dayMonthAuto: (date, locale) =>
    date.getFullYear() === new Date().getFullYear()
      ? PRESETS.dayMonth(date, locale)
      : PRESETS.dayMonthYear(date, locale),
  dayMonthYear: (date, locale) =>
    isPortuguese(locale)
      ? `${date.getDate()} ${shortMonth(date, locale)} ${date.getFullYear()}`
      : dateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' }).format(date),
  dayMonthShortYear: (date, locale) =>
    isPortuguese(locale)
      ? `${date.getDate()} ${shortMonth(date, locale)}, ${String(date.getFullYear()).slice(-2)}`
      : dateTimeFormat(locale, { month: 'short', day: 'numeric', year: '2-digit' }).format(date),
  dayLongMonth: (date, locale) =>
    isPortuguese(locale)
      ? `${date.getDate()} ${longMonth(date, locale)}`
      : dateTimeFormat(locale, { month: 'long', day: 'numeric' }).format(date),
  longDate: (date, locale) =>
    dateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(date),
  numeric: (date, locale) => dateTimeFormat(locale, {}).format(date),
  monthYear: (date, locale) =>
    isPortuguese(locale)
      ? `${longMonth(date, locale)} ${date.getFullYear()}`
      : dateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(date),
  weekday: (date, locale) => weekdayName(date, 'long', locale),
  weekdayFull: (date, locale) => weekdayName(date, 'full', locale),
  weekdayShort: (date, locale) => weekdayName(date, 'short', locale),
  weekdayDay: (date, locale) =>
    isPortuguese(locale)
      ? `${weekdayName(date, 'short', locale)}, ${date.getDate()}`
      : `${weekdayName(date, 'short', locale)} ${date.getDate()}`,
};

// ── Dates ───────────────────────────────────────────────────────────────────

/**
 * A date as a named preset (see `DatePreset`) or raw Intl options.
 * Invalid input returns ''.
 *
 *   formatDate('2026-11-03')                    // pt "3 Nov"      en "Nov 3"
 *   formatDate(date, 'longDate')                // pt "3 de novembro de 2026"
 *   formatDate(date, { month: 'long' })         // pt "novembro"   en "November"
 */
export function formatDate(
  value: DateInput,
  format: DatePreset | Intl.DateTimeFormatOptions = 'dayMonth',
  locale?: Locale,
): string {
  const date = toDate(value);
  if (!date) return '';
  const lng = resolve(locale);
  return typeof format === 'string' ? PRESETS[format](date, lng) : dateTimeFormat(lng, format).format(date);
}

function parseClock(value: string): { hours: number; minutes: number } | null {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

/**
 * A time of day. Accepts a Date, an ISO string or a bare `HH:mm` (`HH:mm:ss`)
 * as stored on tasks. Invalid input returns ''.
 *
 *   formatTime('14:00')                  // pt "14:00"   en "2:00 PM"
 *   formatTime('14:00', 'hours')         // pt "14h00"   en "2:00 PM"
 *   formatTime('14:00', 'hoursCompact')  // pt "14h"     en "2 PM"
 */
export function formatTime(value: DateInput, style: TimeStyle = 'clock', locale?: Locale): string {
  const lng = resolve(locale);
  let hours: number;
  let minutes: number;
  const clock =
    typeof value === 'string' && !/\d{4}-\d{2}-\d{2}/.test(value) ? parseClock(value) : null;
  if (clock) {
    ({ hours, minutes } = clock);
  } else {
    const date = toDate(value);
    if (!date) return '';
    hours = date.getHours();
    minutes = date.getMinutes();
  }

  const mm = String(minutes).padStart(2, '0');
  if (isPortuguese(lng)) {
    if (style === 'clock') return `${String(hours).padStart(2, '0')}:${mm}`;
    if (style === 'hoursCompact' && minutes === 0) return `${hours}h`;
    return `${hours}h${mm}`;
  }

  const reference = new Date(2000, 0, 1, hours, minutes);
  if (style === 'hoursCompact' && minutes === 0) {
    return dateTimeFormat(lng, { hour: 'numeric' }).format(reference);
  }
  return dateTimeFormat(lng, { hour: 'numeric', minute: '2-digit' }).format(reference);
}

function startOfDay(date: Date): number {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

function dayDiff(date: Date, now: Date): number {
  return Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
}

export interface RelativeDayOptions {
  /** Preset used when the day has no word. Default `dayMonth`. */
  fallback?: DatePreset;
  /** Which words to use. Default `['today', 'tomorrow']` (what the app shows today). */
  words?: ReadonlyArray<'yesterday' | 'today' | 'tomorrow'>;
  /** Lowercase the word ("hoje", "amanhã") for use mid-sentence. */
  lowercase?: boolean;
  now?: Date;
}

/**
 * "Hoje" / "Amanhã" (optionally "Ontem"), else the fallback preset.
 *
 *   formatRelativeDay(today)                          // pt "Hoje"   en "Today"
 *   formatRelativeDay(nextFriday)                     // pt "7 Nov"  en "Nov 7"
 *   formatRelativeDay(d, { fallback: 'dayMonthYear' })// pt "7 Nov 2026"
 *   formatRelativeDay(d, { lowercase: true })         // pt "amanhã" en "tomorrow"
 */
export function formatRelativeDay(value: DateInput, options: RelativeDayOptions = {}, locale?: Locale): string {
  const date = toDate(value);
  if (!date) return '';
  const lng = resolve(locale);
  const { fallback = 'dayMonth', words = ['today', 'tomorrow'], lowercase = false, now = new Date() } = options;
  const diff = dayDiff(date, now);
  const word =
    diff === 0 && words.includes('today')
      ? i18n.t('time.today', { lng })
      : diff === 1 && words.includes('tomorrow')
        ? i18n.t('time.tomorrow', { lng })
        : diff === -1 && words.includes('yesterday')
          ? i18n.t('time.yesterday', { lng })
          : null;
  if (word) return lowercase ? word.toLocaleLowerCase(lng) : word;
  return PRESETS[fallback](date, lng);
}

/**
 * "agora mesmo", "há 5 minutos", "ontem", "em 3 dias", else "em 19 Out"
 * (`dayMonthAuto`). en-US: "just now", "5 minutes ago", "yesterday",
 * "in 3 days", "on Oct 19".
 */
export function formatRelativeTime(value: DateInput, options: { now?: Date | number } = {}, locale?: Locale): string {
  const date = toDate(value);
  if (!date) return '';
  const lng = resolve(locale);
  const now = options.now === undefined ? new Date() : new Date(options.now);
  const diffSeconds = Math.round((date.getTime() - now.getTime()) / 1000);
  if (Math.abs(diffSeconds) < 45) return i18n.t('time.justNow', { lng });

  const rtf = new Intl.RelativeTimeFormat(lng, { numeric: 'auto' });
  const diffMinutes = Math.round(diffSeconds / 60);
  if (Math.abs(diffMinutes) < 60) return rtf.format(diffMinutes, 'minute');
  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 24) return rtf.format(diffHours, 'hour');
  const diffDays = dayDiff(date, now);
  if (Math.abs(diffDays) < 7) return rtf.format(diffDays, 'day');
  return i18n.t('time.onDate', { lng, date: PRESETS.dayMonthAuto(date, lng) });
}

// ── Lists, numbers, money ───────────────────────────────────────────────────

// Intl.ListFormat is ES2021; tsconfig's lib is ES2020, so type it here.
type ListFormatConstructor = new (
  locale: string,
  options: { type: 'conjunction' | 'disjunction' | 'unit'; style: 'long' | 'short' | 'narrow' },
) => { format(items: Iterable<string>): string };

/**
 *   formatList(['A', 'B', 'C'])                 // pt "A, B e C"   en "A, B, and C"
 *   formatList(['A', 'B'], 'disjunction')       // pt "A ou B"     en "A or B"
 */
export function formatList(
  items: readonly string[],
  type: 'conjunction' | 'disjunction' | 'unit' = 'conjunction',
  locale?: Locale,
): string {
  const ListFormat = (Intl as unknown as { ListFormat?: ListFormatConstructor }).ListFormat;
  if (!ListFormat) return items.join(', ');
  return new ListFormat(resolve(locale), { type, style: 'long' }).format(items);
}

/**
 *   formatNumber(1234.5)                        // pt "1.234,5"    en "1,234.5"
 *   formatNumber(0.25, { style: 'percent' })    // pt "25%"        en "25%"
 */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale?: Locale): string {
  return new Intl.NumberFormat(resolve(locale), options).format(value);
}

/**
 * Money from an amount in minor units (cents), as Stripe sends it. The
 * currency comes from the data (Stripe `price.currency`), never from the
 * UI language.
 *
 *   formatCurrency(2990, 'BRL')                 // pt "R$ 29,90"   en "R$29.90"
 *   formatCurrency(999, 'usd')                  // pt "US$ 9,99"   en "$9.99"
 */
export function formatCurrency(
  amountInMinorUnits: number,
  currency: string,
  options?: Omit<Intl.NumberFormatOptions, 'style' | 'currency'>,
  locale?: Locale,
): string {
  const formatter = new Intl.NumberFormat(resolve(locale), {
    ...options,
    style: 'currency',
    currency: currency.toUpperCase(),
  });
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase() })
    .resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(amountInMinorUnits / 10 ** digits);
}

// ── Calendars ───────────────────────────────────────────────────────────────

/** First day of the week: pt-BR Monday (as the app always did), en-US Sunday. */
export function getWeekStartsOn(locale?: Locale): WeekStartsOn {
  return resolve(locale) === 'en-US' ? 0 : 1;
}

// 1 Jan 2023 was a Sunday; noon UTC avoids DST edges.
const REFERENCE_SUNDAY_UTC = Date.UTC(2023, 0, 1, 12);

/**
 * The 7 weekday names, starting at `weekStartsOn` (default: the locale's).
 *
 *   weekdayNames('short')   // pt ['Seg','Ter','Qua','Qui','Sex','Sáb','Dom']   en ['Sun','Mon',…]
 *   weekdayNames('long')    // pt ['Segunda',…,'Domingo']                        en ['Sunday',…]
 *   weekdayNames('full')    // pt ['segunda-feira',…,'domingo']                  en ['Sunday',…]
 *   weekdayNames('short', 0)// pt ['Dom','Seg',…]
 */
export function weekdayNames(
  style: WeekdayStyle = 'short',
  weekStartsOn?: number,
  locale?: Locale,
): string[] {
  const lng = resolve(locale);
  const start = weekStartsOn ?? getWeekStartsOn(lng);
  return Array.from({ length: 7 }, (_, index) => {
    const day = (start + index) % 7;
    return weekdayName(new Date(REFERENCE_SUNDAY_UTC + day * 86_400_000), style, lng, 'UTC');
  });
}

/**
 * The 12 month names.
 *
 *   monthNames('long')   // pt ['Janeiro',…]  en ['January',…]
 *   monthNames('short')  // pt ['Jan','Fev',…] en ['Jan','Feb',…]
 */
export function monthNames(style: MonthStyle = 'long', locale?: Locale): string[] {
  const lng = resolve(locale);
  return Array.from({ length: 12 }, (_, month) => {
    const date = new Date(2023, month, 15);
    return style === 'long' ? longMonth(date, lng) : shortMonth(date, lng);
  });
}

/** date-fns v2 locale for `format(…, { locale })`, `startOfWeek(…, { locale })`. */
export function getDateFnsLocale(locale?: Locale): DateFnsLocale {
  return resolve(locale) === 'en-US' ? dateFnsEnUS : dateFnsPtBR;
}

/** Locale-aware uppercase, e.g. for the first letter of a task title. */
export function toLocaleUpper(value: string, locale?: Locale): string {
  return value.toLocaleUpperCase(resolve(locale));
}

/** `localeCompare` in the UI language, for sorting user-visible names. */
export function compareText(a: string, b: string, locale?: Locale): number {
  return a.localeCompare(b, resolve(locale));
}
