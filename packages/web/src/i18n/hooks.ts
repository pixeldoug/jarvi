/**
 * React hooks over the i18n instance. Both re-render the component when the
 * language changes (they subscribe through react-i18next).
 */

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_LOCALE, matchLocale, type Locale } from '@jarvi/shared';
import {
  formatCurrency,
  formatDate,
  formatList,
  formatNumber,
  formatRelativeDay,
  formatRelativeTime,
  formatTime,
  getDateFnsLocale,
  getWeekStartsOn,
  monthNames,
  weekdayNames,
  compareText,
  type DateInput,
  type DatePreset,
  type MonthStyle,
  type RelativeDayOptions,
  type TimeStyle,
  type WeekdayStyle,
} from './format';

/** The active language (`'pt-BR' | 'en-US'`). */
export function useLocale(): Locale {
  const { i18n } = useTranslation();
  return matchLocale(i18n.resolvedLanguage ?? i18n.language) ?? DEFAULT_LOCALE;
}

/**
 * The format.ts helpers bound to the active language.
 *
 *   const { formatDate, formatTime, weekdayNames } = useFormat();
 *   formatDate(task.due_date)            // pt "3 Nov"   en "Nov 3"
 *   formatTime(task.due_time)            // pt "14:00"   en "2:00 PM"
 */
export function useFormat() {
  const locale = useLocale();
  return useMemo(
    () => ({
      locale,
      weekStartsOn: getWeekStartsOn(locale),
      dateFnsLocale: getDateFnsLocale(locale),
      formatDate: (value: DateInput, format?: DatePreset | Intl.DateTimeFormatOptions) =>
        formatDate(value, format, locale),
      formatTime: (value: DateInput, style?: TimeStyle) => formatTime(value, style, locale),
      formatRelativeDay: (value: DateInput, options?: RelativeDayOptions) =>
        formatRelativeDay(value, options, locale),
      formatRelativeTime: (value: DateInput, options?: { now?: Date | number }) =>
        formatRelativeTime(value, options, locale),
      formatList: (items: readonly string[], type?: 'conjunction' | 'disjunction' | 'unit') =>
        formatList(items, type, locale),
      formatNumber: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(value, options, locale),
      formatCurrency: (
        amountInMinorUnits: number,
        currency: string,
        options?: Omit<Intl.NumberFormatOptions, 'style' | 'currency'>,
      ) => formatCurrency(amountInMinorUnits, currency, options, locale),
      weekdayNames: (style?: WeekdayStyle, weekStartsOn?: number) => weekdayNames(style, weekStartsOn, locale),
      monthNames: (style?: MonthStyle) => monthNames(style, locale),
      compareText: (a: string, b: string) => compareText(a, b, locale),
    }),
    [locale],
  );
}
