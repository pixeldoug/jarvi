import React, { createContext, useContext, useState, useEffect, useRef, useMemo, ReactNode, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from './AuthContext';
import {
  applyConfirmedTaskChange, createTaskOrderQueue, insertTaskIfMissing, refreshTaskList, saveTaskEdit, subscribeToTaskRefresh,
  pendingCalendarWrites, trackTaskChanges,
} from './taskRealtime';
import { usePostHog } from 'posthog-js/react';
import { shouldEmitProductAnalytics } from '../lib/productAnalytics';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiClient } from '../lib/apiClient';
import { io } from 'socket.io-client';
import { toast } from '../components/ui/Sonner';
import { i18n, useFormat } from '../i18n';
import { taskDateGroup } from '../lib/taskDateGroup';
import type { RecurrenceType, TaskReminder, TaskReminderDraft } from '@jarvi/shared';
import {
  configuredReminderToApiPayload,
  type ConfiguredReminder,
  taskReminderToDraft,
} from '../lib/reminders';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export interface Task {
  id: string;
  user_id: string;
  source?: string | null;
  /** Note the task was created from (`source === 'notes'`); null once the note is deleted */
  source_note_id?: string | null;
  title: string;
  description?: string;
  original_whatsapp_content?: string | null;
  media_attachments?: string | null;
  completed: boolean;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  category?: string;
  important?: boolean;
  calendar_export?: boolean | number;
  time?: string;
  due_date?: string;
  recurrence_type?: RecurrenceType;
  recurrence_config?: string | null;
  /** ISO date — end of the recurrence, mirrors recurrence_config.until */
  recurrence_until?: string | null;
  /** Set on generated occurrences; points at the root task id of the series. Read-only. */
  recurrence_parent_id?: string | null;
  /** Manual order inside its list group (drag and drop); null = by date */
  sort_order?: number | null;
  created_at: string;
  updated_at: string;
}

/** Response from PATCH /api/tasks/:id/toggle — may include a spawned recurrence. */
interface ToggleTaskResponse extends Task {
  next_occurrence?: Task | null;
}

/** Response from PATCH /api/tasks/completion */
interface SetCompletionResponse {
  tasks: Task[];
  next_occurrences: Task[];
}

export interface CreateTaskData {
  title: string;
  description?: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  category?: string;
  important?: boolean;
  calendar_export?: boolean;
  time?: string;
  dueDate?: string;
  recurrence_type?: RecurrenceType;
  recurrence_config?: string;
  recurrence_until?: string | null;
  reminders?: TaskReminderDraft[];
}

export interface UpdateTaskData {
  title?: string;
  description?: string;
  completed?: boolean;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  category?: string;
  important?: boolean;
  calendar_export?: boolean;
  time?: string;
  dueDate?: string;
  recurrence_type?: RecurrenceType;
  recurrence_config?: string | null;
  recurrence_until?: string | null;
  /** Places the task in its list group (drag and drop). A new date without it clears the order. */
  sortOrder?: number | null;
}

export interface SubTask {
  id: string;
  task_id: string;
  user_id: string;
  title: string;
  completed: boolean;
  created_at: string;
  updated_at: string;
}

interface DeletedTask {
  task: Task;
  originalIndex: number;
  receipt?: string;
}

