/**
 * Normalize a time string coming from any source (frontend form, AI tool call,
 * external webhook) before persisting it.
 *
 * Returns `null` when the value is semantically empty so the database stores
 * SQL NULL instead of the literal text "null" / "NULL" / "undefined", which
 * would otherwise leak into the UI as "NULL, 25 Abr".
 */
export function sanitizeTimeString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (trimmed === '') return null;

  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'undefined') return null;

  return trimmed;
}

/**
 * Words/expressions that, when immediately preceding a "13h"/"2h" token, mean a
 * DURATION ("em 2h", "por 3h", "leva 2h") rather than a clock time. Anchored to
 * the end of the substring that sits right before the candidate match.
 * English equivalents ("in 2h", "for 3 h", "takes 2h") sit alongside.
 */
const DURATION_BEFORE =
  /\b(?:em|daqui(?:\s+a)?|h[aá]|faz|por|durante|dentro\s+de|a\s+cada|cada|leva|levou|dura|durou|demora|demorou|atrasad[oa]|atraso\s+de|in|for|within|every|each|takes?|took|lasts?|lasted|late\s+by)\s*$/i;

/**
 * Expressions that, when immediately following the candidate match, mean a
 * DURATION ("2h de duração", "3h de atraso", "2h long", "3h of delay").
 */
const DURATION_AFTER = /^\s*(?:de\s+)?(?:duraç|atras|espera)|^\s*(?:long\b|of\s+(?:delay|wait))/i;

/** "3 hours", "2 hrs": the "h" is the start of an English unit, not a clock "h". */
const ENGLISH_HOUR_UNIT = /^(?:ours?|rs?)\b/i;

/** "am" / "pm" (also "a.m.", "P.M.") right after the number. */
const MERIDIEM = /^\s*([ap])\.?\s?m\b\.?/i;

const SPECIAL_TIMES: Array<[RegExp, string]> = [
  [/\bmeio[\s-]?dia\b/i, '12:00'],
  [/\bmeia[\s-]?noite\b/i, '00:00'],
  [/\bnoon\b/i, '12:00'],
  [/\bmidnight\b/i, '00:00'],
];

const toClock = (hour: number, minute: number): string =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

/** 12-hour clock → 24-hour ("12am" → 0, "12pm" → 12, "3pm" → 15). Null when out of range. */
const fromMeridiem = (hour: number, meridiem: string): number | null => {
  if (hour < 1 || hour > 12) return null;
  const pm = meridiem.toLowerCase() === 'p';
  if (hour === 12) return pm ? 12 : 0;
  return pm ? hour + 12 : hour;
};

/**
 * Deterministic fallback that extracts a clock time from free text. Brazilian
 * notation is the original target; US English 12-hour times are read too.
 * This is a safety net for when the LLM fails to populate the `time` field
 * even though the user clearly stated one (e.g. "Corte de cabelo quarta
 * 13h30" → "13:30", "Haircut Wednesday 1:30pm" → "13:30").
 *
 * Recognizes: `13h30`, `13h`, `9h45`, `13h30min`, `13:30`, `às 14h`,
 * `meio-dia`, `meia-noite`, and `3pm`, `3 PM`, `3:30 p.m.`, `11am`, `noon`,
 * `midnight`. Guards against duration phrases ("em 2h", "por 3h de duração",
 * "in 2h", "takes 3 hours") and out-of-range values (hour > 23, minute > 59).
 *
 * Returns `HH:MM` or `null` when no confident match is found.
 */
export function extractTimeFromText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;

  // Numeric forms first — they are the most explicit signal.
  const candidateRe = /(\d{1,2})\s*(?::|h)\s*(\d{2})?(?:\s*min)?/gi;
  let match: RegExpExecArray | null;
  while ((match = candidateRe.exec(text)) !== null) {
    const usesColon = match[0].includes(':');
    const minStr = match[2];

    // A colon separator without minutes ("13:") is not a valid time; the "h"
    // separator without minutes ("13h") is valid and means top of the hour.
    if (usesColon && minStr === undefined) continue;

    let hour = Number(match[1]);
    const minute = minStr !== undefined ? Number(minStr) : 0;
    if (hour > 23 || minute > 59) continue;

    const after = text.slice(match.index + match[0].length);
    // "3:30 pm": the colon form with a 12-hour suffix is always a clock time
    // ("for 3:30pm" included), so the duration guards don't apply.
    const meridiem = usesColon ? MERIDIEM.exec(after) : null;
    if (meridiem) {
      const converted = fromMeridiem(hour, meridiem[1]);
      if (converted === null) continue;
      hour = converted;
    } else {
      const before = text.slice(Math.max(0, match.index - 24), match.index);
      if (DURATION_BEFORE.test(before)) continue;
      if (DURATION_AFTER.test(after)) continue;
      // "3 hours" / "2 hrs": a duration written in English.
      if (!usesColon && minStr === undefined && ENGLISH_HOUR_UNIT.test(after)) continue;
    }

    return toClock(hour, minute);
  }

  // "3pm", "11 am", "12 p.m." (no minutes). Always a clock time.
  const meridiemRe = /(?<![\p{L}\p{N}:])(\d{1,2})\s*([ap])\.?\s?m\b\.?/giu;
  while ((match = meridiemRe.exec(text)) !== null) {
    const hour = fromMeridiem(Number(match[1]), match[2]);
    if (hour === null) continue;
    return toClock(hour, 0);
  }

  for (const [re, normalized] of SPECIAL_TIMES) {
    if (re.test(text)) return normalized;
  }

  return null;
}
