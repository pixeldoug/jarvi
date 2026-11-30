/**
 * Recurrence helpers - Jarvi Web
 *
 * Formatting for the "Frequência" chip (in the UI language) + small
 * conversion helpers shared between ControlBar, TaskDetailsSidebar and
 * FrequencyPicker. Text lives in `src/locales/<locale>/dates.json`.
 */
import {
  RecurrenceConfig,
  RecurrenceType,
  WEEKDAYS_DAYS_OF_WEEK,
  type TimeOfDay,
} from '@jarvi/shared';
import { i18n, weekdayNames } from '../i18n';

type CustomFrequency = 'hourly' | 'daily' | 'weekly' | 'monthly';

const RECURRENCE_TYPES: readonly RecurrenceType[] = [
  'none',
  'hourly',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
  'custom',
];

const TIMES_OF_DAY: readonly TimeOfDay[] = ['morning', 'afternoon', 'evening', 'night'];

/** Object whose values are read at access time, so they follow the UI language. */
function liveRecord<K extends string>(keys: readonly K[], resolve: (key: K) => string): Record<K, string> {
  const record = {} as Record<K, string>;
  for (const key of keys) {
    Object.defineProperty(record, key, { enumerable: true, get: () => resolve(key) });
  }
  return record;
}

/** Short weekday names indexed by `Date.getDay()` (0 = Sunday): pt "Dom", en "Sun". */
export function getWeekdayShortLabels(): string[] {
  return weekdayNames('short', 0);
}

/** Label of a "Repetir" option: pt "Diariamente", en "Daily". */
export function getRepeatOptionLabel(type: RecurrenceType): string {
  return i18n.t(`dates:recurrence.repeat.${type}`);
}

/** Label of a time of day: pt "Manhã", en "Morning". */
export function getTimeOfDayLabel(timeOfDay: TimeOfDay): string {
  return i18n.t(`dates:recurrence.timeOfDay.${timeOfDay}`);
}

/**
 * @deprecated Use `getWeekdayShortLabels()`. Kept for existing imports; each
 * index is read in the current UI language.
 */
export const WEEKDAY_SHORT_PT: string[] = (() => {
  const labels: string[] = [];
  for (let day = 0; day < 7; day++) {
    Object.defineProperty(labels, day, { enumerable: true, get: () => getWeekdayShortLabels()[day] });
  }
  return labels;
})();

/** @deprecated Use `getRepeatOptionLabel(type)`. Values follow the UI language. */
export const REPEAT_OPTION_LABELS_PT: Record<RecurrenceType, string> = liveRecord(
  RECURRENCE_TYPES,
  getRepeatOptionLabel,
);

/** @deprecated Use `getTimeOfDayLabel(timeOfDay)`. Values follow the UI language. */
export const TIME_OF_DAY_LABELS_PT: Record<TimeOfDay, string> = liveRecord(TIMES_OF_DAY, getTimeOfDayLabel);

export function parseRecurrenceConfig(raw: string | null | undefined): RecurrenceConfig | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RecurrenceConfig;
  } catch {
    return null;
  }
}

/**
 * Short summary for the Frequência chip in the UI language (pt "Diariamente",
 * "A cada 2h", "Seg, Qua, Sex", "Todo dia 5", "A cada 2 semanas"; en "Daily",
 * "Every 2 hours", "Mon, Wed, Fri", "Monthly on day 5", "Every 2 weeks"). Returns `null`
 * when there's no active recurrence, so the caller can fall back to the
 * static "Frequência" label.
 */
export function formatFrequencyChip(
  recurrenceType: RecurrenceType | null | undefined,
  recurrenceConfig: RecurrenceConfig | string | null | undefined,
): string | null {
  if (!recurrenceType || recurrenceType === 'none') return null;

  const config =
    typeof recurrenceConfig === 'string' ? parseRecurrenceConfig(recurrenceConfig) : recurrenceConfig;

  switch (recurrenceType) {
    case 'hourly': {
      const everyHours = config?.everyHours ?? 1;
      return everyHours <= 1
        ? getRepeatOptionLabel('hourly')
        : i18n.t('dates:recurrence.chip.everyHours', { hours: everyHours });
    }

    case 'daily':
      return getRepeatOptionLabel('daily');

    case 'weekdays':
      return getRepeatOptionLabel('weekdays');

    case 'weekly': {
      const daysOfWeek = config?.daysOfWeek?.length ? config.daysOfWeek : [];
      if (daysOfWeek.length === 0) return getRepeatOptionLabel('weekly');
      const sorted = [...new Set(daysOfWeek)].sort((a: number, b: number) => a - b);
      const labels = getWeekdayShortLabels();
      return sorted.map((day: number) => labels[day]).join(', ');
    }

    case 'monthly': {
      const monthDay = config?.monthDay;
      return monthDay
        ? i18n.t('dates:recurrence.chip.monthDay', { day: monthDay })
        : getRepeatOptionLabel('monthly');
    }

    case 'custom': {
      const custom = config?.custom;
      if (!custom) return getRepeatOptionLabel('custom');
      const interval = Math.max(1, custom.interval || 1);

      if (interval === 1) {
        // "every 1 <unit>" reads better as the plain label ("Diariamente" etc).
        const plainType = custom.frequency === 'hourly' ? 'hourly' : custom.frequency;
        return formatFrequencyChip(plainType as RecurrenceType, {
          ...config,
          everyHours: 1,
          daysOfWeek: custom.daysOfWeek,
          monthDay: custom.monthDay,
        });
      }

      const frequency = custom.frequency as CustomFrequency;
      return i18n.t(`dates:recurrence.chip.everyInterval.${frequency}`, { count: interval });
    }

    default:
      return null;
  }
}

/**
 * Builds a fresh RecurrenceConfig for a given "Repetir" selection, seeded
 * with sensible defaults derived from `baseDate` (e.g. weekly defaults to
 * the weekday of the base date, monthly to its day-of-month). Always starts
 * from an empty object — callers must NOT merge this with a previous config,
 * so switching between options never leaks unrelated sub-fields (e.g.
 * `daysOfWeek` surviving a Weekly → Daily switch).
 */
export function buildDefaultRecurrenceConfig(
  type: RecurrenceType,
  baseDate: Date,
  previousUntil?: RecurrenceConfig['until'],
): RecurrenceConfig | null {
  const until = previousUntil ?? { type: 'never' as const };

  switch (type) {
    case 'none':
      return null;
    case 'hourly':
      return { everyHours: 1, until };
    case 'daily':
      return { until };
    case 'weekdays':
      return { daysOfWeek: WEEKDAYS_DAYS_OF_WEEK, until };
    case 'weekly':
      return { daysOfWeek: [baseDate.getDay()], until };
    case 'monthly':
      return { monthDay: baseDate.getDate(), until };
    case 'custom':
      return {
        custom: { frequency: 'daily', interval: 1 },
        until,
      };
    default:
      return null;
  }
}
