/**
 * Text and date helpers for notes. Dates and times follow the UI language
 * (src/i18n/format.ts); each date helper takes an optional `locale`.
 */

import type { Locale } from '@jarvi/shared';
import type { NoteTranscriptSegment } from '../../../lib/notesApi';
// Imported from the modules, not the `src/i18n` barrel: the backend eval
// `eval:notes-next-steps` loads this file under Node, and the barrel also
// installs the fetch wrapper (import.meta.env), which only works in Vite.
import {
  formatDate,
  formatRelativeTime as formatRelativeTimeIntl,
  formatTime,
} from '../../../i18n/format';
import i18n from '../../../i18n/instance';

// ── TipTap doc → plain text ───────────────────────────────────────────────────

interface DocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
}

/** "[imagem]" in copied text, in the UI language (read when the text is built). */
function imagePlaceholder(): string {
  return i18n.t('notes:plainText.image');
}

function inlineText(node: DocNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'image') return imagePlaceholder();
  return (node.content ?? []).map(inlineText).join('');
}

function blockLines(node: DocNode, indent = ''): string[] {
  const children = node.content ?? [];
  switch (node.type) {
    case 'doc':
      return children.flatMap((child) => blockLines(child, indent));
    case 'paragraph':
    case 'heading':
      return [indent + inlineText(node)];
    case 'codeBlock':
      return inlineText(node).split('\n').map((line) => indent + line);
    case 'blockquote':
      return children.flatMap((child) => blockLines(child, `${indent}> `));
    case 'bulletList':
      return children.flatMap((item) => listItemLines(item, `${indent}- `, indent));
    case 'orderedList': {
      const start = typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
      return children.flatMap((item, i) => listItemLines(item, `${indent}${start + i}. `, indent));
    }
    case 'taskList':
      return children.flatMap((item) =>
        listItemLines(item, `${indent}${item.attrs?.checked ? '[x]' : '[ ]'} `, indent),
      );
    case 'horizontalRule':
      return [`${indent}---`];
    case 'image':
      return [`${indent}${imagePlaceholder()}`];
    default:
      return children.length > 0
        ? children.flatMap((child) => blockLines(child, indent))
        : node.text
          ? [indent + node.text]
          : [];
  }
}

function listItemLines(item: DocNode, marker: string, indent: string): string[] {
  const [first, ...rest] = item.content ?? [];
  const firstLines = first ? blockLines(first) : [''];
  const nestedIndent = `${indent}  `;
  return [
    marker + (firstLines[0] ?? ''),
    ...firstLines.slice(1).map((line) => nestedIndent + line),
    ...rest.flatMap((child) => blockLines(child, nestedIndent)),
  ];
}

/** Plain text of a stored TipTap doc string (legacy plain-text rows pass through). */
export function docToPlainText(raw: string | null | undefined): string {
  if (!raw) return '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw.trim();
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as DocNode).type !== 'doc') {
    return typeof parsed === 'string' ? parsed.trim() : raw.trim();
  }
  return blockLines(parsed as DocNode)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Fingerprint of a notes doc's text (every text node, whitespace collapsed;
 * FNV-1a). The server stores it with the summary (`summary_notes_fingerprint`),
 * so a different one means the notes changed since. Same algorithm as
 * notesFingerprint in packages/backend/src/services/noteService.ts — keep them
 * in sync.
 */
export function notesFingerprint(raw: string | null | undefined): string {
  // Inline text joins as is (bold or a link splits it into nodes); blocks and
  // line breaks are spaces. Formatting alone never changes the fingerprint.
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const { type, text, content } = node as { type?: unknown; text?: unknown; content?: unknown };
    if (typeof text === 'string') {
      parts.push(text);
      return;
    }
    if (type === 'hardBreak') parts.push(' ');
    if (Array.isArray(content)) {
      content.forEach(walk);
      parts.push(' ');
    }
  };
  if (raw) {
    try {
      walk(JSON.parse(raw));
    } catch {
      parts.push(raw);
    }
  }
  const text = parts.join('').replace(/\s+/g, ' ').trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length}:${hash.toString(16)}`;
}

export function isDocEmpty(raw: string | null | undefined): boolean {
  return docToPlainText(raw) === '';
}

/** A pasted or dropped file: `_attachments` at the doc root or an inline chip. */
export function docHasAttachments(raw: string | null | undefined): boolean {
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object') return false;
  const attachments = (parsed as { _attachments?: unknown })._attachments;
  if (Array.isArray(attachments) && attachments.length > 0) return true;
  const hasRef = (node: DocNode): boolean =>
    node.type === 'attachmentRef' || (node.content ?? []).some(hasRef);
  return hasRef(parsed as DocNode);
}

export function transcriptToPlainText(segments: NoteTranscriptSegment[]): string {
  return segments
    .filter((segment) => segment.text.trim() !== '')
    .map((segment) => `[${formatClock(segment.recorded_at)}] ${segment.text.trim()}`)
    .join('\n');
}

// ── Dates ─────────────────────────────────────────────────────────────────────

/** Time of day in local time: pt "09:05", en "9:05 AM" */
export function formatClock(iso: string, locale?: Locale): string {
  return formatTime(iso, 'clock', locale);
}

/**
 * pt "19 Out" / en "Oct 19" (with the year when it is not the current one),
 * like task chips. In components, prefer `useFormat().formatDate(d, 'dayMonthAuto')`
 * so the label re-renders when the language changes.
 */
export function formatDateChip(value: string | Date, locale?: Locale): string {
  return formatDate(value, 'dayMonthAuto', locale);
}

function startOfDay(date: Date): number {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The day a note is about: the user-chosen `note_date` (`YYYY-MM-DD`, read as
 * a local day), else the local day it was created. Local midnight.
 */
export function noteDay(note: { note_date: string | null; created_at: string }): Date {
  const match = note.note_date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(startOfDay(new Date(note.created_at)));
}

/** Local day as the API's `note_date` (`YYYY-MM-DD`) */
export function toNoteDateValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type NoteDateGroup = 'upcoming' | 'today' | 'yesterday' | 'week' | 'older';

/** Catalog keys (notes namespace) of the list's day groups, resolved in render */
export const NOTE_DATE_GROUP_LABEL_KEYS = {
  upcoming: 'list.groups.upcoming',
  today: 'list.groups.today',
  yesterday: 'list.groups.yesterday',
  week: 'list.groups.week',
  older: 'list.groups.older',
} as const satisfies Record<NoteDateGroup, string>;

export function noteDateGroup(value: string | Date, now = new Date()): NoteDateGroup {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(value))) / DAY_MS);
  if (days < 0) return 'upcoming';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return 'week';
  return 'older';
}

/**
 * "Gerado {relative}" helper — pt "há 5 minutos", "ontem", "em 19 Out";
 * en "5 minutes ago", "yesterday", "on Oct 19". Same rules as before i18n,
 * now in src/i18n/format.ts.
 */
export function formatRelativeTime(iso: string, now: number = Date.now(), locale?: Locale): string {
  return formatRelativeTimeIntl(iso, { now }, locale);
}
