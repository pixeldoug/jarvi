/**
 * Clock-time helpers for the agent, in both languages.
 *
 * - `clockLabel` writes a stored "HH:MM" the way a person reads it in chat:
 *   pt-BR "20h" / "7h30" (unchanged), en-US "8pm" / "7:30am".
 * - `extractClockTime` reads a time the person wrote. Brazilian notation
 *   ("13h30", "às 14h", "meio-dia") goes through `extractTimeFromText`
 *   untouched; English 12-hour forms ("3pm", "at 7:30 am", "noon") are
 *   recognised first, so "2:30 pm" never becomes 02:30.
 */
import { extractTimeFromText } from '../../../utils/taskTime';
import { isEnglish, type Locale } from './locale';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** "20:00" → pt-BR "20h" / en-US "8pm"; "07:30" → "7h30" / "7:30am". */
export function clockLabel(time: string, locale: Locale = 'pt-BR'): string {
  const m = time.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return time;
  const hour = Number(m[1]);
  if (!isEnglish(locale)) {
    return m[2] === '00' ? `${hour}h` : `${hour}h${m[2]}`;
  }
  if (hour > 23) return time;
  const suffix = hour < 12 ? 'am' : 'pm';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return m[2] === '00' ? `${h12}${suffix}` : `${h12}:${m[2]}${suffix}`;
}

// "3pm", "3 pm", "3:30pm", "3:30 p.m.", "11 AM".
const AM_PM_REGEX = /(?<![\p{L}\p{N}:])(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?\s*m\.?(?![\p{L}\p{N}])/iu;
const NOON_REGEX = /(?<![\p{L}\p{N}])noon(?![\p{L}\p{N}])/iu;
const MIDNIGHT_REGEX = /(?<![\p{L}\p{N}])midnight(?![\p{L}\p{N}])/iu;

/** English 12-hour time in `text` as "HH:MM", or null. */
export function extractEnglishClockTime(text: string): string | null {
  const m = AM_PM_REGEX.exec(text);
  if (m) {
    const hour = Number(m[1]);
    const minute = m[2] !== undefined ? Number(m[2]) : 0;
    if (hour >= 1 && hour <= 12 && minute <= 59) {
      const isPm = m[3].toLowerCase() === 'p';
      const h24 = isPm ? (hour === 12 ? 12 : hour + 12) : hour === 12 ? 0 : hour;
      return `${pad(h24)}:${pad(minute)}`;
    }
  }
  if (NOON_REGEX.test(text)) return '12:00';
  if (MIDNIGHT_REGEX.test(text)) return '00:00';
  return null;
}

/** The token(s) `extractEnglishClockTime` reads, for "is this message just a time?" checks. */
export const ENGLISH_CLOCK_TOKEN_REGEX =
  /(?<![\p{L}\p{N}:])\d{1,2}(?::[0-5]\d)?\s*[ap]\.?\s*m\.?(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:noon|midnight)(?![\p{L}\p{N}])/giu;

/**
 * A clock time the person wrote, in either language: English 12-hour forms
 * first, then the Brazilian notation (`extractTimeFromText`).
 */
export function extractClockTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return extractEnglishClockTime(value) ?? extractTimeFromText(value);
}
