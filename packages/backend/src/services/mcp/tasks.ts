import { z } from 'zod';
import { getDatabase, getPool, isPostgreSQL } from '../../database';
import { capitalizeTaskTitle } from '../../utils/taskTitle';
import { sanitizeTimeString } from '../../utils/taskTime';
import { generateNextOccurrenceIfRecurring } from '../recurrenceService';
import { cancelPendingRemindersForTask, rescheduleRemindersForTask } from '../reminderService';
import { emitTaskEvent, insertTask, PendingTaskDuplicate } from '../taskInsert';
import { keepTaskDescriptionVersion, withAttachmentsOf } from '../taskDescriptionVersionService';
import { prepareDescriptionForStorage } from '../agent/core/prepareDescriptionForStorage';
import { toModelVisible } from '../agent/core/toolResultForModel';
import {
  getTaskById,
  getUserCategories,
  normalizeTaskDueDate,
  normalizeTaskTime,
  resolveExistingCategoryName,
  searchUserTasks,
} from '../agent/core/tasks';
import type { TaskRow } from '../agent/core/types';
import { DEFAULT_LOCALE, getUserLocale, t, type Locale, type TranslationKey, type TranslationVars } from '../../i18n';
import { releaseUsage } from '../planService';
import { getUserTimezone } from '../noteService';
import { atomic } from '../../database/atomic';

/**
 * A tool input problem the assistant relays to the person. Carries a catalog
 * key; server.ts renders it in the request language with `describe(locale)`.
 * `message` keeps the pt-BR text for logs.
 */
export class McpTaskError extends Error {
  constructor(
    public key: TranslationKey,
    public vars?: TranslationVars,
  ) {
    super(t(DEFAULT_LOCALE, key, vars));
  }

  describe(locale: Locale | string | null | undefined): string {
    return t(locale, this.key, this.vars);
  }
}

export interface TaskInput {
  title?: string;
  description?: string | null;
  priority?: string | null;
  dueDate?: string | null;
  time?: string | null;
  category?: string | null;
}

function notify(userId: string, event: 'task:created' | 'task:changed'): void {
  emitTaskEvent(userId, event, 'mcp');
}

// The Markdown reader falls back to plain text for invalid editor JSON.
// Don't expose a damaged document's previews or discard them during an edit.
function hasDamagedAttachments(raw: string | null | undefined): boolean {
  if (!raw?.trimStart().startsWith('{') || !raw.includes('"_attachments"')) return false;
  try {
    const doc = JSON.parse(raw);
    return doc.type !== 'doc' || !Array.isArray(doc.content) || !Array.isArray(doc._attachments);
  } catch {
    return true;
  }
}

function presentTask(task: TaskRow) {
  const time = task.time instanceof Date ? normalizeTaskTime(task.time) : sanitizeTimeString(task.time);
  return {
    id: task.id,
    title: task.title,
    // The editor document can contain megabytes of base64 file previews.
    description: hasDamagedAttachments(task.description)
      ? null
      : toModelVisible({ description: task.description }).description || null,
    completed: Boolean(task.completed),
    priority: task.priority ?? null,
    category: task.category ?? null,
    due_date: normalizeTaskDueDate(task.due_date),
    time,
    recurrence_type: task.recurrence_type ?? 'none',
  };
}

async function resolveCategory(userId: string, category: string | null | undefined): Promise<string | null> {
  if (category == null || category.trim() === '') return null;
  const categories = await getUserCategories(userId);
  const resolved = resolveExistingCategoryName(category, categories);
  if (!resolved) {
    const names = categories.map((item) => item.name).join(', ');
    throw names
      ? new McpTaskError('errors.mcp.categoryNotFound', { category, names })
      : new McpTaskError('errors.mcp.noCategories');
  }
  return resolved;
}

function cleanPriority(priority: string | null | undefined): string | null {
  if (priority == null || priority === '') return null;
  if (priority === 'low' || priority === 'medium' || priority === 'high') return priority;
  throw new McpTaskError('errors.mcp.invalidPriority');
}

const calendarDate = z.iso.date();
const clockTime = z.iso.time({ precision: -1 });

