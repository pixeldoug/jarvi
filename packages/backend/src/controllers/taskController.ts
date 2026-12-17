import { Request, Response } from 'express';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { v4 as uuidv4 } from 'uuid';
import { sanitizeTimeString } from '../utils/taskTime';
import { generateNextOccurrenceIfRecurring } from '../services/recurrenceService';
import {
  cancelPendingRemindersForTask,
  createRemindersForTask,
  parseReminderDrafts,
  rescheduleRemindersForTask,
} from '../services/reminderService';
import { RecurrenceType } from '../types/recurrence';
import { recordTaskCreated } from '../services/taskTelemetry';
import { sendError } from '../i18n/http';
import { isProUser, proRequiredBody, releaseUsage } from '../services/planService';
import { requestCalendarExport } from '../services/googleCalendar/sync';

const VALID_RECURRENCE_TYPES: RecurrenceType[] = [
  'none',
  'hourly',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
  'custom',
];

const sanitizeRecurrenceType = (value: unknown): string => {
  if (typeof value === 'string' && VALID_RECURRENCE_TYPES.includes(value as RecurrenceType)) {
    return value;
  }
  return 'none';
};

const sanitizeRecurrenceUntil = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;
  return trimmed;
};

const sanitizeSortOrder = (value: unknown): number | null | undefined => {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
};

// Both values come back from the same driver (Date in PostgreSQL, string in SQLite)
const sameDueDate = (a: unknown, b: unknown): boolean => {
  if (a == null || b == null) return a == null && b == null;
  if (a === b) return true;
  return new Date(a as string).getTime() === new Date(b as string).getTime();
};

// Sets the manual order (drag and drop) of the user's tasks
const writeSortOrders = async (
  userId: string,
  entries: Array<{ id: string; sortOrder: number | null }>
): Promise<void> => {
  if (entries.length === 0) return;
  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query(
        `UPDATE tasks AS t
         SET sort_order = v.sort_order
         FROM unnest($1::text[], $2::double precision[]) AS v(id, sort_order)
         WHERE t.id = v.id AND t.user_id = $3`,
        [entries.map((e) => e.id), entries.map((e) => e.sortOrder), userId]
      );
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    for (const entry of entries) {
      await db.run('UPDATE tasks SET sort_order = ? WHERE id = ? AND user_id = ?', [
        entry.sortOrder,
        entry.id,
        userId,
      ]);
    }
  }
};