interface TaskContextType {
  tasks: Task[];
  isLoading: boolean;
  error: string | null;
  fetchTasks: () => Promise<void>;
  createTask: (taskData: CreateTaskData, showLoading?: boolean) => Promise<Task>;
  updateTask: (taskId: string, taskData: UpdateTaskData, showLoading?: boolean) => Promise<void>;
  deleteTask: (taskId: string, showLoading?: boolean) => Promise<DeletedTask | null>;
  undoDeleteTask: (deleted: DeletedTask) => Promise<Task | null>;
  toggleTaskCompletion: (taskId: string) => Promise<Task | null>;
  /**
   * Sets (never flips) completion on several tasks in one request. Returns the
   * recurrence occurrences it created. Throws after reverting on failure.
   */
  setTasksCompleted: (taskIds: string[], completed: boolean) => Promise<Task[]>;
  /**
   * Saves a list group's order after a drag and drop: each task takes its
   * index in `taskIds`. Saves reach the server in call order, each one after
   * `after` (another write of the same drop) settles.
   */
  setTasksOrder: (taskIds: string[], options?: { after?: Promise<unknown> }) => Promise<void>;
  subtasksByTaskId: Record<string, SubTask[]>;
  fetchSubTasks: (taskId: string) => Promise<void>;
  createSubTask: (taskId: string, title: string) => Promise<SubTask>;
  updateSubTask: (taskId: string, subtaskId: string, title: string) => Promise<void>;
  toggleSubTask: (taskId: string, subtaskId: string) => Promise<void>;
  deleteSubTask: (taskId: string, subtaskId: string) => Promise<void>;
  remindersByTaskId: Record<string, ConfiguredReminder[]>;
  fetchReminders: (taskId: string) => Promise<void>;
  replaceReminders: (taskId: string, reminders: TaskReminderDraft[]) => Promise<void>;
}

const TaskContext = createContext<TaskContextType | undefined>(undefined);

export const useTasks = () => {
  const context = useContext(TaskContext);
  if (context === undefined) {
    throw new Error('useTasks must be used within a TaskProvider');
  }
  return context;
};

interface TaskProviderProps {
  children: ReactNode;
}

/** Ids per PATCH /api/tasks/order (the route's limit) */
const ORDER_CHUNK = 1000;

const sortTasks = (tasks: Task[]): Task[] => {
  return [...tasks].sort((a, b) => {
    if (a.due_date && b.due_date) {
      const dateOnlyA = a.due_date;
      const dateOnlyB = b.due_date;

      if (dateOnlyA !== dateOnlyB) {
        return dateOnlyA.localeCompare(dateOnlyB);
      }

      if (a.time && !b.time) return -1;
      if (!a.time && b.time) return 1;

      if (a.time && b.time) {
        return a.time.localeCompare(b.time);
      }

      return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    }

    if (a.due_date && !b.due_date) return -1;
    if (!a.due_date && b.due_date) return 1;

    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });
};

