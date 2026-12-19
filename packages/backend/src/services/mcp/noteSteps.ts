import type { Locale } from '../../i18n';
import { sanitizeTimeString } from '../../utils/taskTime';
import { createTasksFromNote, NOTE_TASKS_MAX_ITEMS } from '../noteService';
import { reserveQuota } from '../planService';
import { noteSteps } from './notes';
import { ownedTaskIds } from './noteStore';
import { getAccount } from './store';
import { McpTaskError } from './tasks';

/** Never take step wording or account identity from the assistant. */
export async function tasksFromNote(
  userId: string,
  noteId: string,
  selection: Array<{ step_id: string; link_task_id?: string }>,
  locale: Locale,
) {
  if (!selection.length || selection.length > NOTE_TASKS_MAX_ITEMS) {
    throw new McpTaskError('errors.mcp.noteStepsInvalid');
  }
  const stored = await noteSteps(userId, noteId);
  const available = new Map(stored.map((step) => [step.step_id, step.text]));
  const steps = selection.map(({ step_id, link_task_id }) => {
    const text = available.get(step_id);
    if (!text) throw new McpTaskError('errors.mcp.noteStepsInvalid');
    available.delete(step_id);
    return { stepId: step_id, text, linkTaskId: link_task_id };
  });
  const account = await getAccount(userId);
  if (!account) throw new McpTaskError('errors.mcp.accountNotFound');

  const hold = await reserveQuota(userId, 'task', steps.filter((step) => !step.linkTaskId).length);
  try {
    if (!hold.check.allowed) throw new McpTaskError('errors.plans.limit_task', { limit: hold.check.limit });
    const tasks = await createTasksFromNote(noteId, userId, steps, account.email, locale);
    if (!tasks) throw new McpTaskError('errors.mcp.noteNotFound');
    await hold.commit(tasks.flatMap((task) => task.status === 'created' && task.id ? [task.id] : []));
    const accessible = await ownedTaskIds(userId, tasks.flatMap((task) =>
      task.status === 'existing' && task.id ? [task.id] : [],
    ));
    return {
      tasks: tasks.map((task) => {
        if (task.status === 'existing' && (!task.id || !accessible.has(task.id))) {
          return {
            step_id: task.step_id, status: 'stale' as const, id: null,
            title: null, due_date: null, time: null, category: null,
          };
        }
        return { ...task, time: sanitizeTimeString(task.time) };
      }),
      reminder_created: false,
    };
  } finally {
    await hold.release();
  }
}
