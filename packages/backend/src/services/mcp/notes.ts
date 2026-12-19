import { createHash } from 'node:crypto';
import type { Locale } from '../../i18n';
import { markdownToTiptapDoc, type PMDoc, type PMNode } from '../../utils/markdownToTiptapDoc';
import { tiptapDocToMarkdown, tiptapDocToPlainText } from '../../utils/tiptapDoc';
import {
  createNote as insertNote,
  NOTE_BODY_MAX_BYTES,
  NOTE_PREVIEW_MAX_CHARS,
  NOTE_TASK_TEXT_MAX_CHARS,
  NOTE_TASKS_MAX_ITEMS,
  NOTE_TITLE_MAX_CHARS,
  setNotePinned,
} from '../noteService';
import { parseSummaryDoc, summaryStepTexts } from '../noteTasks';
import { reserveQuota } from '../planService';
import * as store from './noteStore';
import { McpTaskError } from './tasks';

const INPUT_LIMIT = 50_000;
const PAGE_SIZE = 12_000;
const BATCH_SIZE = 5;

function cleanTitle(title = '') {
  const value = title.trim();
  if (value.length > NOTE_TITLE_MAX_CHARS) throw new McpTaskError('errors.mcp.noteTitleTooLong');
  return value;
}

// Neither a new note nor a saved snapshot may embed file data in a link.
function checkLinks(node: PMNode) {
  if (node.marks?.some((mark) => mark.type === 'link' && !/^(https?:\/\/|mailto:)/i.test(String(mark.attrs?.href)))) {
    throw new McpTaskError('errors.mcp.noteInvalidContent');
  }
}

function incoming(text: string) {
  if (text.length > INPUT_LIMIT) throw new McpTaskError('errors.mcp.noteTooLong');
  const doc = markdownToTiptapDoc(text);
  visit(doc, checkLinks);
  return doc;
}

function serialize(doc: PMDoc) {
  const content = JSON.stringify(doc);
  if (Buffer.byteLength(content, 'utf8') > NOTE_BODY_MAX_BYTES) throw new McpTaskError('errors.mcp.noteTooLong');
  return content;
}

type StoredDoc = PMDoc & { _attachments?: unknown[] };

function parse(raw: string): StoredDoc {
  if (raw.trim().startsWith('{')) {
    try {
      const doc = JSON.parse(raw);
      if (doc?.type === 'doc' && Array.isArray(doc.content)) return doc;
    } catch {
      // Do not turn broken editor data (possibly with files) into plain text.
    }
    throw new McpTaskError('errors.mcp.noteInvalidContent');
  }
  // Older notes contain literal plain text, not Markdown.
  const lines = raw ? raw.split(/\r?\n/) : [];
  return {
    type: 'doc',
    content: lines.map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })),
  };
}

function visit(node: PMNode, fn: (node: PMNode) => void) {
  fn(node);
  node.content?.forEach((child) => visit(child, fn));
}

// Versions keep the rich document but never copy inline files or attachment
// payloads. A reference is usable on restore only if the same media still exist.
function textSnapshot(raw: string) {
  const { _attachments, ...doc } = parse(raw);
  const media = new Map<string, PMNode>();
  visit(doc, (node) => {
    checkLinks(node);
    if (node.type === 'image' || node.type === 'attachmentRef') {
      const hash = createHash('sha256').update(JSON.stringify(node)).digest('hex');
      const key = media.size + '-' + hash;
      media.set(key, { ...node });
      node.attrs = { fileKey: key };
    }
  });
  return { doc, media, attachments: _attachments };
}

function restoreContent(snapshot: string, current: ReturnType<typeof textSnapshot>) {
  const doc = parse(snapshot);
  const used = new Set<string>();
  visit(doc, (node) => {
    if (node.type !== 'image' && node.type !== 'attachmentRef') return;
    const key = String(node.attrs?.fileKey);
    const original = current.media.get(key);
    if (!original) throw new McpTaskError('errors.mcp.noteConflict');
    Object.assign(node, original);
    used.add(key);
  });
  // A newer inline image must not disappear when restoring an older document.
  if (used.size !== current.media.size) throw new McpTaskError('errors.mcp.noteConflict');
  doc._attachments = current.attachments;
  return serialize(doc);
}

