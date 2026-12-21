import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { errorMessage, getSessionVersion } from '@/api/client';
import { categoriesApi, listsApi, tasksApi } from '@/api/endpoints';
import { compareText, i18n } from '@/i18n';
import { reminderFromApi, reminderToApi, type ConfiguredReminder } from '@/lib/reminders';
import type { Category, CreateTaskInput, Task, UpdateTaskInput } from '@/types/models';
import { useToast } from '@/ui/toast';

export const queryKeys = {
  tasks: ['tasks'] as const,
  reminders: (taskId: string) => ['reminders', taskId] as const,
  categories: ['categories'] as const,
  lists: ['lists'] as const,
};

/**
 * Optimistic task writes cancel an in-flight list refetch (it would overwrite
 * the optimistic state), so each one refetches once it settles: a change that
 * arrived meanwhile (WhatsApp, the web) is not lost.
 */
const taskList = { queryKey: queryKeys.tasks, exact: true } as const;

function setTasks(queryClient: QueryClient, update: (tasks: Task[]) => Task[]) {
  queryClient.setQueryData<Task[]>(queryKeys.tasks, (old) => update(old ?? []));
}

export function useTasks() {
  return useQuery({ queryKey: queryKeys.tasks, queryFn: tasksApi.list });
}

export function useCreateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTaskInput) => tasksApi.create(input),
    onSuccess: (task) => setTasks(queryClient, (tasks) => [...tasks.filter((t) => t.id !== task.id), task]),
  });
}

type Session = { session: number | null };
type TaskAction = Session & { task: Task };
type TaskEdit = Session & {
  id: string;
  input: UpdateTaskInput;
  reminders?: ConfiguredReminder[];
  onTaskSaved?: () => void;
};

function isCurrent({ session }: Session) {
  return session !== null && session === getSessionVersion();
}

// A receipt and a recurring occurrence copy the last saved task. Keep the
// whole save (including reminders) alive when the editor is dismissed.
const pendingSaves = new Map<string, Promise<void>>();
const saveKey = (session: number | null, id: string) => `${session}:${id}`;

/** Only wait for saves from a previous editor. Watching this editor's own
 * mutation would unmount it and discard the draft on every save. */
export function useOpeningTaskSave(id: string) {
  const key = saveKey(getSessionVersion(), id);
  const [waiting, setWaiting] = useState(() => pendingSaves.has(key));
  useEffect(() => {
    if (!waiting) return;
    let active = true;
    async function waitForSaves() {
      while (active && pendingSaves.has(key)) {
        // The writer reports its own error and awaits list reconciliation.
        await pendingSaves.get(key)?.catch(() => undefined);
      }
      if (active) setWaiting(false);
    }
    void waitForSaves();
    return () => { active = false; };
  }, [key, waiting]);
  return waiting;
}

async function beforeTaskAction(queryClient: QueryClient, action: TaskAction) {
  const key = saveKey(action.session, action.task.id);
  while (pendingSaves.has(key)) await pendingSaves.get(key);
  if (!isCurrent(action)) return;
  await queryClient.cancelQueries(taskList);
}

export function useUpdateTask(taskId: string) {
  const queryClient = useQueryClient();
  const session = getSessionVersion();
  const save = useMutation({
    mutationFn: async (edit: TaskEdit) => {
      const { id, input, reminders } = edit;
      if (!isCurrent(edit)) throw new Error(i18n.t('tasks:detail.saveFailed'));
      if (Object.keys(input).length) {
        const saved = await tasksApi.update(id, input);
        if (!isCurrent(edit)) throw new Error(i18n.t('tasks:detail.saveFailed'));
        setTasks(queryClient, (tasks) => tasks.map((task) => (task.id === saved.id ? saved : task)));
      }
      // The task fields are now settled even if replacing reminders fails.
      edit.onTaskSaved?.();
      if (reminders) {
        const saved = await tasksApi.replaceReminders(id, reminders.map(reminderToApi));
        if (isCurrent(edit)) queryClient.setQueryData(queryKeys.reminders(id), saved.map(reminderFromApi));
      }
    },
    onMutate: async (edit) => {
      if (!isCurrent(edit)) return;
      // The editor already shows the draft. Only publish confirmed values
      // to other screens, even if the save and the next refetch both fail.
      await queryClient.cancelQueries(taskList);
      if (edit.reminders && isCurrent(edit)) {
        await queryClient.cancelQueries({ queryKey: queryKeys.reminders(edit.id) });
      }
    },
    onError: (_error, edit) => {
      if (edit.reminders && isCurrent(edit)) {
        return queryClient.invalidateQueries({ queryKey: queryKeys.reminders(edit.id), refetchType: 'all' });
      }
    },
    onSettled: (_result, error, edit) => {
      if (!isCurrent(edit)) return;
      // After a lost response, reconcile even if the last screen closed.
      // The next editor copies the cached row into its draft only once.
      return queryClient.invalidateQueries({ ...taskList, refetchType: error ? 'all' : 'active' });
    },
  });
  return {
    mutateAsync(input: UpdateTaskInput, reminders?: ConfiguredReminder[], onTaskSaved?: () => void) {
      const key = saveKey(session, taskId);
      const previous = pendingSaves.get(key);
      const write = () => save.mutateAsync({ id: taskId, input, reminders, session, onTaskSaved });
      const pending = previous ? previous.then(write, write) : write();
      pendingSaves.set(key, pending);
      return pending.finally(() => {
        if (pendingSaves.get(key) === pending) pendingSaves.delete(key);
      });
    },
  };
}