function cleanTitle(value: string): string {
  const title = capitalizeTaskTitle(value.trim());
  if (!title) throw new McpTaskError('errors.mcp.titleRequired');
  if (title.length > 300) throw new McpTaskError('errors.mcp.titleTooLong');
  return title;
}

export function cleanDueDate(value: string | null | undefined): string | null {
  const date = value?.trim();
  if (!date) return null;
  if (date.startsWith('0000') || !calendarDate.safeParse(date).success) {
    throw new McpTaskError('errors.mcp.invalidDueDate');
  }
  return date;
}

export function cleanTime(value: string | null | undefined): string | null {
  const time = sanitizeTimeString(value);
  if (time && !clockTime.safeParse(time).success) throw new McpTaskError('errors.mcp.invalidTime');
  return time;
}

/** The language determines the words to resolve and the account's zone determines the date. */
async function cleanDescription(userId: string, description: string | null | undefined): Promise<string | null> {
  if (description == null) return null;
  const trimmed = description.trim();
  if (!trimmed) return null;
  if (trimmed.length > 8000) throw new McpTaskError('errors.mcp.descriptionTooLong');
  const [timezone, locale] = await Promise.all([getUserTimezone(userId), getUserLocale(userId)]);
  return prepareDescriptionForStorage(trimmed, timezone, locale);
}

export async function listTasks(
  userId: string,
  filters: {
    query?: string;
    category?: string;
    priority?: string;
    dueFrom?: string;
    dueTo?: string;
    includeCompleted?: boolean;
    limit?: number;
  },
) {
  const tasks = await searchUserTasks(userId, {
    query: filters.query,
    category: filters.category,
    priority: filters.priority,
    dueFrom: cleanDueDate(filters.dueFrom) ?? undefined,
    dueTo: cleanDueDate(filters.dueTo) ?? undefined,
    includeCompleted: filters.includeCompleted,
    limit: filters.limit,
  });
  return tasks.map(presentTask);
}

export async function readTask(userId: string, taskId: string) {
  const task = await getTaskById(taskId, userId);
  if (!task) throw new McpTaskError('errors.mcp.taskNotFound');
  return presentTask(task);
}

export async function listCategories(userId: string) {
  const categories = await getUserCategories(userId);
  return categories.map((category) => ({ id: category.id, name: category.name }));
}

export async function createTask(userId: string, input: TaskInput & { allowDuplicate?: boolean }) {
  const title = cleanTitle(input.title ?? '');
  const priority = cleanPriority(input.priority);
  const dueDate = cleanDueDate(input.dueDate);
  const time = cleanTime(input.time);
  const category = await resolveCategory(userId, input.category);
  const description = await cleanDescription(userId, input.description);
  try {
    const taskId = await insertTask(
      userId,
      { title, description, priority, category, dueDate, time },
      { source: 'mcp', checkPendingDuplicate: !input.allowDuplicate },
    );
    return { ...(await readTask(userId, taskId)), reminder_created: false };
  } catch (error) {
    if (error instanceof PendingTaskDuplicate) throw new McpTaskError('errors.mcp.pendingDuplicate');
    throw error;
  }
}