function page(raw: string, offset: number, locale: Locale) {
  const text = tiptapDocToMarkdown(raw, { locale });
  let end = offset + PAGE_SIZE;
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  return { content: text.slice(offset, end), next_offset: end < text.length ? end : null };
}

// Both stores hold UTC timestamps without a zone. SQLite also accepts ISO.
function timestamp(raw: string) {
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : raw.replace(' ', 'T') + 'Z';
  return new Date(zoned).toISOString();
}

type Note = Awaited<ReturnType<typeof store.privateDocument>>;
function metadata(row: Omit<Note, 'summary' | 'summary_brief'>) {
  return {
    id: row.id, title: row.title, category: row.category, note_date: row.note_date,
    pinned: row.pinned_at != null, updated_at: timestamp(row.version),
  };
}

function listText(raw: string): string {
  // The editor converter falls back to raw text for malformed JSON. Do
  // not let a damaged attachment appear in either search results or previews.
  if (raw.trimStart().startsWith('{')) {
    try {
      parse(raw);
    } catch (error) {
      if (error instanceof McpTaskError) return '';
      throw error;
    }
  }
  return tiptapDocToPlainText(raw);
}

export async function listNotes(
  userId: string,
  filters: { query?: string; limit?: number; offset?: number },
  locale: Locale,
) {
  const query = filters.query?.trim().toLocaleLowerCase(locale);
  const limit = Math.max(1, Math.min(filters.limit ?? 20, 50));
  const offset = Math.max(0, filters.offset ?? 0);
  const notes: (ReturnType<typeof metadata> & { preview: string })[] = [];
  // Search visible text only, never serialized TipTap metadata, file data or
  // transcript-derived summaries. Hold a bounded batch even for a full search.
  let skip = query ? offset : 0;
  for (let cursor = query ? 0 : offset; ; cursor += BATCH_SIZE) {
    const batch = await store.noteBatch(userId, cursor, BATCH_SIZE);
    for (const row of batch) {
      const text = listText(row.content);
      if (query && !row.title.toLocaleLowerCase(locale).includes(query)
        && !text.toLocaleLowerCase(locale).includes(query)) continue;
      if (skip > 0) { skip--; continue; }
      if (notes.length === limit) return { notes, next_offset: offset + limit };
      const preview = text.length > NOTE_PREVIEW_MAX_CHARS ? text.slice(0, NOTE_PREVIEW_MAX_CHARS - 1) + '…' : text;
      notes.push({ ...metadata(row), preview });
    }
    if (batch.length < BATCH_SIZE) return { notes, next_offset: null };
  }
}

async function owned(userId: string, noteId: string) {
  const note = await store.privateDocument(userId, noteId);
  if (!note) throw new McpTaskError('errors.mcp.noteNotFound');
  return note;
}

function stepsOf(note: Note) {
  const summary = parseSummaryDoc(note.summary);
  const steps = summary ? summaryStepTexts(summary) : [];
  return steps.flatMap(({ stepId, text }) =>
    stepId && text && text.length <= NOTE_TASK_TEXT_MAX_CHARS ? [{ step_id: stepId, text }] : [],
  );
}

export async function noteSteps(userId: string, noteId: string) {
  return stepsOf(await owned(userId, noteId));
}

export async function readNote(
  userId: string, noteId: string, offset: number, locale: Locale, stepsOffset = 0,
) {
  const note = await owned(userId, noteId);
  const steps = stepsOf(note);
  const end = stepsOffset + NOTE_TASKS_MAX_ITEMS;
  return {
    ...metadata(note),
    ...page(JSON.stringify(textSnapshot(note.content).doc), offset, locale),
    next_steps: steps.slice(stepsOffset, end),
    next_steps_offset: steps.length > end ? end : null,
  };
}

export async function createNote(userId: string, input: { title?: string; content?: string }, _locale: Locale) {
  const title = cleanTitle(input.title);
  const text = input.content ?? '';
  if (!title && !text.trim()) throw new McpTaskError('errors.mcp.noteRequired');
  const content = serialize(incoming(text));
  const hold = await reserveQuota(userId, 'note');
  try {
    if (!hold.check.allowed) throw new McpTaskError('errors.mcp.noteQuota');
    const note = await insertNote(userId, { title, content });
    await hold.commit([note.id]);
    return { id: note.id, title: note.title, updated_at: note.updated_at };
  } finally {
    await hold.release();
  }
}