/** Completing a recurring task makes the backend spawn the next occurrence. */
export function useToggleTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: TaskAction) => {
      if (!isCurrent(action)) throw new Error(i18n.t('tasks:toast.updateFailed'));
      return tasksApi.toggle(action.task.id);
    },
    onMutate: async (action) => {
      await beforeTaskAction(queryClient, action);
      if (!isCurrent(action)) return;
      const { task } = action;
      setTasks(queryClient, (tasks) => tasks.map((t) => (t.id === task.id ? { ...t, completed: !task.completed } : t)));
    },
    onSuccess: ({ next_occurrence: next, ...saved }, action) => {
      if (!isCurrent(action)) return;
      setTasks(queryClient, (tasks) => {
        const updated = tasks.map((t) => (t.id === saved.id ? saved : t));
        return next && !updated.some((t) => t.id === next.id) ? [...updated, next] : updated;
      });
    },
    onError: (_error, action) => {
      if (!isCurrent(action)) return;
      const { task } = action;
      setTasks(queryClient, (tasks) => tasks.map((t) => (t.id === task.id ? { ...t, completed: task.completed } : t)));
    },
    onSettled: (_result, _error, action) => {
      if (isCurrent(action)) return queryClient.invalidateQueries(taskList);
    },
  });
}

// The task screen can close before DELETE finishes. Offer undo only once
// the server has confirmed the deletion and returned its one-use receipt.
export function useDeleteTask() {
  const queryClient = useQueryClient();
  const toast = useToast();
  // Mutation options can be replaced on re-render. Carry the originating
  // session with the operation through both requests and their callbacks.
  const session = getSessionVersion();
  const refresh = (_data: unknown, _error: unknown, deletion: TaskAction) => {
    if (isCurrent(deletion)) return queryClient.invalidateQueries(taskList);
  };
  const restore = useMutation({
    mutationFn: (deletion: TaskAction & { receipt?: string }) => {
      if (!isCurrent(deletion)) throw new Error(i18n.t('tasks:toast.undoFailed'));
      const { task, receipt } = deletion;
      if (receipt) return tasksApi.restore(task.id, receipt);
      // Only old single-account servers omit both the preference and the receipt.
      if (task.calendar_export !== undefined) throw new Error(i18n.t('tasks:toast.undoFailed'));
      return tasksApi.create({
        title: task.title,
        description: task.description ?? undefined,
        priority: task.priority ?? undefined,
        category: task.category ?? undefined,
        important: task.important,
        time: task.time ?? undefined,
        dueDate: task.due_date ?? undefined,
        recurrence_type: task.recurrence_type ?? undefined,
        recurrence_config: task.recurrence_config ?? undefined,
        recurrence_until: task.recurrence_until ?? null,
      });
    },
    onSuccess: (task, deletion) => {
      if (isCurrent(deletion)) setTasks(queryClient, (tasks) => [...tasks.filter((t) => t.id !== task.id), task]);
    },
    onError: (error, deletion) => {
      if (isCurrent(deletion)) toast({ message: errorMessage(error, i18n.t('tasks:toast.undoFailed')) });
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (deletion: TaskAction) => {
      if (!isCurrent(deletion)) throw new Error(i18n.t('tasks:toast.deleteFailed'));
      return tasksApi.remove(deletion.task.id);
    },
    onMutate: async (deletion) => {
      await beforeTaskAction(queryClient, deletion);
      if (isCurrent(deletion)) setTasks(queryClient, (tasks) => tasks.filter((t) => t.id !== deletion.task.id));
    },
    onSuccess: (deleted, deletion) => {
      if (!isCurrent(deletion)) return;
      // Undo can reuse this ID after the server cascaded the reminder deletion.
      // The editor seeds its draft from the first result, even if it is stale.
      queryClient.removeQueries({ queryKey: queryKeys.reminders(deletion.task.id), exact: true });
      toast({
        message: i18n.t('tasks:detail.deleted'),
        actionLabel: i18n.t('common:actions.undo'),
        onAction: () => {
          if (isCurrent(deletion)) restore.mutate({ ...deletion, receipt: deleted?.receipt });
        },
      });
    },
    onError: (error, deletion) => {
      if (isCurrent(deletion)) toast({ message: errorMessage(error, i18n.t('tasks:toast.deleteFailed')) });
    },
    onSettled: refresh,
  });
  return {
    remove: {
      mutate: (task: Task) => remove.mutate({ task, session }),
      mutateAsync: (task: Task) => remove.mutateAsync({ task, session }),
    },
  };
}

export function useTaskReminders(taskId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.reminders(taskId ?? ''),
    queryFn: async () => (await tasksApi.reminders(taskId!)).map(reminderFromApi),
    enabled: !!taskId,
  });
}

export function useCategories() {
  return useQuery({
    queryKey: queryKeys.categories,
    queryFn: categoriesApi.list,
    select: (categories: Category[]) =>
      categories
        // SQLite returns 0/1 and older rows null; null means visible (web normalizeCategory).
        .map((category) => ({ ...category, visible: category.visible == null ? true : Boolean(category.visible) }))
        .sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER)),
  });
}

/**
 * Category names to offer as filters and choices: visible categories in the
 * user's order, then names that only exist on tasks (created by the AI or
 * WhatsApp before a category row existed), like the web sidebar.
 */
export function useCategoryNames(): string[] {
  const { data: categories = [] } = useCategories();
  const { data: tasks = [] } = useTasks();
  const known = new Set(categories.map((c) => c.name));
  const visible = categories.filter((c) => c.visible !== false).map((c) => c.name);
  const orphan = [...new Set(tasks.map((t) => t.category).filter((name): name is string => !!name && !known.has(name)))];
  return [...visible, ...orphan.sort((a, b) => compareText(a, b))];
}

export function useLists() {
  return useQuery({ queryKey: queryKeys.lists, queryFn: listsApi.list });
}