export async function updateTask(userId: string, taskId: string, input: TaskInput) {
  const existing = await getTaskById(taskId, userId);
  if (!existing) throw new McpTaskError('errors.mcp.taskNotFound');

  // Only JSON null clears a field. Never write a stale copy of an omitted
  // field: the editor or a calendar import could have changed it meanwhile.
  const current = presentTask(existing);
  let description: string | null | undefined;
  if (input.description === null || input.description?.trim()) {
    if (hasDamagedAttachments(existing.description)) throw new McpTaskError('errors.mcp.taskInlineMedia');
    const text = await cleanDescription(userId, input.description);
    if (text !== current.description) {
      // Images and download links can be stored inside editor nodes, outside
      // _attachments. Replacing the whole body would delete those files.
      if (existing.description?.trimStart().startsWith('{') &&
          /"type"\s*:\s*"image"|"href"\s*:\s*"data:/i.test(existing.description)) {
        throw new McpTaskError('errors.mcp.taskInlineMedia');
      }
      description = withAttachmentsOf(text ?? '', existing.description) || null;
    }
  }
  const patch = {
    title: input.title === undefined ? undefined : cleanTitle(input.title),
    priority: input.priority === null ? null : cleanPriority(input.priority) ?? undefined,
    due_date: input.dueDate === null ? null : cleanDueDate(input.dueDate) ?? undefined,
    time: input.time === null ? null : cleanTime(input.time) ?? undefined,
    category: input.category === null ? null : (await resolveCategory(userId, input.category)) ?? undefined,
    description,
  };

  const values: (string | null)[] = [];
  const bind = (value: string | null) => '$' + values.push(value);
  const changes: string[] = [];
  for (const [column, value] of Object.entries(patch)) {
    if (value !== undefined) changes.push(`${column} = ${bind(value)}`);
  }
  if (!changes.length) return current;
  if (patch.time === undefined && typeof existing.time === 'string' && current.time === null) {
    // Clean a legacy "NULL" only if it hasn't since become a real time.
    changes.push(`time = NULLIF(time, ${bind(existing.time)})`);
  }
  changes.push(`updated_at = ${bind(new Date().toISOString())}`);
  const where = `id = ${bind(taskId)} AND user_id = ${bind(userId)}`;
  const sql = `UPDATE tasks SET ${changes.join(', ')} WHERE ${where}`;
  if (description !== undefined) {
    // Only a successful replacement should add or prune history. Keep the
    // previous text before committing, on the very same connection.
    const guarded = `${sql} AND description IS NOT DISTINCT FROM ${bind(existing.description ?? null)}`;
    await atomic(async (write) => {
      if (!(await write(guarded, values))) throw new McpTaskError('errors.mcp.taskConflict');
      await keepTaskDescriptionVersion({
        taskId, userId, previous: existing.description, next: description, source: 'mcp',
      }, write);
    });
  } else {
    const count = isPostgreSQL()
      ? (await getPool().query(sql, values)).rowCount
      : (await getDatabase().run(sql, values)).changes;
    if (!count) throw new McpTaskError('errors.mcp.taskNotFound');
  }

  if ((patch.due_date !== undefined && patch.due_date !== current.due_date) ||
      (patch.time !== undefined && patch.time !== current.time)) {
    await rescheduleRemindersForTask(taskId);
  }
  notify(userId, 'task:changed');
  return readTask(userId, taskId);
}

export async function setTaskCompleted(userId: string, taskId: string, completed: boolean) {
  const existing = await getTaskById(taskId, userId);
  if (!existing) throw new McpTaskError('errors.mcp.taskNotFound');
  const now = new Date().toISOString();
  const flag = completed ? 1 : 0;
  if (isPostgreSQL()) {
    await getPool().query(
      'UPDATE tasks SET completed = $1, updated_at = $2 WHERE id = $3 AND user_id = $4',
      [completed, now, taskId, userId],
    );
  } else {
    await getDatabase().run(
      'UPDATE tasks SET completed = ?, updated_at = ? WHERE id = ? AND user_id = ?',
      [flag, now, taskId, userId],
    );
  }

  let nextOccurrence: string | null = null;
  if (completed && !existing.completed && existing.recurrence_type && existing.recurrence_type !== 'none') {
    const created = await generateNextOccurrenceIfRecurring(taskId);
    nextOccurrence = created?.id ?? null;
  }
  if (completed) await cancelPendingRemindersForTask(taskId);
  else if (existing.completed) await rescheduleRemindersForTask(taskId);
  notify(userId, 'task:changed');
  const task = await readTask(userId, taskId);
  return { ...task, next_occurrence_id: nextOccurrence };
}

export async function removeTask(userId: string, taskId: string) {
  const existing = await getTaskById(taskId, userId);
  if (!existing) throw new McpTaskError('errors.mcp.taskNotFound');
  await cancelPendingRemindersForTask(taskId);
  if (isPostgreSQL()) {
    await getPool().query('DELETE FROM tasks WHERE id = $1 AND user_id = $2', [taskId, userId]);
  } else {
    await getDatabase().run('DELETE FROM tasks WHERE id = ? AND user_id = ?', [taskId, userId]);
  }
  await releaseUsage(['task'], [taskId]);
  notify(userId, 'task:changed');
  return { deleted: true, id: taskId };
}
