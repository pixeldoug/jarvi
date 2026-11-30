import { Request, Response } from 'express';
import { planLimitBody, reserveQuota, type UsageHold } from '../services/planService';
import * as noteService from '../services/noteService';
import { isValidStepId } from '../services/noteTasks';
import {
  NOTE_AUDIO_MAX_BYTES,
  NOTE_BODY_MAX_BYTES,
  NOTE_TASK_TEXT_MAX_CHARS,
  NOTE_TASKS_MAX_ITEMS,
  NOTE_TITLE_MAX_CHARS,
  type NoteAccessLevel,
  type NotePatch,
} from '../services/noteService';
import { isSafeAttachmentUrl } from '../utils/attachmentUrl';
import { sendError } from '../i18n/http';
import type { TranslationKey } from '../i18n';

// ---------------------------------------------------------------------------
// Notas — JSON contract in services/noteService.ts (mirrored by the web's
// lib/notesApi.ts). Errors are `{ error: <message in the request language>,
// code: <UPPER_SNAKE code> }` (docs/decisions/0005-i18n.md); the code is the
// former snake_case `error` upper-cased (content_too_large -> CONTENT_TOO_LARGE).
// ---------------------------------------------------------------------------

const NOTE_ERROR_KEYS = {
  not_found: 'errors.notes.notFound',
  forbidden: 'errors.forbidden',
  invalid_title: 'errors.notes.invalidTitle',
  title_too_long: 'errors.notes.titleTooLong',
  invalid_category: 'errors.notes.invalidCategory',
  category_too_long: 'errors.notes.categoryTooLong',
  invalid_note_date: 'errors.notes.invalidNoteDate',
  invalid_content: 'errors.notes.invalidContent',
  content_too_large: 'errors.notes.contentTooLarge',
  invalid_attachment: 'errors.notes.invalidAttachment',
  invalid_summary: 'errors.notes.invalidSummary',
  summary_too_large: 'errors.notes.summaryTooLarge',
  create_failed: 'errors.notes.createFailed',
  no_changes: 'errors.noChanges',
  invalid_segment_id: 'errors.notes.invalidSegmentId',
  invalid_mime_type: 'errors.notes.invalidMimeType',
  invalid_audio: 'errors.notes.invalidAudio',
  audio_too_large: 'errors.notes.audioTooLarge',
  transcription_failed: 'errors.notes.transcriptionFailed',
  summary_failed: 'errors.notes.summaryFailed',
  empty_note: 'errors.notes.emptyNote',
  invalid_items: 'errors.notes.invalidItems',
  invalid_pinned: 'errors.notes.invalidPinned',
  invalid_review: 'errors.notes.invalidReview',
} satisfies Record<string, TranslationKey>;

type NoteErrorCode = keyof typeof NOTE_ERROR_KEYS;

const sendNoteError = (req: Request, res: Response, status: number, code: NoteErrorCode): void =>
  sendError(res, req, status, code.toUpperCase(), NOTE_ERROR_KEYS[code]);

const MAX_NOTE_ID_LENGTH = 64;
/** A base64 string longer than this decodes to more than the audio limit. */
const MAX_AUDIO_BASE64_LENGTH = Math.ceil(NOTE_AUDIO_MAX_BYTES / 3) * 4 + 4;
const MAX_SEGMENT_DURATION_MS = 60 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type FieldError = { status: number; error: NoteErrorCode };

const isTooLarge = (value: string): boolean => Buffer.byteLength(value, 'utf8') > NOTE_BODY_MAX_BYTES;

function validateTitle(value: unknown): FieldError | null {
  if (typeof value !== 'string') return { status: 400, error: 'invalid_title' };
  if (value.length > NOTE_TITLE_MAX_CHARS) return { status: 400, error: 'title_too_long' };
  return null;
}

const NOTE_CATEGORY_MAX_CHARS = 100;

