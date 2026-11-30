import { Request, Response } from 'express';
import {
  createRemindersForTask,
  deleteReminder,
  listRemindersForTask,
  parseReminderInput,
  replaceRemindersForTask,
} from '../services/reminderService';
import { sendError } from '../i18n/http';
import { t } from '../i18n';

export const getReminders = async (req: Request, res: Response): Promise<void> => {
  try {
    const { taskId } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const reminders = await listRemindersForTask(taskId, userId);
    res.json(reminders);
  } catch (error) {
    console.error('Error fetching reminders:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const createReminder = async (req: Request, res: Response): Promise<void> => {
  try {
    const { taskId } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const input = parseReminderInput(req.body);
    if (!input) {
      sendError(res, req, 400, 'INVALID_REMINDER', 'errors.tasks.invalidReminder');
      return;
    }

    const [created] = await createRemindersForTask(taskId, userId, [input]);
    if (!created) {
      sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
      return;
    }

    res.status(201).json(created);
  } catch (error) {
    if (error instanceof Error && error.message === 'Task not found') {
      sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
      return;
    }
    console.error('Error creating reminder:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const replaceReminders = async (req: Request, res: Response): Promise<void> => {
  try {
    const { taskId } = req.params;
    const userId = req.user?.id;
    const { reminders } = req.body as { reminders?: unknown };

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    if (!Array.isArray(reminders)) {
      sendError(res, req, 400, 'INVALID_REMINDERS', 'errors.tasks.remindersMustBeArray');
      return;
    }

    const inputs = reminders
      .map((item) => parseReminderInput(item))
      .filter((item): item is NonNullable<typeof item> => item !== null);

    if (inputs.length !== reminders.length) {
      sendError(res, req, 400, 'INVALID_REMINDERS', 'errors.tasks.remindersInvalid');
      return;
    }

    const updated = await replaceRemindersForTask(taskId, userId, inputs);
    res.json(updated);
  } catch (error) {
    if (error instanceof Error && error.message === 'Task not found') {
      sendError(res, req, 404, 'TASK_NOT_FOUND', 'errors.tasks.notFound');
      return;
    }
    console.error('Error replacing reminders:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const deleteReminderHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { taskId, id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const deleted = await deleteReminder(taskId, id, userId);
    if (!deleted) {
      sendError(res, req, 404, 'REMINDER_NOT_FOUND', 'errors.tasks.reminderNotFound');
      return;
    }

    res.json({ message: t(req.locale, 'common.messages.tasks.reminderDeleted') });
  } catch (error) {
    console.error('Error deleting reminder:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};