export const TaskProvider: React.FC<TaskProviderProps> = ({ children }) => {
  const { t } = useTranslation('taskDetails');
  const [subtasksByTaskId, setSubtasksByTaskId] = useState<Record<string, SubTask[]>>({});
  const [remindersByTaskId, setRemindersByTaskId] = useState<Record<string, ConfiguredReminder[]>>({});
  const { token, user } = useAuth();
  const posthog = usePostHog();
  const queryClient = useQueryClient();

  // ── React Query: tasks fetch ──────────────────────────────────────────────
  const { weekStartsOn } = useFormat();
  const orderQueue = useMemo(() => createTaskOrderQueue<Task>(queryClient), [queryClient]);
  const {
    data: tasksData,
    isLoading: isQueryLoading,
    error: queryError,
    isRefetchError,
    errorUpdatedAt,
  } = useQuery<Task[]>({
    queryKey: ['tasks'],
    queryFn: async () => orderQueue.withPendingOrder(await apiClient.get<Task[]>('/api/tasks')),
    enabled: !!token,
    select: sortTasks,
    // Prevent aggressive background refetches from overwriting in-flight optimistic
    // updates. With staleTime = 0 (default) a window-focus or component-remount
    // event can race with a pending PUT and revert the cache to the pre-save value.
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const tasks = tasksData ?? [];
  const isLoading = isQueryLoading;
  const error = queryError && tasksData === undefined ? t('errors.fetchTasks') : null;
  useEffect(() => {
    if (isRefetchError) toast.error(i18n.t('taskDetails:errors.refreshTasks'));
  }, [isRefetchError, errorUpdatedAt]);

  const previousOnboardingCompletedAt = useRef(user?.onboardingCompletedAt);
  useEffect(() => {
    const current = user?.onboardingCompletedAt;
    const previous = previousOnboardingCompletedAt.current;
    previousOnboardingCompletedAt.current = current;
    if (current && current !== previous) {
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    }
  }, [user?.onboardingCompletedAt, queryClient]);

  const fetchTasks = useCallback(() => refreshTaskList(queryClient), [queryClient]);

  // ── Real-time task changes ────────────────────────────────────────────────
  useEffect(() => {
    if (!token) return;

    const socket = io(API_BASE_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    socket.on('task:created', (payload?: { source?: string }) => {
      void refreshTaskList(queryClient);
      if (payload?.source === 'whatsapp') {
        toast.success(i18n.t('taskDetails:toast.createdViaWhatsapp'));
      }
    });

    const unsubscribe = subscribeToTaskRefresh(socket, queryClient);
    socket.on('connect_error', (err) => {
      console.error('TaskContext socket error:', err);
    });

    return () => {
      unsubscribe();
      socket.disconnect();
    };
  }, [token, queryClient]);

  // ── Google Calendar: catch up when the app opens ──────────────────────────
  // The backend syncs on its own every few minutes; this only makes the first
  // look at the list fresh. It answers right away for users without the
  // integration, and a change reaches the list through `task:changed` above.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiClient.post<{ imported?: number; updated?: number; removed?: number }>(
      '/api/google-calendar/sync', { auto: true },
    ).then((result) => {
      // The first import can finish before the socket joins its room.
      if (!cancelled && (result.imported || result.updated || result.removed)) void fetchTasks();
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [token, fetchTasks]);

  // ── Mutations ─────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: async ({ taskData, current }: { taskData: CreateTaskData; current: () => boolean }) => {
      if (!current()) throw new Error('Session changed');
      const created = await apiClient.post<Task>('/api/tasks', {
        ...taskData,
        important: taskData.important || false,
      });
      if (!current() || !created?.id) throw new Error('Task creation not confirmed');
      return created;
    },
    onSuccess: (newTask, { current }) => {
      if (!current()) return;
      applyConfirmedTaskChange<Task>(queryClient, (old) =>
        sortTasks(insertTaskIfMissing(old, newTask)),
      );
    },
    onError: async (error, { current }) => {
      if (!current()) return;
      if (error instanceof ApiError && [400, 401, 403].includes(error.status)) {
        // Plan refusals are explained by the upgrade dialog.
        toast.error(i18n.t('ui:controlBar.toast.taskRejected'));
        return;
      }
      // The server may already have inserted the task. Keep the form busy
      // until a fresh GET finishes, including when a pre-POST GET was running.
      await refreshTaskList(queryClient, current);
      if (!current()) return;
      const list = queryClient.getQueryState(['tasks']);
      const fresh = list?.status === 'success' && list.fetchStatus === 'idle' && !list.isInvalidated;
      toast.error(i18n.t(fresh ? 'ui:controlBar.toast.taskUnconfirmed' : 'ui:controlBar.toast.taskListUnconfirmed'));
    },
  });

  const createTask = useCallback(async (taskData: CreateTaskData, _showLoading?: boolean): Promise<Task> => {
    if (!token) throw new Error('No authentication token');
    const current = () => localStorage.getItem('jarvi_token') === token;
    return createMutation.mutateAsync({ taskData, current });
  }, [token, createMutation]);

  const updateTask = useCallback(async (taskId: string, taskData: UpdateTaskData, _showLoading?: boolean) => {
    if (!token) return;

    // A title, date or time can make an event exportable on its own. Never
    // let such a write overtake the pending opt-out, even after closing the
    // sidebar. The preference mutation itself must not wait on its own key.
    if (taskData.calendar_export === undefined &&
        (taskData.title !== undefined || taskData.time !== undefined || taskData.dueDate !== undefined ||
         taskData.completed !== undefined || taskData.recurrence_type !== undefined)) {
      const pending = pendingCalendarWrites(queryClient, user?.id, [taskId]);
      if (pending && !await pending) throw new Error('Calendar preference not confirmed');
    }
    if (localStorage.getItem('jarvi_token') !== token) return;

    // Pending switch choices are already visible via useMutationState.
    // Keep the shared cache confirmed, even if both PUT and refetch fail.
    if (taskData.calendar_export !== undefined && Object.keys(taskData).length === 1) {
      try {
        const saved = await apiClient.put<Task>(`/api/tasks/${taskId}`, taskData);
        if (localStorage.getItem('jarvi_token') !== token) return;
        if (saved?.id !== taskId || saved.calendar_export == null ||
            Boolean(saved.calendar_export) !== taskData.calendar_export) {
          throw new Error('Calendar preference not confirmed');
        }
        applyConfirmedTaskChange<Task>(queryClient, rows =>
          rows.map(row => row.id === taskId ? { ...row, calendar_export: saved.calendar_export } : row));
      } catch (error) {
        if (localStorage.getItem('jarvi_token') === token) void refreshTaskList(queryClient);
        throw error;
      }
      return;
    }

    // Optimistic update — map API payload keys (dueDate) onto Task model keys (due_date).
    // Spreading taskData raw would leave `dueDate` on the cache object while `due_date`
    // stayed stale, so live readers (e.g. chat artifacts) missed the new date.
    queryClient.setQueryData<Task[]>(['tasks'], (old) =>
      (old ?? []).map((task) => {
        if (task.id !== taskId) return task;
        const { dueDate, sortOrder, ...rest } = taskData;
        const nextDueDate = dueDate === '' || dueDate == null ? undefined : dueDate;
        // Mirrors the server: a new date leaves the manual order behind
        const dateChanged =
          dueDate !== undefined && (nextDueDate ?? null) !== (task.due_date ?? null);
        return {
          ...task,
          ...rest,
          ...(dueDate !== undefined ? { due_date: nextDueDate } : {}),
          ...(sortOrder !== undefined
            ? { sort_order: sortOrder }
            : dateChanged
              ? { sort_order: null }
              : {}),
        };
      }),
    );

    try {
      // Only send fields the caller explicitly set — omitting dueDate/important
      // must not wipe existing values on the server (partial updates).
      await saveTaskEdit<Task>(
        queryClient, taskId, () => apiClient.put<Task>(`/api/tasks/${taskId}`, taskData), sortTasks,
      );
    } catch (err) {
      // Revert on error
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      throw err;
    }
  }, [token, user?.id, queryClient]);

  const deleteTask = useCallback(async (taskId: string, _showLoading?: boolean): Promise<DeletedTask | null> => {
    if (!token) return null;
    const pending = pendingCalendarWrites(queryClient, user?.id, [taskId]);
    if ((pending && !await pending) || localStorage.getItem('jarvi_token') !== token) return null;

    const currentTasks = queryClient.getQueryData<Task[]>(['tasks']) ?? [];
    const taskToDelete = currentTasks.find(task => task.id === taskId);
    if (!taskToDelete) return null;

    const originalIndex = currentTasks.findIndex(task => task.id === taskId);

    const deleted = await apiClient.delete<{ receipt: string } | undefined>(`/api/tasks/${taskId}?undo=1`);
    if (localStorage.getItem('jarvi_token') !== token) return null;

    applyConfirmedTaskChange<Task>(queryClient, (old) => old.filter(task => task.id !== taskId));

    setRemindersByTaskId((prev) => {
      if (!(taskId in prev)) return prev;
      const next = { ...prev };
      delete next[taskId];
      return next;
    });

    // Keep the single-use receipt in the toast closure, not local storage.
    return { task: taskToDelete, originalIndex, receipt: deleted?.receipt };
  }, [token, user?.id, queryClient]);

  const undoDeleteTask = useCallback(async ({ task, originalIndex, receipt }: DeletedTask): Promise<Task | null> => {
    if (!token || user?.id !== task.user_id || localStorage.getItem('jarvi_token') !== token) return null;
    try {
      // Only the single-account backend returns both a legacy task and an empty DELETE.
      if (!receipt && task.calendar_export !== undefined) throw new Error('Missing task undo receipt');
      const restoredTask = receipt
        ? await apiClient.post<Task>(`/api/tasks/${task.id}/restore`, { receipt })
        : await apiClient.post<Task>('/api/tasks', {
            title: task.title, description: task.description, priority: task.priority,
            category: task.category, important: task.important, time: task.time, dueDate: task.due_date,
          });
      if (localStorage.getItem('jarvi_token') !== token) return null;
      applyConfirmedTaskChange<Task>(queryClient, (old) => insertTaskIfMissing(old, restoredTask, originalIndex));
      return restoredTask;
    } catch {
      if (localStorage.getItem('jarvi_token') === token) toast.error(i18n.t('tasks:overdueRecap.toast.undoFailed'));
      return null;
    }
  }, [token, user?.id, queryClient]);

  const toggleTaskCompletion = useCallback(async (taskId: string): Promise<Task | null> => {
    if (!token) return null;
    const pending = pendingCalendarWrites(queryClient, user?.id, [taskId]);
    if ((pending && !await pending) || localStorage.getItem('jarvi_token') !== token) return null;

    const currentTasks = queryClient.getQueryData<Task[]>(['tasks']) ?? [];
    const currentTask = currentTasks.find(task => task.id === taskId);
    if (!currentTask) return null;

    const originalCompleted = currentTask.completed;
    const newCompleted = !originalCompleted;

    // Optimistic update with reordering
    queryClient.setQueryData<Task[]>(['tasks'], (old) => {
      const updatedTasks = (old ?? []).map(task =>
        task.id === taskId ? { ...task, completed: newCompleted } : task,
      );
      if (newCompleted) {
        const idx = updatedTasks.findIndex(task => task.id === taskId);
        if (idx !== -1) {
          const taskToMove = updatedTasks[idx];
          const rest = updatedTasks.filter(task => task.id !== taskId);
          return [...rest, taskToMove];
        }
      } else {
        const idx = updatedTasks.findIndex(task => task.id === taskId);
        if (idx !== -1) {
          const taskToMove = updatedTasks[idx];
          const completed = updatedTasks.filter(task => task.id !== taskId && task.completed);
          const incomplete = updatedTasks.filter(task => task.id !== taskId && !task.completed);
          return [...incomplete, taskToMove, ...completed];
        }
      }
      return updatedTasks;
    });

    const settle = trackTaskChanges<Task>(queryClient, new Set([taskId]));
    try {
      const response = await apiClient.patch<ToggleTaskResponse>(`/api/tasks/${taskId}/toggle`);
      const { next_occurrence: nextOccurrence, ...updatedTask } = response;

      if (updatedTask.completed && posthog && shouldEmitProductAnalytics()) {
        posthog.capture('task_completed', {
          task_id: updatedTask.id,
          priority: updatedTask.priority,
          had_due_date: !!updatedTask.due_date,
          had_category: !!updatedTask.category,
          was_important: updatedTask.important || false,
          had_recurrence: updatedTask.recurrence_type && updatedTask.recurrence_type !== 'none',
        });
      }

      // Confirm with server data
      await settle((old) => {
        let tasksWithUpdated = old.map(task =>
          task.id === taskId ? updatedTask : task,
        );

        if (nextOccurrence && !tasksWithUpdated.some(task => task.id === nextOccurrence.id)) {
          tasksWithUpdated = sortTasks([...tasksWithUpdated, nextOccurrence]);
        }

        if (updatedTask.completed) {
          const idx = tasksWithUpdated.findIndex(task => task.id === taskId);
          if (idx !== -1) {
            const taskToMove = tasksWithUpdated[idx];
            const rest = tasksWithUpdated.filter(task => task.id !== taskId);
            return [...rest, taskToMove];
          }
        }
        return tasksWithUpdated;
      });

      if (newCompleted && nextOccurrence) {
        return nextOccurrence;
      }

      if (newCompleted && currentTask.recurrence_type && currentTask.recurrence_type !== 'none') {
        // Fallback: generation may have failed silently on the server
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
      }

      return null;
    } catch {
      // Revert optimistic update
      await settle(old =>
        old.map(task =>
          task.id === taskId ? { ...task, completed: originalCompleted } : task,
        ),
      );
      return null;
    }
  }, [token, user?.id, queryClient, posthog, createTask]);

  const setTasksCompleted = useCallback(async (taskIds: string[], completed: boolean): Promise<Task[]> => {
    if (!token || taskIds.length === 0) return [];
    const pending = pendingCalendarWrites(queryClient, user?.id, taskIds);
    if ((pending && !await pending) || localStorage.getItem('jarvi_token') !== token) {
      throw new Error('Task completion interrupted');
    }

    const ids = new Set(taskIds);
    const previous = new Map<string, boolean>();
    queryClient.setQueryData<Task[]>(['tasks'], (old) =>
      (old ?? []).map((task) => {
        if (!ids.has(task.id)) return task;
        previous.set(task.id, task.completed);
        return { ...task, completed };
      }),
    );

    const settle = trackTaskChanges<Task>(queryClient, ids);
    try {
      const response = await apiClient.patch<SetCompletionResponse>('/api/tasks/completion', {
        ids: taskIds,
        completed,
      });
      const updated = new Map(response.tasks.map((task) => [task.id, task]));
      await settle((old) => {
        const merged = old.map((task) => updated.get(task.id) ?? task);
        const known = new Set(merged.map((task) => task.id));
        const created = response.next_occurrences.filter((task) => !known.has(task.id));
        return created.length > 0 ? sortTasks([...merged, ...created]) : merged;
      });
      return response.next_occurrences;
    } catch (err) {
      await settle(old =>
        old.map((task) =>
          previous.has(task.id) ? { ...task, completed: previous.get(task.id) as boolean } : task,
        ),
      );
      throw err;
    }
  }, [token, user?.id, queryClient]);

  const setTasksOrder = useCallback(async (
    taskIds: string[],
    options?: { after?: Promise<unknown> },
  ) => {
    if (!token || taskIds.length === 0) return;

    const after = options?.after?.catch(() => undefined);
    await orderQueue.save(taskIds, async () => {
      await after;
      // The route takes up to ORDER_CHUNK ids at a time, placed from `offset`
      for (let offset = 0; offset < taskIds.length; offset += ORDER_CHUNK) {
        await apiClient.patch('/api/tasks/order', {
          ids: taskIds.slice(offset, offset + ORDER_CHUNK),
          offset,
        });
      }
    }, taskDateGroup(new Date(), weekStartsOn));
  }, [token, orderQueue, weekStartsOn]);

  // ── Sub-task functions ────────────────────────────────────────────────────

  const fetchSubTasks = useCallback(async (taskId: string) => {
    if (!token) return;
    try {
      const data = await apiClient.get<SubTask[]>(`/api/tasks/${taskId}/subtasks`);
      setSubtasksByTaskId(prev => ({ ...prev, [taskId]: data }));
    } catch { /* ignore */ }
  }, [token]);

  const createSubTask = useCallback(async (taskId: string, title: string): Promise<SubTask> => {
    if (!token) throw new Error('No authentication token');
    const newSubTask = await apiClient.post<SubTask>(`/api/tasks/${taskId}/subtasks`, { title });
    setSubtasksByTaskId(prev => ({
      ...prev,
      [taskId]: [...(prev[taskId] ?? []), newSubTask],
    }));
    return newSubTask;
  }, [token]);

  const updateSubTask = useCallback(async (taskId: string, subtaskId: string, title: string) => {
    if (!token) return;
    const updated = await apiClient.put<SubTask>(`/api/tasks/${taskId}/subtasks/${subtaskId}`, { title });
    setSubtasksByTaskId(prev => ({
      ...prev,
      [taskId]: (prev[taskId] ?? []).map(s => s.id === subtaskId ? updated : s),
    }));
  }, [token]);

  const toggleSubTask = useCallback(async (taskId: string, subtaskId: string) => {
    if (!token) return;
    setSubtasksByTaskId(prev => ({
      ...prev,
      [taskId]: (prev[taskId] ?? []).map(s =>
        s.id === subtaskId ? { ...s, completed: !s.completed } : s,
      ),
    }));
    try {
      const updated = await apiClient.patch<SubTask>(`/api/tasks/${taskId}/subtasks/${subtaskId}/toggle`);
      setSubtasksByTaskId(prev => ({
        ...prev,
        [taskId]: (prev[taskId] ?? []).map(s => s.id === subtaskId ? updated : s),
      }));
    } catch {
      setSubtasksByTaskId(prev => ({
        ...prev,
        [taskId]: (prev[taskId] ?? []).map(s =>
          s.id === subtaskId ? { ...s, completed: !s.completed } : s,
        ),
      }));
    }
  }, [token]);

  const deleteSubTask = useCallback(async (taskId: string, subtaskId: string) => {
    if (!token) return;
    setSubtasksByTaskId(prev => ({
      ...prev,
      [taskId]: (prev[taskId] ?? []).filter(s => s.id !== subtaskId),
    }));
    try {
      await apiClient.delete(`/api/tasks/${taskId}/subtasks/${subtaskId}`);
    } catch {
      fetchSubTasks(taskId);
    }
  }, [token, fetchSubTasks]);

  // ── Reminder functions ────────────────────────────────────────────────────

  const fetchReminders = useCallback(async (taskId: string) => {
    if (!token) return;
    try {
      const data = await apiClient.get<TaskReminder[]>(`/api/tasks/${taskId}/reminders`);
      setRemindersByTaskId((prev) => ({
        ...prev,
        [taskId]: data.map(taskReminderToDraft),
      }));
    } catch {
      /* ignore */
    }
  }, [token]);

  const replaceReminders = useCallback(async (taskId: string, reminders: TaskReminderDraft[]) => {
    if (!token) throw new Error('No authentication token');

    const configured = reminders.filter(
      (reminder): reminder is ConfiguredReminder => reminder.type !== 'unset',
    );

    setRemindersByTaskId((prev) => ({
      ...prev,
      [taskId]: configured,
    }));

    try {
      const saved = await apiClient.put<TaskReminder[]>(`/api/tasks/${taskId}/reminders`, {
        reminders: configured.map(configuredReminderToApiPayload),
      });
      setRemindersByTaskId((prev) => ({
        ...prev,
        [taskId]: saved.map(taskReminderToDraft),
      }));
    } catch (error) {
      await fetchReminders(taskId);
      throw error;
    }
  }, [token, fetchReminders]);

  const value: TaskContextType = {
    tasks,
    isLoading,
    error,
    fetchTasks,
    createTask,
    updateTask,
    deleteTask,
    undoDeleteTask,
    toggleTaskCompletion,
    setTasksCompleted,
    setTasksOrder,
    subtasksByTaskId,
    fetchSubTasks,
    createSubTask,
    updateSubTask,
    toggleSubTask,
    deleteSubTask,
    remindersByTaskId,
    fetchReminders,
    replaceReminders,
  };

  return (
    <TaskContext.Provider value={value}>
      {children}
    </TaskContext.Provider>
  );
};
