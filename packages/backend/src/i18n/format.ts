/**
 * Server-side Intl formatting by locale + time zone. Use these instead of
 * `toLocaleString('pt-BR')` or hand-written month/weekday names.
 *
 * pt-BR output matches what the services print today:
 *   formatDate(d, 'pt-BR', tz)            -> "24/04/2026"   (toLocaleDateString('pt-BR'))
 *   formatDayMonth(d, 'pt-BR', tz)        -> "24/04"
 *   formatTime(d, 'pt-BR', tz)            -> "20:15"        (2-digit, 24h)
 *   formatWeekday(d, 'pt-BR', tz)         -> "sexta-feira"
 *   formatDateTime(d, 'pt-BR', tz)        -> "24/04/2026, 20:15"
 *   formatLongDateTime(d, 'pt-BR', tz)    -> "sexta-feira, 24/04/2026, 20:15"
 *   formatList(['a','b','c'], 'pt-BR')    -> "a, b e c"
 *   formatCurrency(2990, 'BRL', 'pt-BR')  -> "R$ 29,90"     (amount in minor units)
 * en-US: "04/24/2026", "04/24", "8:15 PM", "Friday", "04/24/2026, 8:15 PM",
 * "Friday, 04/24/2026, 8:15 PM", "a, b, and c", "$29.90".
 *
 * `timeZone` is an IANA zone (users.timezone). An invalid or missing zone
 * falls back to America/Sao_Paulo, like the services do today.
 */
import { DEFAULT_LOCALE, isLocale, type Locale } from './locale';

export const FALLBACK_TIME_ZONE = 'America/Sao_Paulo';

type DateInput = Date | string | number;

const toLocale = (locale: Locale | string | null | undefined): Locale =>
  isLocale(locale) ? locale : DEFAULT_LOCALE;

/** Valid IANA zone or the fallback. */
export const resolveTimeZone = (timeZone: string | null | undefined): string => {
  if (!timeZone) return FALLBACK_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
};

const toDate = (value: DateInput): Date | null => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const format = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone: string | null | undefined,
  options: Intl.DateTimeFormatOptions,
): string => {
  const date = toDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat(toLocale(locale), {
    ...options,
    timeZone: resolveTimeZone(timeZone),
  }).format(date);
};

/** Numeric date: pt-BR "24/04/2026", en-US "04/24/2026". */
export const formatDate = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
): string => format(value, locale, timeZone, { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Day and month only: pt-BR "24/04", en-US "04/24". */
export const formatDayMonth = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
): string => format(value, locale, timeZone, { day: '2-digit', month: '2-digit' });

/** "24 de abril" / "April 24" (add `year: true` for "24 de abril de 2026" / "April 24, 2026"). */
export const formatLongDate = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
  opts: { year?: boolean; weekday?: boolean } = {},
): string =>
  format(value, locale, timeZone, {
    day: 'numeric',
    month: 'long',
    ...(opts.year ? { year: 'numeric' } : {}),
    ...(opts.weekday ? { weekday: 'long' } : {}),
  });

/** Clock time: pt-BR "20:15" (24h), en-US "8:15 PM". */
export const formatTime = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
): string => {
  const resolved = toLocale(locale);
  return format(
    value,
    resolved,
    timeZone,
    resolved === 'pt-BR'
      ? { hour: '2-digit', minute: '2-digit', hour12: false }
      : { hour: 'numeric', minute: '2-digit', hour12: true },
  );
};

/**
 * A stored "HH:MM" wall-clock string (task due_time, reminder time) in the
 * user's style: pt-BR keeps "09:30", en-US gives "9:30 AM". No time zone math.
 */
export const formatClockString = (
  hhmm: string,
  locale: Locale | string | null | undefined,
): string => {
  const match = /^(\d{1,2}):(\d{2})/.exec(hhmm.trim());
  if (!match) return hhmm;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return hhmm;
  const resolved = toLocale(locale);
  if (resolved === 'pt-BR') return `${String(hours).padStart(2, '0')}:${match[2]}`;
  const date = new Date(Date.UTC(2000, 0, 1, hours, minutes));
  return new Intl.DateTimeFormat(resolved, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'UTC',
  }).format(date);
};

/** Weekday name: pt-BR "sexta-feira", en-US "Friday" (`short`: "sex." / "Fri"). */
export const formatWeekday = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
  style: 'long' | 'short' = 'long',
): string => format(value, locale, timeZone, { weekday: style });

/** Date and time: pt-BR "24/04/2026, 20:15", en-US "04/24/2026, 8:15 PM". */
export const formatDateTime = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
): string => {
  const date = formatDate(value, locale, timeZone);
  const time = formatTime(value, locale, timeZone);
  return date && time ? `${date}, ${time}` : '';
};

/**
 * Weekday + date + time, the AI prompt "now" line:
 * pt-BR "sexta-feira, 24/04/2026, 20:15" (same as the agent's
 * toLocaleString('pt-BR', { weekday: 'long', … })), en-US "Friday, 04/24/2026, 8:15 PM".
 */
export const formatLongDateTime = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
): string => {
  const weekday = formatWeekday(value, locale, timeZone);
  const dateTime = formatDateTime(value, locale, timeZone);
  return weekday && dateTime ? `${weekday}, ${dateTime}` : '';
};

/** Month name: "abril" / "April". */
export const formatMonth = (
  value: DateInput,
  locale: Locale | string | null | undefined,
  timeZone?: string | null,
): string => format(value, locale, timeZone, { month: 'long' });

// Intl.ListFormat is ES2021; this package compiles with lib ES2020, so type it here.
type ListFormatCtor = new (
  locale: string,
  options: { style?: 'long' | 'short' | 'narrow'; type?: 'conjunction' | 'disjunction' | 'unit' },
) => { format(items: Iterable<string>): string };

/** "a, b e c" / "a, b, and c" (`type: 'disjunction'` -> "a, b ou c" / "a, b, or c"). */
export const formatList = (
  items: string[],
  locale: Locale | string | null | undefined,
  type: 'conjunction' | 'disjunction' = 'conjunction',
): string => {
  const ListFormat = (Intl as unknown as { ListFormat?: ListFormatCtor }).ListFormat;
  const resolved = toLocale(locale);
  if (ListFormat) return new ListFormat(resolved, { style: 'long', type }).format(items);
  if (items.length <= 1) return items.join('');
  const joiner =
    type === 'conjunction' ? (resolved === 'pt-BR' ? ' e ' : ', and ') : resolved === 'pt-BR' ? ' ou ' : ', or ';
  return `${items.slice(0, -1).join(', ')}${joiner}${items[items.length - 1]}`;
};

/** Plain number: 1234.5 -> "1.234,5" / "1,234.5". */
export const formatNumber = (
  value: number,
  locale: Locale | string | null | undefined,
  options?: Intl.NumberFormatOptions,
): string => new Intl.NumberFormat(toLocale(locale), options).format(value);

/**
 * Money from Stripe-style minor units: (2990, 'BRL', 'pt-BR') -> "R$ 29,90",
 * (999, 'USD', 'en-US') -> "$9.99". Currency is the price's own currency,
 * never derived from the text locale.
 */
export const formatCurrency = (
  amountMinor: number,
  currency: string,
  locale: Locale | string | null | undefined,
): string => {
  const code = currency.toUpperCase();
  const digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: code })
    .resolvedOptions().maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(toLocale(locale), { style: 'currency', currency: code }).format(
    amountMinor / 10 ** digits,
  );
};
