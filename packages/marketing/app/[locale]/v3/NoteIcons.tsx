/* The two icons the app draws itself for a note's tabs (Phosphor has no such
   glyphs): the same paths as `SummaryIcon` and `NoteIcon` in `packages/web`. */

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/** Text lines and a sparkle: the summary written by AI. */
export function SummaryIcon() {
  return (
    <svg viewBox="0 0 256 256" width="1em" height="1em" strokeWidth={16} {...stroke} aria-hidden="true">
      <path d="M40,64H216M40,112H136M40,160H96" />
      <path d="M180,96L196,140L240,156L196,172L180,216L164,172L120,156L164,140Z" />
    </svg>
  );
}

/** A page with a folded corner and a wavy line: the person's own notes. */
export function NoteIcon() {
  return (
    <svg viewBox="0 0 16 16" width="1em" height="1em" {...stroke} aria-hidden="true">
      <path d="M3.33333 2H12.6667C13.4033 2 14 2.59667 14 3.33333V11.0667L11.0667 14H3.33333C2.59667 14 2 13.4033 2 12.6667V3.33333C2 2.59667 2.59667 2 3.33333 2Z" />
      <path d="M10.4 13.9999V11.6666C10.4 10.9666 10.9667 10.3999 11.6667 10.3999H14" />
      <path d="M4.66669 7.40007C5.36669 7.40007 5.76669 6.86673 6.03335 6.2334C6.30002 6.90007 6.70002 7.40007 7.40002 7.40007C8.10002 7.40007 8.50002 6.86673 8.76669 6.2334C9.03335 6.90007 9.43335 7.40007 10.1334 7.40007C10.8334 7.40007 11.2334 6.86673 11.5 6.2334" />
    </svg>
  );
}
