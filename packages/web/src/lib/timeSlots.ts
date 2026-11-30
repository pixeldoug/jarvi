import type { Locale } from '@jarvi/shared';
import { formatTime, getCurrentLocale } from '../i18n';

/**
 * 30-minute time slots for pickers (matches TaskDatePicker). Values are the
 * stored `HH:mm` strings; show them with `formatTime(slot)` (pt "14:00",
 * en "2:00 PM").
 */
export function generateTimeSlots(startHour = 6, endHour = 23, interval = 30): string[] {
  const slots: string[] = [];
  for (let hour = startHour; hour <= endHour; hour++) {
    for (let minute = 0; minute < 60; minute += interval) {
      if (hour === endHour && minute > 0) break;
      slots.push(`${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`);
    }
  }
  return slots;
}

/** True when the locale shows times on a 12-hour clock (en-US "2:00 PM"). */
export function usesTwelveHourClock(locale: Locale = getCurrentLocale()): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12);
  } catch {
    return false;
  }
}

/**
 * Cleans what the user types in a manual time field. 24-hour locales keep
 * the old behaviour (digits and ":" only, 5 chars); 12-hour locales also
 * accept "am"/"pm" ("3:30 pm").
 */
export function sanitizeTimeInput(value: string, locale: Locale = getCurrentLocale()): string {
  if (usesTwelveHourClock(locale)) {
    return value.replace(/[^\d:apmAPM .]/g, '').slice(0, 8);
  }
  return value.replace(/[^\d:]/g, '').slice(0, 5);
}

/**
 * Reads a typed time into the stored `HH:mm`, or null when it is not a time.
 * Accepts "9:30", "09:30", "14:00" and, in any locale, "3pm", "3:30 PM",
 * "12 am".
 */
export function parseTimeInput(input: string): string | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;

  const clock = value.match(/^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);
  if (clock) return `${clock[1].padStart(2, '0')}:${clock[2]}`;

  const twelve = value.match(/^(\d{1,2})(?::([0-5][0-9]))?\s*([ap])\.?\s*m?\.?$/);
  if (twelve) {
    const rawHours = Number(twelve[1]);
    if (rawHours < 1 || rawHours > 12) return null;
    const minutes = twelve[2] ?? '00';
    const isPm = twelve[3] === 'p';
    const hours = (rawHours % 12) + (isPm ? 12 : 0);
    return `${String(hours).padStart(2, '0')}:${minutes}`;
  }

  return null;
}

/** A stored `HH:mm` as the text a manual time field starts with. */
export function timeInputValue(time: string | null | undefined, locale?: Locale): string {
  if (!time) return '';
  return formatTime(time, 'clock', locale) || time;
}