function checkVersion(note: Note, expected: string) {
  if (timestamp(note.version) !== expected) throw new McpTaskError('errors.mcp.noteConflict');
}

async function save(userId: string, note: Note, before: PMDoc, title: string, content: string) {
  if (note.title === title && note.content === content) throw new McpTaskError('errors.mcp.noteNoChanges');
  const updatedAt = new Date(Math.max(Date.now(), Date.parse(timestamp(note.version)) + 1)).toISOString();
  const result = await store.saveVersionedNote(userId, note, serialize(before), title, content, updatedAt);
  if (!result) throw new McpTaskError('errors.mcp.noteConflict');
  return result;
}

interface Replacement {
  from: string;
  to: string;
}

// Edit a single literal run in place. An ambiguous match or a selection
// crossing rich-text boundaries must not flatten the document.
function replaceText(doc: PMDoc, { from, to }: Replacement) {
  if (!from.trim() || !to.trim()) throw new McpTaskError('errors.mcp.noteAmbiguousText');
  if (from.length > INPUT_LIMIT || to.length > INPUT_LIMIT) throw new McpTaskError('errors.mcp.noteTooLong');
  let matched = false;
  visit(doc, (node) => {
    if (node.type !== 'text' || !node.text) return;
    const index = node.text.indexOf(from);
    if (index < 0) return;
    if (matched || node.text.indexOf(from, index + 1) !== -1) {
      throw new McpTaskError('errors.mcp.noteAmbiguousText');
    }
    matched = true;
    node.text = node.text.replace(from, () => to);
  });
  if (!matched) throw new McpTaskError('errors.mcp.noteAmbiguousText');
}

export async function updateNote(
  userId: string,
  noteId: string,
  input: { title?: string; append?: string; replace?: Replacement; expected_updated_at: string },
  _locale: Locale,
) {
  const note = await owned(userId, noteId);
  checkVersion(note, input.expected_updated_at);
  const title = input.title === undefined ? note.title : cleanTitle(input.title);
  if (input.title !== undefined && !title) throw new McpTaskError('errors.mcp.noteRequired');
  const { doc: before } = textSnapshot(note.content);
  let content = note.content;
  if (input.replace || input.append?.trim()) {
    const doc = parse(note.content);
    if (input.replace) replaceText(doc, input.replace);
    if (input.append?.trim()) doc.content.push(...incoming(input.append).content);
    content = serialize(doc);
  }
  return save(userId, note, before, title, content);
}

export async function pinNote(userId: string, noteId: string, pinned: boolean) {
  if (!(await store.isPrivateNote(userId, noteId))) throw new McpTaskError('errors.mcp.noteNotFound');
  const pinned_at = await setNotePinned(noteId, userId, pinned);
  return { id: noteId, pinned: pinned_at != null, pinned_at };
}

export async function listNoteVersions(userId: string, noteId: string) {
  if (!(await store.isPrivateNote(userId, noteId))) throw new McpTaskError('errors.mcp.noteNotFound');
  return { versions: await store.versions(userId, noteId) };
}

async function getVersion(userId: string, noteId: string, versionId: string) {
  const version = await store.versionById(userId, noteId, versionId);
  if (!version) throw new McpTaskError('errors.mcp.noteVersionNotFound');
  return version;
}

export async function readNoteVersion(
  userId: string, noteId: string, versionId: string, offset: number, locale: Locale,
) {
  const row = await getVersion(userId, noteId, versionId);
  return {
    id: noteId, version_id: versionId, title: row.title, created_at: row.created_at,
    ...page(row.content, offset, locale),
  };
}

export async function restoreNoteVersion(
  userId: string, noteId: string, versionId: string, expectedUpdatedAt: string,
) {
  const note = await owned(userId, noteId);
  checkVersion(note, expectedUpdatedAt);
  const version = await getVersion(userId, noteId, versionId);
  const current = textSnapshot(note.content);
  return save(userId, note, current.doc, version.title, restoreContent(version.content, current));
}