/** A category name (same values as `tasks.category`), or `null` to clear it */
function validateCategory(value: unknown): FieldError | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.trim() === '') return { status: 400, error: 'invalid_category' };
  if (value.trim().length > NOTE_CATEGORY_MAX_CHARS) return { status: 400, error: 'category_too_long' };
  return null;
}

/** A real calendar day as `YYYY-MM-DD`, or `null` to remove the note's date */
function validateNoteDate(value: unknown): FieldError | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { status: 400, error: 'invalid_note_date' };
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return { status: 400, error: 'invalid_note_date' };
  }
  return null;
}

/**
 * Shared notes render `_attachments[].previewData` for every member (iframe
 * src, download link), so refuse anything but the editor's own data/blob URLs.
 */
function hasUnsafeAttachment(value: string): boolean {
  // Always parse: a raw-text pre-check would miss JSON escapes (`\u005fattachments`).
  try {
    const parsed = JSON.parse(value) as { _attachments?: unknown };
    const attachments = parsed && typeof parsed === 'object' ? parsed._attachments : undefined;
    if (attachments === undefined) return false;
    if (!Array.isArray(attachments)) return true;
    return attachments.some(
      (a) => !a || typeof a !== 'object' || !isSafeAttachmentUrl((a as { previewData?: unknown }).previewData),
    );
  } catch {
    return false; // not a TipTap doc (legacy plain text): nothing is rendered as a URL
  }
}

function validateContent(value: unknown): FieldError | null {
  if (typeof value !== 'string') return { status: 400, error: 'invalid_content' };
  if (isTooLarge(value)) return { status: 413, error: 'content_too_large' };
  if (hasUnsafeAttachment(value)) return { status: 400, error: 'invalid_attachment' };
  return null;
}

function validateSummary(value: unknown): FieldError | null {
  if (value === null) return null;
  if (typeof value !== 'string') return { status: 400, error: 'invalid_summary' };
  if (isTooLarge(value)) return { status: 413, error: 'summary_too_large' };
  if (hasUnsafeAttachment(value)) return { status: 400, error: 'invalid_attachment' };
  return null;
}

/** The trimmed text; `null` unless 1..500 chars. */
function readStepText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= NOTE_TASK_TEXT_MAX_CHARS ? trimmed : null;
}

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * `[{ step_id, text, link_task_id? }]` (1..30): every next step names its
 * stable id (`attrs.stepId`); `link_task_id` is a task the user already has,
 * chosen instead of a new one.
 */
function readTaskItems(value: unknown): Array<{ stepId: string; text: string; linkTaskId: string | null }> | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > NOTE_TASKS_MAX_ITEMS) return null;
  const steps: Array<{ stepId: string; text: string; linkTaskId: string | null }> = [];
  for (const item of value) {
    const { text, step_id: stepId, link_task_id: linkTaskId } = (item && typeof item === 'object' ? item : {}) as {
      text?: unknown;
      step_id?: unknown;
      link_task_id?: unknown;
    };
    const trimmed = readStepText(text);
    if (!trimmed || !isValidStepId(stepId)) return null;
    if (linkTaskId != null && (typeof linkTaskId !== 'string' || !TASK_ID_RE.test(linkTaskId))) return null;
    steps.push({ stepId, text: trimmed, linkTaskId: linkTaskId ?? null });
  }
  return steps;
}

/** `[text]` (1..30), the next steps to compare with the user's tasks. */
function readStepTexts(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > NOTE_TASKS_MAX_ITEMS) return null;
  const texts: string[] = [];
  for (const item of value) {
    const text = readStepText(item);
    if (!text) return null;
    texts.push(text);
  }
  return texts;
}

const readNoteId = (req: Request): string | null => {
  const id = req.params.id;
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_NOTE_ID_LENGTH ? id : null;
};

/**
 * Resolves the caller's access, answering 404/403 itself. `null` means the
 * response was already sent.
 */