export const createTask = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const {
      title,
      description,
      priority,
      category,
      important,
      time,
      dueDate,
      recurrence_type,
      recurrence_config,
      recurrence_until,
      reminders,
    } = req.body;
    const userId = req.user?.id; // Will come from auth middleware
    
    // Debug: log received data (simplified)
    console.log('createTask - Creating task:', title);

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    if (!title) {
      sendError(res, req, 400, 'TITLE_REQUIRED', 'errors.tasks.titleRequired');
      return;
    }

    // Reminders arrive on WhatsApp or by call (Pro), like /tasks/:id/reminders.
    if (Array.isArray(reminders) && reminders.length > 0 && !(await isProUser(userId))) {
      res.status(403).json(proRequiredBody('reminder_channels', req.locale));
      return;
    }

    const taskId = uuidv4();
    const now = new Date().toISOString();
    const sanitizedTime = sanitizeTimeString(time);
    const sanitizedRecurrenceType = sanitizeRecurrenceType(recurrence_type);
    const sanitizedRecurrenceUntil = sanitizeRecurrenceUntil(recurrence_until);
    let newTask;

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Inserir diretamente (colunas já existem)
        await client.query(
          `INSERT INTO tasks (id, user_id, title, description, priority, category, important, time, due_date, recurrence_type, recurrence_config, recurrence_until, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            taskId,
            userId,
            title,
            description || null,
            priority || null,
            category || null,
            important || false,
            sanitizedTime,
            dueDate || null,
            sanitizedRecurrenceType,
            recurrence_config || null,
            sanitizedRecurrenceUntil,
            now,
            now,
          ]
        );

        const result = await client.query('SELECT * FROM tasks WHERE id = $1', [taskId]);
        newTask = result.rows[0];
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();
      await db.run(
        `INSERT INTO tasks (id, user_id, title, description, priority, category, important, time, due_date, recurrence_type, recurrence_config, recurrence_until, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          taskId,
          userId,
          title,
          description || null,
          priority || null,
          category || null,
          important || false,
          sanitizedTime,
          dueDate || null,
          sanitizedRecurrenceType,
          recurrence_config || null,
          sanitizedRecurrenceUntil,
          now,
          now,
        ]
      );

      newTask = await db.get('SELECT * FROM tasks WHERE id = ?', [taskId]);
    }

    const reminderInputs = parseReminderDrafts(reminders);
    if (reminderInputs.length > 0) {
      await createRemindersForTask(taskId, userId, reminderInputs);
    }

    recordTaskCreated({
      userId,
      email: req.user?.email ?? '',
      source: 'web',
      taskId,
      priority: newTask?.priority ?? priority ?? null,
      hasDueDate: !!(newTask?.due_date ?? dueDate),
      hasCategory: !!(newTask?.category ?? category),
      isImportant: !!(newTask?.important ?? important),
      hasRecurrence: (newTask?.recurrence_type ?? sanitizedRecurrenceType) !== 'none',
    });

    // Google Calendar: a task with a day and a time goes to the user's calendar.
    requestCalendarExport(userId);

    res.status(201).json(newTask);
  } catch (error) {
    console.error('Error creating task:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const getTasks = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let tasks;

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query(
          `SELECT * FROM tasks 
           WHERE user_id = $1 
           ORDER BY created_at DESC`,
          [userId]
        );
        tasks = result.rows;
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();
      tasks = await db.all(
        `SELECT * FROM tasks 
         WHERE user_id = ? 
         ORDER BY created_at DESC`,
        [userId]
      );
    }

    res.json(tasks);
  } catch (error) {
    console.error('Error fetching tasks:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const updateTask = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    const {
      title,
      description,
      completed,
      priority,
      category,
      important,
      time,
      dueDate,
      recurrence_type,
      recurrence_config,
      recurrence_until,
      sortOrder,
    } = req.body;
    const userId = req.user?.id;

    // Debug: log received data
    console.log('updateTask - Received data:', {
      id,
      title,
      description,
      completed,
      priority,
      category,
      important,
      time,
      dueDate,
      recurrence_type,
      recurrence_config,
      recurrence_until,
      userId,
      serverTime: new Date().toISOString(),
      serverLocalTime: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
    });

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const now = new Date().toISOString();
    let existingTask;
    let updatedTask;

    if (isPostgreSQL()) {
      // PostgreSQL
      console.log('Using PostgreSQL for updateTask');
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Check if task exists and belongs to user
        const existingResult = await client.query(
          'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
          [id, userId]
        );

        if (existingResult.rows.length === 0) {
          console.log('Task not found for id:', id, 'user:', userId);
          sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
          return;
        }

        existingTask = existingResult.rows[0];
        console.log('Found existing task:', existingTask);

        // Tentar atualizar com coluna time, se falhar, atualizar sem ela
        try {
          console.log('Attempting to update with time column');
          // Converter strings vazias e valores pseudo-nulos ("null", "NULL", "undefined")
          // para SQL NULL, evitando que esses literais vazem para a UI.
          const timeValue = time !== undefined ? sanitizeTimeString(time) : existingTask.time;
          const dueDateValue = dueDate !== undefined ? (dueDate === '' ? null : dueDate) : existingTask.due_date;
          const recurrenceTypeValue = recurrence_type !== undefined
            ? sanitizeRecurrenceType(recurrence_type)
            : existingTask.recurrence_type;
          const recurrenceConfigValue = recurrence_config !== undefined
            ? recurrence_config
            : existingTask.recurrence_config;
          const recurrenceUntilValue = recurrence_until !== undefined
            ? sanitizeRecurrenceUntil(recurrence_until)
            : existingTask.recurrence_until;
          
          await client.query(
            `UPDATE tasks 
             SET title = $1, description = $2, completed = $3, priority = $4, category = $5, important = $6, time = $7, due_date = $8, recurrence_type = $9, recurrence_config = $10, recurrence_until = $11, updated_at = $12
             WHERE id = $13 AND user_id = $14`,
            [
              title || existingTask.title,
              description !== undefined ? description : existingTask.description,
              completed !== undefined ? completed : existingTask.completed,
              priority !== undefined ? priority : existingTask.priority,
              category !== undefined ? category : existingTask.category,
              important !== undefined ? important : existingTask.important,
              timeValue,
              dueDateValue,
              recurrenceTypeValue,
              recurrenceConfigValue,
              recurrenceUntilValue,
              now,
              id,
              userId,
            ]
          );
          console.log('Successfully updated with time column');
        } catch (timeColumnError) {
          // Se falhar (coluna time não existe), atualizar sem a coluna time
          console.log('Time column not found, updating without time field. Error:', timeColumnError);
          // Converter strings vazias para null para campos de timestamp
          const dueDateValue = dueDate !== undefined ? (dueDate === '' ? null : dueDate) : existingTask.due_date;
          
          await client.query(
            `UPDATE tasks 
             SET title = $1, description = $2, completed = $3, priority = $4, category = $5, important = $6, due_date = $7, updated_at = $8
             WHERE id = $9 AND user_id = $10`,
            [
              title || existingTask.title,
              description !== undefined ? description : existingTask.description,
              completed !== undefined ? completed : existingTask.completed,
              priority !== undefined ? priority : existingTask.priority,
              category !== undefined ? category : existingTask.category,
              important !== undefined ? important : existingTask.important,
              dueDateValue,
              now,
              id,
              userId,
            ]
          );
          console.log('Successfully updated without time column');
        }

        const result = await client.query('SELECT * FROM tasks WHERE id = $1', [id]);
        updatedTask = result.rows[0];
        console.log('Updated task result:', updatedTask);
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      
      // Check if task exists and belongs to user
      existingTask = await db.get(
        'SELECT * FROM tasks WHERE id = ? AND user_id = ?',
        [id, userId]
      );

      if (!existingTask) {
        console.log('Task not found for id:', id, 'user:', userId);
        sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
        return;
      }

      console.log('Found existing task:', existingTask);

      // Converter strings vazias e valores pseudo-nulos ("null", "NULL", "undefined")
      // para SQL NULL, evitando que esses literais vazem para a UI.
      const timeValue = time !== undefined ? sanitizeTimeString(time) : existingTask.time;
      const dueDateValue = dueDate !== undefined ? (dueDate === '' ? null : dueDate) : existingTask.due_date;
      const recurrenceTypeValue = recurrence_type !== undefined
        ? sanitizeRecurrenceType(recurrence_type)
        : existingTask.recurrence_type;
      const recurrenceConfigValue = recurrence_config !== undefined
        ? recurrence_config
        : existingTask.recurrence_config;
      const recurrenceUntilValue = recurrence_until !== undefined
        ? sanitizeRecurrenceUntil(recurrence_until)
        : existingTask.recurrence_until;

      await db.run(
        `UPDATE tasks 
         SET title = ?, description = ?, completed = ?, priority = ?, category = ?, important = ?, time = ?, due_date = ?, recurrence_type = ?, recurrence_config = ?, recurrence_until = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [
          title || existingTask.title,
          description !== undefined ? description : existingTask.description,
          completed !== undefined ? completed : existingTask.completed,
          priority !== undefined ? priority : existingTask.priority,
          category !== undefined ? category : existingTask.category,
          important !== undefined ? important : existingTask.important,
          timeValue,
          dueDateValue,
          recurrenceTypeValue,
          recurrenceConfigValue,
          recurrenceUntilValue,
          now,
          id,
          userId,
        ]
      );

      updatedTask = await db.get('SELECT * FROM tasks WHERE id = ?', [id]);
      console.log('Updated task result:', updatedTask);
    }

    // A task moved to another date leaves its manual order behind (it joins
    // the new group by date) unless the caller places it (drag and drop)
    if (updatedTask) {
      const requestedSortOrder = sanitizeSortOrder(sortOrder);
      const nextSortOrder =
        requestedSortOrder !== undefined
          ? requestedSortOrder
          : sameDueDate(existingTask.due_date, updatedTask.due_date)
            ? undefined
            : null;
      if (nextSortOrder !== undefined && nextSortOrder !== (updatedTask.sort_order ?? null)) {
        await writeSortOrders(userId, [{ id, sortOrder: nextSortOrder }]);
        updatedTask = { ...updatedTask, sort_order: nextSortOrder };
      }
    }

    const scheduleChanged =
      dueDate !== undefined ||
      time !== undefined ||
      completed !== undefined;
    if (scheduleChanged && updatedTask) {
      if (updatedTask.completed) {
        await cancelPendingRemindersForTask(id);
      } else {
        await rescheduleRemindersForTask(id);
      }
    }

    // Google Calendar: the task's event follows its title, day and time.
    requestCalendarExport(userId);

    res.json(updatedTask);
  } catch (error) {
    console.error('Error updating task:', error);
    console.error('Error stack:', error instanceof Error ? error.stack : 'No stack trace');
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const deleteTask = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let existingTask;

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Check if task exists and belongs to user
        const existingResult = await client.query(
          'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
          [id, userId]
        );

        if (existingResult.rows.length === 0) {
          sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
          return;
        }

        await client.query('DELETE FROM tasks WHERE id = $1 AND user_id = $2', [
          id,
          userId,
        ]);
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();

      // Check if task exists and belongs to user
      existingTask = await db.get(
        'SELECT * FROM tasks WHERE id = ? AND user_id = ?',
        [id, userId]
      );

      if (!existingTask) {
        sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
        return;
      }

      await db.run('DELETE FROM tasks WHERE id = ? AND user_id = ?', [id, userId]);
    }

    // Grátis: a task created this month gives its slot back.
    await releaseUsage(['task'], [id]);
    // Google Calendar: the task's event goes with it.
    requestCalendarExport(userId);
    res.status(204).send();
  } catch (error) {
    console.error('Error deleting task:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const toggleTaskCompletion = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const now = new Date().toISOString();
    let existingTask;
    let updatedTask;

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Check if task exists and belongs to user
        const existingResult = await client.query(
          'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
          [id, userId]
        );

        if (existingResult.rows.length === 0) {
          sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
          return;
        }

        existingTask = existingResult.rows[0];
        const newCompletedStatus = !existingTask.completed;

        await client.query(
          `UPDATE tasks 
           SET completed = $1, updated_at = $2
           WHERE id = $3 AND user_id = $4`,
          [newCompletedStatus, now, id, userId]
        );

        const result = await client.query('SELECT * FROM tasks WHERE id = $1', [id]);
        updatedTask = result.rows[0];
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();

      // Check if task exists and belongs to user
      existingTask = await db.get(
        'SELECT * FROM tasks WHERE id = ? AND user_id = ?',
        [id, userId]
      );

      if (!existingTask) {
        sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
        return;
      }

      const newCompletedStatus = !existingTask.completed;

      await db.run(
        `UPDATE tasks 
         SET completed = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [newCompletedStatus, now, id, userId]
      );

      updatedTask = await db.get('SELECT * FROM tasks WHERE id = ?', [id]);
    }

    // Recurring task just completed → generate its next occurrence right away
    // (the cron sweep is only a safety net for tasks that are never explicitly
    // completed). Best-effort: never fails the completion response.
    let nextOccurrence = null;
    if (updatedTask?.completed && updatedTask.recurrence_type && updatedTask.recurrence_type !== 'none') {
      nextOccurrence = await generateNextOccurrenceIfRecurring(id);
    }

    if (updatedTask?.completed) {
      await cancelPendingRemindersForTask(id);
    } else if (existingTask?.completed && !updatedTask?.completed) {
      await rescheduleRemindersForTask(id);
    }

    // Google Calendar: the next occurrence of a recurring task gets its event.
    if (nextOccurrence) requestCalendarExport(userId);

    res.json({ ...updatedTask, next_occurrence: nextOccurrence });
  } catch (error) {
    console.error('Error toggling task completion:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

// A recurring series ignored for months still fits (an hourly one adds ~720 a month)
const MAX_COMPLETION_IDS = 5000;
// Older SQLite builds cap bound variables at 999
const SQLITE_ID_CHUNK = 500;

const chunk = <T,>(values: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, (i + 1) * size));

/**
 * PATCH /api/tasks/completion
 * Body: { ids: string[]; completed: boolean }
 *
 * Sets (never flips) completion on several tasks at once: the overdue Recap
 * clears every overdue occurrence of a recurring series in one go, and a task
 * already completed elsewhere stays completed. Only tasks whose state changes
 * are touched; for those, reminders follow and a recurring task just
 * completed gets its next occurrence like the toggle does (none when the
 * series already has one). Returns the requested tasks as they are now and
 * any occurrence created.
 */
export const setTasksCompletion = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { ids, completed } = (req.body ?? {}) as { ids?: unknown; completed?: unknown };
    if (typeof completed !== 'boolean') {
      sendError(res, req, 400, 'INVALID_COMPLETED', 'errors.tasks.completedMustBeBoolean');
      return;
    }
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > MAX_COMPLETION_IDS ||
      !ids.every((id) => typeof id === 'string' && id.trim() !== '')
    ) {
      sendError(res, req, 400, 'INVALID_IDS', 'errors.tasks.idsRange', { max: MAX_COMPLETION_IDS });
      return;
    }

    const uniqueIds = [...new Set(ids as string[])];
    const now = new Date().toISOString();
    let tasks: any[];
    let changedIds: string[];

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        const changed = await client.query(
          `UPDATE tasks
           SET completed = $1, updated_at = $2
           WHERE user_id = $3 AND id = ANY($4::text[]) AND completed IS DISTINCT FROM $1
           RETURNING id`,
          [completed, now, userId, uniqueIds]
        );
        changedIds = changed.rows.map((row: { id: string }) => row.id);

        const result = await client.query(
          'SELECT * FROM tasks WHERE user_id = $1 AND id = ANY($2::text[])',
          [userId, uniqueIds]
        );
        tasks = result.rows;
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();
      const inList = (values: string[]) => values.map(() => '?').join(', ');

      changedIds = [];
      for (const ids of chunk(uniqueIds, SQLITE_ID_CHUNK)) {
        const before = await db.all(
          `SELECT id, completed FROM tasks WHERE user_id = ? AND id IN (${inList(ids)})`,
          [userId, ...ids]
        );
        changedIds.push(
          ...before
            .filter((row: { completed: unknown }) => Boolean(row.completed) !== completed)
            .map((row: { id: string }) => row.id)
        );
      }

      for (const ids of chunk(changedIds, SQLITE_ID_CHUNK)) {
        await db.run(
          `UPDATE tasks
           SET completed = ?, updated_at = ?
           WHERE user_id = ? AND id IN (${inList(ids)})`,
          [completed ? 1 : 0, now, userId, ...ids]
        );
      }

      tasks = [];
      for (const ids of chunk(uniqueIds, SQLITE_ID_CHUNK)) {
        tasks.push(
          ...(await db.all(`SELECT * FROM tasks WHERE user_id = ? AND id IN (${inList(ids)})`, [userId, ...ids]))
        );
      }
    }

    const changed = new Set(changedIds);
    const nextOccurrences = [];
    for (const task of tasks) {
      if (!changed.has(task.id)) continue;
      if (completed) {
        await cancelPendingRemindersForTask(task.id);
        if (task.recurrence_type && task.recurrence_type !== 'none') {
          const nextOccurrence = await generateNextOccurrenceIfRecurring(task.id);
          if (nextOccurrence) nextOccurrences.push(nextOccurrence);
        }
      } else {
        await rescheduleRemindersForTask(task.id);
      }
    }

    if (nextOccurrences.length > 0) requestCalendarExport(userId);

    res.json({ tasks, next_occurrences: nextOccurrences });
  } catch (error) {
    console.error('Error setting task completion:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

const MAX_ORDER_IDS = 1000;

/**
 * PATCH /api/tasks/order
 * Body: { ids: string[]; offset?: number }
 *
 * Saves the order of one list group after a drag and drop: each task gets
 * `offset` + its index in `ids` as its manual order. A larger group is sent in
 * chunks, each with the offset where it starts. Tasks of other users are
 * ignored.
 */
export const setTasksOrder = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { ids, offset = 0 } = (req.body ?? {}) as { ids?: unknown; offset?: unknown };
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > MAX_ORDER_IDS ||
      !ids.every((id) => typeof id === 'string' && id.trim() !== '') ||
      new Set(ids).size !== ids.length
    ) {
      sendError(res, req, 400, 'INVALID_IDS', 'errors.tasks.distinctIdsRange', { max: MAX_ORDER_IDS });
      return;
    }
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
      sendError(res, req, 400, 'INVALID_OFFSET', 'errors.tasks.invalidOffset');
      return;
    }

    await writeSortOrders(
      userId,
      (ids as string[]).map((id, index) => ({ id, sortOrder: offset + index }))
    );

    res.status(204).end();
  } catch (error) {
    console.error('Error ordering tasks:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};
