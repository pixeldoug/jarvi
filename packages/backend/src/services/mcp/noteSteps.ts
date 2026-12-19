import type { Locale } from '../../i18n';
import { sanitizeTimeString } from '../../utils/taskTime';
import { getUserCategories } from '../agent/core/tasks';
import { createPrivateNoteTasks, getUserTimezone, NOTE_TASKS_MAX_ITEMS } from '../noteService';
import { parseSummaryDoc, stepPlans, summaryStepTexts } from '../noteTasks';
import { reserveQuota } from '../planService';
import { atomic } from '../../database/atomic';
import { noteSteps } from './notes';
import { lockNote, privateSummary } from './noteStore';
import { getAccount } from './store';
import { cleanDueDate, cleanTime, McpTaskError } from './tasks';

type Selection = { step_id: string; link_task_id?: string };

/** Never take step wording or account identity from the assistant. */
export async function tasksFromNote(
  userId: string,
  noteId: string,
  selection: Selection[],
  locale: Locale,
) {
  if (!selection.length || selection.length > NOTE_TASKS_MAX_ITEMS) {
    throw new McpTaskError('errors.mcp.noteStepsInvalid');
  }
  const stored = await noteSteps(userId, noteId);
  const available = new Map(stored.map((step) => [step.step_id, step.text]));
  const linked = new Set<string>();
  const steps = selection.map(({ step_id, link_task_id }) => {
    const text = available.get(step_id);
    if (!text || (link_task_id !== undefined && (!link_task_id.trim() || linked.has(link_task_id)))) {
      throw new McpTaskError('errors.mcp.noteStepsInvalid');
    }
    available.delete(step_id);
    if (link_task_id) linked.add(link_task_id);
    return { stepId: step_id, text, linkTaskId: link_task_id };
  });
  const [account, categories, timezone] = await Promise.all([
    getAccount(userId), getUserCategories(userId), getUserTimezone(userId),
  ]);
  if (!account) throw new McpTaskError('errors.mcp.accountNotFound');

  const hold = await reserveQuota(userId, 'task', steps.filter((step) => !step.linkTaskId).length);
  try {
    if (!hold.check.allowed) throw new McpTaskError('errors.plans.limit_task', { limit: hold.check.limit });
    const notifications: Array<() => void> = [];
    const tasks = await atomic(async (write, rows) => {
      // Serialize competing submissions. Re-read privacy and wording after
      // acquiring the lock, since the note may have changed during preflight.
      await lockNote(rows, userId, noteId);
      const current = await privateSummary(userId, noteId, rows);
      if (!current) throw new McpTaskError('errors.mcp.noteNotFound');
      const doc = parseSummaryDoc(current.summary);
      const items = doc ? summaryStepTexts(doc) : [];
      const plans = stepPlans(doc);
      for (const step of steps) {
        const matches = items.filter((item) => item.stepId === step.stepId);
        if (matches.length !== 1 || matches[0].text !== step.text) {
          throw new McpTaskError('errors.mcp.noteStepsInvalid');
        }
        const plan = plans.get(step.stepId);
        if (!step.linkTaskId && plan) {
          cleanDueDate(plan.dueDate);
          cleanTime(plan.time);
        }
      }
      const result = await createPrivateNoteTasks(
        { write, rows, categories, timezone, afterCommit: (action) => notifications.push(action) },
        noteId, userId, steps, account.email, locale,
      );
      if (!result || result.length !== steps.length) throw new McpTaskError('errors.mcp.noteStepsInvalid');
      return result;
    });

    await hold.commit(tasks.flatMap((task) => task.status === 'created' && task.id ? [task.id] : []));
    for (const publish of notifications) publish();
    return {
      tasks: tasks.map((task) => ({
        ...task,
        title: task.title || null,
        time: sanitizeTimeString(task.time),
      })),
      reminder_created: false,
    };
  } finally {
    await hold.release();
  }
}