async function requireNoteAccess(
  req: Request,
  res: Response,
  need: 'read' | 'write' | 'owner',
): Promise<{ noteId: string; userId: string; access: NoteAccessLevel } | null> {
  const userId = req.user?.id;
  if (!userId) {
    sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
    return null;
  }
  const noteId = readNoteId(req);
  const access = noteId ? await noteService.getNoteAccess(noteId, userId) : null;
  if (!noteId || !access) {
    sendNoteError(req, res, 404, 'not_found');
    return null;
  }
  const allowed =
    need === 'read' ||
    (need === 'write' && noteService.canWriteNote(access)) ||
    (need === 'owner' && access === 'owner');
  if (!allowed) {
    sendNoteError(req, res, 403, 'forbidden');
    return null;
  }
  return { noteId, userId, access };
}

const telemetryFor = (req: Request) => ({ email: req.user?.email, userId: req.user?.id });

export const getNotes = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    res.json(await noteService.listNotes(userId));
  } catch (error) {
    console.error('Error fetching notes:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const createNote = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { title, content } = (req.body ?? {}) as { title?: unknown; content?: unknown };
    const invalid =
      (title !== undefined ? validateTitle(title) : null) ||
      (content !== undefined ? validateContent(content) : null);
    if (invalid) {
      sendNoteError(req, res, invalid.status, invalid.error);
      return;
    }

    const note = await noteService.createNote(userId, {
      title: title as string | undefined,
      content: content as string | undefined,
    });
    res.status(201).json(note);
  } catch (error) {
    console.error('Error creating note:', error);
    sendNoteError(req, res, 500, 'create_failed');
  }
};

