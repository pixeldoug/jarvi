import { Request, Response } from 'express';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import {
  type PendingTaskRecord,
  type PendingTaskUpdateInput,
  confirmPending,
  deletePendingTaskRow,
  getPendingTaskById,
  rejectPending,
  updatePendingTaskFields,
} from '../services/pendingTaskService';
import { sendError } from '../i18n/http';
import { planLimitBody, reserveQuota } from '../services/planService';

const pickFirstString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') return candidate;
  }
  return undefined;
};

export const getPendingTasks = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let rows: PendingTaskRecord[] = [];

    if (isPostgreSQL()) {
      const pool = getPool();
      const result = await pool.query(
        `SELECT *
         FROM pending_tasks
         WHERE user_id = $1
           AND status = 'awaiting_confirmation'
         ORDER BY created_at DESC`,
        [userId]
      );
      rows = result.rows as PendingTaskRecord[];
    } else {
      const db = getDatabase();
      rows = (await db.all(
        `SELECT *
         FROM pending_tasks
         WHERE user_id = ?
           AND status = 'awaiting_confirmation'
         ORDER BY created_at DESC`,
        [userId]
      )) as PendingTaskRecord[];
    }

    res.json(rows);
  } catch (error) {
    console.error('Error listing pending tasks:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const confirmPendingTask = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    const { id } = req.params;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const pendingTask = await getPendingTaskById(id, userId);
    if (!pendingTask) {
      sendError(res, req, 404, 'PENDING_TASK_NOT_FOUND', 'errors.tasks.pendingNotFound');
      return;
    }

    if (pendingTask.status !== 'awaiting_confirmation') {
      sendError(res, req, 400, 'PENDING_TASK_NOT_CONFIRMABLE', 'errors.tasks.pendingNoLongerConfirmable');
      return;
    }

    // Grátis: the new task takes a slot; at the limit the suggestion stays
    // pending (the user can accept it later or after upgrading).
    const hold = await reserveQuota(userId, 'task');
    if (!hold.check.allowed) {
      res.status(403).json(planLimitBody('task', hold.check, req.locale));
      return;
    }
    try {
      const task = await confirmPending(pendingTask, req.user?.email);
      const taskId = (task as { id?: unknown } | null)?.id;
      if (typeof taskId === 'string' && taskId) await hold.commit([taskId]);
      res.status(201).json({ task, pendingTaskId: id, status: 'confirmed' });
    } finally {
      await hold.release();
    }
  } catch (error) {
    console.error('Error confirming pending task:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const rejectPendingTask = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    const { id } = req.params;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const pendingTask = await getPendingTaskById(id, userId);
    if (!pendingTask) {
      sendError(res, req, 404, 'PENDING_TASK_NOT_FOUND', 'errors.tasks.pendingNotFound');
      return;
    }

    await rejectPending(pendingTask);
    res.json({ success: true, pendingTaskId: id, status: 'rejected' });
  } catch (error) {
    console.error('Error rejecting pending task:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const updatePendingTask = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    const { id } = req.params;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const pendingTask = await getPendingTaskById(id, userId);
    if (!pendingTask) {
      sendError(res, req, 404, 'PENDING_TASK_NOT_FOUND', 'errors.tasks.pendingNotFound');
      return;
    }

    const titleCandidate = pickFirstString(req.body.title, req.body.suggested_title);
    const updates: PendingTaskUpdateInput = {
      title: titleCandidate !== undefined ? titleCandidate.trim() : undefined,
      description: pickFirstString(req.body.description, req.body.suggested_description),
      priority: pickFirstString(req.body.priority, req.body.suggested_priority),
      due_date: pickFirstString(
        req.body.dueDate,
        req.body.due_date,
        req.body.suggested_due_date,
      ),
      time: pickFirstString(req.body.time, req.body.suggested_time),
      category: pickFirstString(req.body.category, req.body.suggested_category),
    };

    if (Object.values(updates).every((v) => v === undefined)) {
      sendError(res, req, 400, 'NO_CHANGES', 'errors.noChanges');
      return;
    }

    const updated = await updatePendingTaskFields(id, userId, updates);
    res.json(updated || null);
  } catch (error) {
    console.error('Error updating pending task:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const deletePendingTask = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    const { id } = req.params;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const pendingTask = await getPendingTaskById(id, userId);
    if (!pendingTask) {
      sendError(res, req, 404, 'PENDING_TASK_NOT_FOUND', 'errors.tasks.pendingNotFound');
      return;
    }

    await deletePendingTaskRow(id, userId);
    res.status(204).send();
  } catch (error) {
    console.error('Error deleting pending task:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};