export const getNote = async (req: Request, res: Response): Promise<void> => {
  try {
    const ctx = await requireNoteAccess(req, res, 'read');
    if (!ctx) return;
    const note = await noteService.getNoteDetail(ctx.noteId, ctx.access, ctx.userId);
    if (!note) {
      sendNoteError(req, res, 404, 'not_found');
      return;
    }
    res.json(note);
  } catch (error) {
    console.error('Error fetching note:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const patchNote = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: NotePatch = {};
    let invalid: FieldError | null = null;

    if (body.title !== undefined) {
      invalid = validateTitle(body.title);
      patch.title = body.title as string;
    }
    if (!invalid && body.content !== undefined) {
      invalid = validateContent(body.content);
      patch.content = body.content as string;
    }
    if (!invalid && body.summary !== undefined) {
      invalid = validateSummary(body.summary);
      patch.summary = body.summary as string | null;
    }
    if (!invalid && body.category !== undefined) {
      invalid = validateCategory(body.category);
      patch.category = typeof body.category === 'string' ? body.category.trim() : null;
    }
    if (!invalid && body.note_date !== undefined) {
      invalid = validateNoteDate(body.note_date);
      patch.note_date = body.note_date as string | null;
    }
    if (invalid) {
      sendNoteError(req, res, invalid.status, invalid.error);
      return;
    }
    if (Object.keys(patch).length === 0) {
      sendNoteError(req, res, 400, 'no_changes');
      return;
    }

    // The category is the owner's (their categories, their task filters).
    const ctx = await requireNoteAccess(req, res, patch.category !== undefined ? 'owner' : 'write');
    if (!ctx) return;

    const result = await noteService.updateNote(ctx.noteId, patch);
    if (!result) {
      sendNoteError(req, res, 404, 'not_found');
      return;
    }
    res.json(result);
  } catch (error) {
    console.error('Error updating note:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const deleteNote = async (req: Request, res: Response): Promise<void> => {
  try {
    const ctx = await requireNoteAccess(req, res, 'owner');
    if (!ctx) return;
    await noteService.deleteNote(ctx.noteId);
    res.json({ id: ctx.noteId });
  } catch (error) {
    console.error('Error deleting note:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const createNoteTranscription = async (req: Request, res: Response): Promise<void> => {
  let hold: UsageHold | null = null;
  try {
    const { audio, mimeType, recordedAt, durationMs, segmentId } = (req.body ?? {}) as Record<
      string,
      unknown
    >;

    // Optional client id of the segment: a retried upload reuses it, so the
    // server returns the stored segment instead of appending a duplicate.
    if (segmentId !== undefined && (typeof segmentId !== 'string' || !UUID_PATTERN.test(segmentId))) {
      sendNoteError(req, res, 400, 'invalid_segment_id');
      return;
    }

    if (typeof mimeType !== 'string' || !mimeType.toLowerCase().startsWith('audio/')) {
      sendNoteError(req, res, 400, 'invalid_mime_type');
      return;
    }
    if (typeof audio !== 'string' || audio.length === 0) {
      sendNoteError(req, res, 400, 'invalid_audio');
      return;
    }
    if (audio.length > MAX_AUDIO_BASE64_LENGTH) {
      sendNoteError(req, res, 413, 'audio_too_large');
      return;
    }
    const buffer = Buffer.from(audio, 'base64');
    if (buffer.length === 0) {
      sendNoteError(req, res, 400, 'invalid_audio');
      return;
    }
    if (buffer.length > NOTE_AUDIO_MAX_BYTES) {
      sendNoteError(req, res, 413, 'audio_too_large');
      return;
    }

    const ctx = await requireNoteAccess(req, res, 'write');
    if (!ctx) return;

    // Grátis: a recording counts once, on the note's first transcribed segment.
    const firstSegment = !(await noteService.noteHasTranscript(ctx.noteId));
    if (firstSegment) {
      hold = await reserveQuota(ctx.userId, 'recording');
      if (!hold.check.allowed) {
        res.status(403).json(planLimitBody('recording', hold.check, req.locale));
        return;
      }
    }

    // Wall-clock start of the segment as the browser saw it; never lose the
    // audio over a bad timestamp.
    const parsedRecordedAt = typeof recordedAt === 'string' ? new Date(recordedAt) : null;
    const recordedAtIso =
      parsedRecordedAt && !Number.isNaN(parsedRecordedAt.getTime())
        ? parsedRecordedAt.toISOString()
        : new Date().toISOString();
    const rawDuration = Number(durationMs);
    const duration = Number.isFinite(rawDuration)
      ? Math.min(Math.max(Math.round(rawDuration), 0), MAX_SEGMENT_DURATION_MS)
      : 0;

    let segment: noteService.NoteTranscriptSegment | null;
    try {
      segment = await noteService.transcribeNoteSegment(
        ctx.noteId,
        ctx.userId,
        {
          segmentId: typeof segmentId === 'string' ? segmentId.toLowerCase() : undefined,
          audio: buffer,
          mimeType,
          recordedAt: recordedAtIso,
          durationMs: duration,
          locale: req.locale,
        },
        telemetryFor(req),
      );
    } catch (error) {
      console.error('Note transcription failed:', error);
      sendNoteError(req, res, 502, 'transcription_failed');
      return;
    }

    if (!segment) {
      res.status(200).json({ segment: null });
      return;
    }
    if (hold) await hold.commit([ctx.noteId]);
    res.status(201).json({ segment });
  } catch (error) {
    console.error('Error saving note transcription:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  } finally {
    await hold?.release();
  }
};

export const createNoteSummary = async (req: Request, res: Response): Promise<void> => {
  try {
    const ctx = await requireNoteAccess(req, res, 'write');
    if (!ctx) return;

    let result: Awaited<ReturnType<typeof noteService.generateNoteSummary>>;
    try {
      result = await noteService.generateNoteSummary(ctx.noteId, telemetryFor(req), undefined, req.locale);
    } catch (error) {
      console.error('Note summary failed:', error);
      sendNoteError(req, res, 502, 'summary_failed');
      return;
    }

    if (result === 'empty') {
      sendNoteError(req, res, 422, 'empty_note');
      return;
    }
    if (!result) {
      sendNoteError(req, res, 404, 'not_found');
      return;
    }
    res.json(result);
  } catch (error) {
    console.error('Error generating note summary:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

/** The summary's next steps → tasks of the caller (`201 { tasks }`, same order). */
export const createNoteTasks = async (req: Request, res: Response): Promise<void> => {
  let hold: UsageHold | null = null;
  try {
    const steps = readTaskItems((req.body ?? {}).items);
    if (!steps) {
      sendNoteError(req, res, 400, 'invalid_items');
      return;
    }

    const ctx = await requireNoteAccess(req, res, 'write');
    if (!ctx) return;

    // Grátis: each step that becomes a new task counts (a link to a task the
    // user already has does not).
    const newTasks = steps.filter((step) => !step.linkTaskId).length;
    if (newTasks > 0) {
      hold = await reserveQuota(ctx.userId, 'task', newTasks);
      if (!hold.check.allowed) {
        res.status(403).json(planLimitBody('task', hold.check, req.locale));
        return;
      }
    }

    const tasks = await noteService.createTasksFromNote(ctx.noteId, ctx.userId, steps, req.user?.email ?? '', req.locale);
    if (!tasks) {
      sendNoteError(req, res, 404, 'not_found');
      return;
    }
    const createdIds = tasks.filter((task) => task.status === 'created' && task.id).map((task) => task.id as string);
    if (hold) await hold.commit(createdIds);
    res.status(201).json({ tasks });
  } catch (error) {
    console.error('Error creating tasks from note:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  } finally {
    await hold?.release();
  }
};

/**
 * Open tasks of the caller that may already be these next steps, so
 * "Sincronizar com tarefas" does not repeat them: `{ texts }` → `200 { matches }`.
 */
export const findNoteTaskMatches = async (req: Request, res: Response): Promise<void> => {
  try {
    const texts = readStepTexts((req.body ?? {}).texts);
    if (!texts) {
      res.status(400).json({ error: 'invalid_texts' });
      return;
    }

    const ctx = await requireNoteAccess(req, res, 'write');
    if (!ctx) return;

    const matches = await noteService.findStepTaskMatches(ctx.noteId, ctx.userId, texts, telemetryFor(req));
    res.json({ matches });
  } catch (error) {
    console.error('Error matching note steps with tasks:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/** Pins the note to the top of the caller's list, or unpins it: `{ pinned }` → `200 { pinned_at }`. */
export const pinNote = async (req: Request, res: Response): Promise<void> => {
  try {
    const pinned = (req.body ?? {}).pinned;
    if (typeof pinned !== 'boolean') {
      sendNoteError(req, res, 400, 'invalid_pinned');
      return;
    }
    // Any reader may pin: the pin is theirs.
    const ctx = await requireNoteAccess(req, res, 'read');
    if (!ctx) return;
    const pinnedAt = await noteService.setNotePinned(ctx.noteId, ctx.userId, pinned);
    res.json({ pinned_at: pinnedAt });
  } catch (error) {
    console.error('Error pinning a note:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

/**
 * The user's answer to a next step a regeneration could not tell apart from a
 * step with a task: `{ decision: 'same' | 'distinct' }` → `200 { status, summary }`.
 */
export const reviewNoteStep = async (req: Request, res: Response): Promise<void> => {
  try {
    const stepId = req.params.stepId;
    const decision = (req.body ?? {}).decision;
    if (!isValidStepId(stepId) || (decision !== 'same' && decision !== 'distinct')) {
      sendNoteError(req, res, 400, 'invalid_review');
      return;
    }

    const ctx = await requireNoteAccess(req, res, 'write');
    if (!ctx) return;

    const result = await noteService.resolveStepReview(ctx.noteId, ctx.userId, stepId, decision);
    if (!result) {
      sendNoteError(req, res, 404, 'not_found');
      return;
    }
    res.json(result);
  } catch (error) {
    console.error('Error reviewing a note step:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};
