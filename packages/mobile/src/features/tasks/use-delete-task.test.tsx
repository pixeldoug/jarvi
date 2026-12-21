import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { Alert } from 'react-native';

import { getSessionVersion, setSessionToken } from '@/api/client';
import { tasksApi } from '@/api/endpoints';
import type { Task } from '@/types/models';
import { useTaskEditor } from './use-task-editor';
import { draftFromTask, updateInput } from './task-draft';
import { queryKeys, useDeleteTask, useOpeningTaskSave, useTaskReminders, useTasks, useToggleTask, useUpdateTask } from './use-tasks';

const mockToast = jest.fn();
jest.mock('@/ui/toast', () => ({ useToast: () => mockToast }));
jest.mock('@/api/endpoints', () => ({
  tasksApi: { list: jest.fn(), update: jest.fn(), toggle: jest.fn(), replaceReminders: jest.fn(), remove: jest.fn(), restore: jest.fn(), create: jest.fn(), reminders: jest.fn() },
}));

const task: Task = {
  id: 'one', user_id: 'ana', title: 'Private', calendar_export: true,
  time: '09:00', due_date: '2099-01-01', completed: false, created_at: '', updated_at: '',
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(tasksApi.update).mockReset();
  setSessionToken('test');
});

afterEach(() => setSessionToken(null));

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: 30_000 }, mutations: { gcTime: Infinity } } });
  // Seed the same query function a mounted task list leaves behind.
  jest.mocked(tasksApi.list).mockReset().mockResolvedValue([task]);
  client.setQueryDefaults(queryKeys.tasks, { queryFn: tasksApi.list });
  client.setQueryData(queryKeys.tasks, [task]);
  const hook = await renderHook(useDeleteTask, {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { ...hook, client };
}

it('offers undo after DELETE finishes, including after the detail screen unmounts', async () => {
  const { result, unmount, client } = await setup();
  let respond!: (deleted: { receipt: string }) => void;
  jest.mocked(tasksApi.remove).mockImplementation(() => new Promise(resolve => { respond = resolve; }));
  jest.mocked(tasksApi.restore).mockResolvedValue(task);
  await act(async () => { result.current.remove.mutate(task); });
  await waitFor(() => expect(tasksApi.remove).toHaveBeenCalledWith('one'));
  expect(mockToast).not.toHaveBeenCalled();
  await unmount();
  respond({ receipt: 'one-time' });
  await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
  client.setQueryData(['tasks'], [task]); // A fresh list might arrive before the restore response.
  await act(async () => { mockToast.mock.calls[0]![0].onAction(); });
  await waitFor(() => expect(tasksApi.restore).toHaveBeenCalledWith('one', 'one-time'));
  expect(tasksApi.create).not.toHaveBeenCalled();
  expect(client.getQueryData(['tasks'])).toEqual([task]);
});

it.each([false, true])('reloads reminders after undo inside the cache window (server kept reminders: %s)', async (kept) => {
  const { result, client } = await setup();
  const previous = [{ id: 'old', channel: 'whatsapp', type: 'absolute', scheduledAt: '2099-01-01T08:00' }];
  client.setQueryData(queryKeys.reminders(task.id), previous);
  client.setQueryData(queryKeys.reminders('other'), previous);
  jest.mocked(tasksApi.remove).mockResolvedValue({ receipt: 'one-time' });
  jest.mocked(tasksApi.restore).mockResolvedValue(task);
  jest.mocked(tasksApi.reminders).mockResolvedValue(kept ? [{
    id: 'server', taskId: task.id, userId: task.user_id, channel: 'whatsapp', status: 'pending',
    schedule: { type: 'absolute', scheduledAt: '2099-01-01T08:30' },
    triggerAt: null, sentAt: null, timezone: 'America/Sao_Paulo', createdAt: '', updatedAt: '',
  }] : []);

  await act(async () => { await result.current.remove.mutateAsync(task); });
  await act(async () => { mockToast.mock.calls[0]![0].onAction(); });
  await waitFor(() => expect(client.getQueryData(queryKeys.tasks)).toEqual([task]));

  const reopened = await renderHook(() => useTaskReminders(task.id), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(reopened.result.current.isSuccess).toBe(true));
  expect(reopened.result.current.data).toEqual(kept ? [
    { id: 'server', channel: 'whatsapp', type: 'absolute', scheduledAt: '2099-01-01T08:30' },
  ] : []);
  expect(tasksApi.reminders).toHaveBeenCalledWith(task.id);
  expect(client.getQueryData(queryKeys.reminders('other'))).toEqual(previous);
});

it('keeps cached reminders if the deletion fails', async () => {
  const { result, client } = await setup();
  const key = queryKeys.reminders(task.id);
  client.setQueryData(key, [{ id: 'keep' }]);
  jest.mocked(tasksApi.remove).mockRejectedValueOnce(new Error('offline'));
  await act(async () => { await expect(result.current.remove.mutateAsync(task)).rejects.toThrow('offline'); });
  expect(client.getQueryData(key)).toEqual([{ id: 'keep' }]);
});

it('does not recreate a Calendar task if its receipt is missing', async () => {
  const { result } = await setup();
  jest.mocked(tasksApi.remove).mockResolvedValue(undefined);
  await act(async () => { await result.current.remove.mutateAsync(task); });
  await act(async () => { mockToast.mock.calls[0]![0].onAction(); });
  await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(2));
  expect(tasksApi.create).not.toHaveBeenCalled();
  expect(tasksApi.restore).not.toHaveBeenCalled();
});

it('keeps legacy undo on a server without per-task calendar support', async () => {
  const { result } = await setup();
  jest.mocked(tasksApi.remove).mockResolvedValue(undefined);
  jest.mocked(tasksApi.create).mockResolvedValue({ ...task, id: 'new' });
  await act(async () => { await result.current.remove.mutateAsync({ ...task, calendar_export: undefined }); });
  await act(async () => { mockToast.mock.calls[0]![0].onAction(); });
  await waitFor(() => expect(tasksApi.create).toHaveBeenCalledWith(expect.objectContaining({ title: task.title })));
  expect(tasksApi.restore).not.toHaveBeenCalled();
});

const otherTask = { ...task, id: 'two', user_id: 'bea', title: 'Other account' };

function switchAccount(client: QueryClient) {
  setSessionToken(null);
  client.clear();
  setSessionToken('other');
  client.setQueryData(['tasks'], [otherTask]);
}

it.each(['restore', 'legacy', 'error'])('ignores a late %s response in another session', async (mode) => {
  const { result, client, rerender } = await setup();
  const legacy = mode === 'legacy';
  jest.mocked(tasksApi.remove).mockResolvedValue(legacy ? undefined : { receipt: 'one-time' });
  let finish!: () => void;
  const pending = new Promise<Task>((resolve, reject) => {
    finish = () => mode === 'error' ? reject(new Error('private error')) : resolve(task);
  });
  const save = legacy ? tasksApi.create : tasksApi.restore;
  jest.mocked(save).mockReturnValueOnce(pending);
  await act(async () => {
    await result.current.remove.mutateAsync(legacy ? { ...task, calendar_export: undefined } : task);
    mockToast.mock.calls[0]![0].onAction();
  });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  switchAccount(client);
  await rerender(undefined);
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  await act(async () => { finish(); });
  expect(client.getQueryData(['tasks'])).toEqual([otherTask]);
  expect(invalidate).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledTimes(1);
});

it('discards a late DELETE and does not offer undo in the next session', async () => {
  const { result, client, rerender } = await setup();
  let finish!: () => void;
  jest.mocked(tasksApi.remove).mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ receipt: 'one-time' });
  }));
  await act(async () => { result.current.remove.mutate(task); });
  await waitFor(() => expect(tasksApi.remove).toHaveBeenCalledTimes(1));
  switchAccount(client);
  await rerender(undefined);
  client.setQueryData(queryKeys.reminders(task.id), [{ id: 'next-session' }]);
  await act(async () => { finish(); });
  expect(client.getQueryData(queryKeys.reminders(task.id))).toEqual([{ id: 'next-session' }]);
  expect(mockToast).not.toHaveBeenCalled();
  expect(client.getQueryState(['tasks'])?.isInvalidated).toBe(false);
});

it('cannot use an old undo action after switching accounts', async () => {
  const { result, client, rerender } = await setup();
  jest.mocked(tasksApi.remove).mockResolvedValue({ receipt: 'one-time' });
  await act(async () => { await result.current.remove.mutateAsync(task); });
  switchAccount(client);
  await rerender(undefined);
  await act(async () => { mockToast.mock.calls[0]![0].onAction(); });
  expect(tasksApi.restore).not.toHaveBeenCalled();
  expect(tasksApi.create).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledTimes(1);
});


it.each([true, false])('can revert Calendar to %s after only the reminder request fails', async (initial) => {
  const { client } = await setup();
  const { result } = await renderHook(() => useUpdateTask(task.id), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  let original = draftFromTask({ ...task, calendar_export: initial });
  const submitted = { ...original, calendarExport: !initial };
  jest.mocked(tasksApi.update)
    .mockResolvedValueOnce({ ...task, calendar_export: !initial })
    .mockResolvedValueOnce({ ...task, calendar_export: initial });
  jest.mocked(tasksApi.replaceReminders).mockRejectedValueOnce(new Error('reminders')).mockResolvedValueOnce([]);
  await act(async () => {
    await expect(result.current.mutateAsync(updateInput(original, submitted), [], () => {
      original = submitted;
    })).rejects.toThrow('reminders');
    await result.current.mutateAsync(updateInput(original, { ...submitted, calendarExport: initial }), []);
  });
  expect(tasksApi.update).toHaveBeenNthCalledWith(2, task.id, { calendar_export: initial });
  expect(tasksApi.replaceReminders).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(queryKeys.tasks)).toEqual([{ ...task, calendar_export: initial }]);
});

it.each([false, true])('sends an explicit choice after losing the PUT response (initial %s)', async (initial) => {
  const { client } = await setup();
  const leave = jest.fn();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  let remote = { ...task, calendar_export: initial };
  jest.mocked(tasksApi.update).mockImplementation(async (_id, input) => {
    remote = { ...remote, calendar_export: input.calendar_export ?? remote.calendar_export };
    if (remote.calendar_export !== initial) throw new Error('lost response');
    return remote;
  });
  try {
    const { result, rerender } = await renderHook(() => useTaskEditor(remote, []), {
      wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await act(async () => { result.current.setDraft(draft => ({ ...draft, calendarExport: !initial })); });
    await act(async () => { await result.current.save(leave); });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
    expect(remote.calendar_export).toBe(!initial);
    await rerender(undefined);
    await act(async () => { result.current.setDraft(draft => ({ ...draft, calendarExport: initial })); });
    expect(result.current.dirty).toBe(true);
    await act(async () => { await result.current.save(leave); });
    expect(tasksApi.update).toHaveBeenNthCalledWith(2, task.id, { calendar_export: initial });
    expect(remote.calendar_export).toBe(initial);
    expect(leave).toHaveBeenCalledTimes(1);
  } finally {
    alert.mockRestore();
  }
});

it('clears a time saved by an unconfirmed PUT when re-enabling Calendar', async () => {
  const { client } = await setup();
  const initial = { ...task, time: null };
  const leave = jest.fn();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(tasksApi.update).mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce(initial);
  try {
    const { result } = await renderHook(() => useTaskEditor(initial, []), {
      wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await act(async () => { result.current.setDraft(d => ({ ...d, time: '09:00', calendarExport: false })); });
    await act(async () => { await result.current.save(leave); });
    expect(tasksApi.update).toHaveBeenCalledWith(task.id, { time: '09:00', calendar_export: false });
    await act(async () => { result.current.setDraft(d => ({ ...d, time: null, calendarExport: true })); });
    await act(async () => { await result.current.save(leave); });
    expect(tasksApi.update).toHaveBeenLastCalledWith(task.id, { time: '', calendar_export: true });
    expect(leave).toHaveBeenCalledTimes(1);
  } finally {
    alert.mockRestore();
  }
});

it('retries reverted reminders without rewriting an already confirmed Calendar preference', async () => {
  const { client } = await setup();
  const leave = jest.fn();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(tasksApi.update).mockResolvedValueOnce({ ...task, calendar_export: false });
  jest.mocked(tasksApi.replaceReminders).mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce([]);
  try {
    const { result } = await renderHook(() => useTaskEditor(task, []), {
      wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await act(async () => {
      result.current.setDraft(d => ({
        ...d, calendarExport: false,
        reminders: [{ id: 'one', type: 'absolute', channel: 'whatsapp', scheduledAt: '2099-01-01T08:00' }],
      }));
    });
    await act(async () => { await result.current.save(leave); });
    expect(alert).toHaveBeenCalledTimes(1);
    await act(async () => { result.current.setDraft(d => ({ ...d, reminders: [] })); });
    expect(result.current.dirty).toBe(true);
    await act(async () => { await result.current.save(leave); });
    expect(tasksApi.update).toHaveBeenCalledTimes(1);
    expect(tasksApi.replaceReminders).toHaveBeenNthCalledWith(2, task.id, []);
    expect(leave).toHaveBeenCalledTimes(1);
  } finally {
    alert.mockRestore();
  }
});

it.each(['cancel', 'unmount', 'switch'] as const)('reports a late save failure only in the same session after %s', async (action) => {
  const { client } = await setup();
  const leave = jest.fn();
  const { result, unmount } = await renderHook(() => useTaskEditor(task, []), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  let rejectSave!: (error: Error) => void;
  jest.mocked(tasksApi.update).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectSave = reject; }));
  await act(async () => { result.current.setDraft(draft => ({ ...draft, calendarExport: false })); });
  let pending!: Promise<void>;
  await act(async () => { pending = result.current.save(leave); });
  await waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
  if (action === 'cancel') result.current.dismiss();
  else await unmount();
  if (action === 'switch') switchAccount(client);
  await act(async () => { rejectSave(new Error('offline')); await pending; });
  expect(leave).not.toHaveBeenCalled();
  if (action === 'switch') expect(mockToast).not.toHaveBeenCalled();
  else expect(mockToast).toHaveBeenCalledWith({ message: 'offline' });
});

it.each(['rejected', 'lost', 'saved'] as const)('reopens only after reconciling a %s save', async (mode) => {
  const { client } = await setup();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const first = await renderHook(() => useTaskEditor(task, []), { wrapper });
  let finish!: () => void;
  let reload!: () => void;
  const remote = { ...task, calendar_export: mode === 'rejected' };
  jest.mocked(tasksApi.update).mockReturnValueOnce(new Promise((resolve, reject) => {
    finish = () => mode === 'saved' ? resolve(remote) : reject(new Error(mode));
  })).mockResolvedValueOnce({ ...task, calendar_export: false, time: '11:00' });
  jest.mocked(tasksApi.list).mockResolvedValue([{ ...task, calendar_export: false, time: '11:00' }]).mockImplementationOnce(() => new Promise(resolve => {
    reload = () => resolve([remote]);
  }));
  await act(async () => { first.result.current.setDraft(d => ({ ...d, calendarExport: false })); });
  let saving!: Promise<void>;
  await act(async () => { saving = first.result.current.save(jest.fn()); });
  await waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
  await first.unmount();
  const screen = await renderHook(() => ({ waiting: useOpeningTaskSave(task.id), tasks: useTasks() }), { wrapper });
  expect(screen.result.current.waiting).toBe(true);
  expect(screen.result.current.tasks.data).toEqual([task]);
  await act(async () => { finish(); });
  await waitFor(() => expect(tasksApi.list).toHaveBeenCalledTimes(1));
  expect(screen.result.current.waiting).toBe(true);
  await act(async () => { reload(); await saving; });
  await waitFor(() => expect(screen.result.current.waiting).toBe(false));
  expect(screen.result.current.tasks.data).toEqual([remote]);
  const next = await renderHook(() => useTaskEditor(screen.result.current.tasks.data![0]!, []), { wrapper });
  expect(next.result.current.draft.calendarExport).toBe(remote.calendar_export);
  await act(async () => { next.result.current.setDraft(d => ({ ...d, time: '11:00', calendarExport: false })); });
  await act(async () => { await next.result.current.save(jest.fn()); });
  expect(tasksApi.update).toHaveBeenLastCalledWith(task.id,
    mode === 'rejected' ? { time: '11:00', calendar_export: false } : { time: '11:00' });
});

it('reconciles a lost update after the last task screen closed and before the next editor opens', async () => {
  const { client } = await setup();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const first = await renderHook(() => ({ list: useTasks(), update: useUpdateTask(task.id) }), { wrapper });
  const remote = { ...task, calendar_export: false };
  jest.mocked(tasksApi.list).mockResolvedValue([remote]);
  let loseResponse!: () => void;
  jest.mocked(tasksApi.update).mockReturnValueOnce(new Promise((_resolve, reject) => {
    loseResponse = () => reject(new Error('lost response'));
  }));
  let save!: Promise<void>;
  await act(async () => { save = first.result.current.update.mutateAsync({ calendar_export: false }); });
  await waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
  await first.unmount();
  await act(async () => {
    loseResponse();
    await expect(save).rejects.toThrow('lost response');
  });
  const reopened = await renderHook(() => useTaskEditor(useTasks().data![0]!, []), { wrapper });
  expect(reopened.result.current.draft.calendarExport).toBe(false);
  expect(tasksApi.list).toHaveBeenCalledTimes(1);
});

it.each(['complete', 'delete', 'failed', 'session'] as const)(
  'orders %s after saving the preference even when the editor closes',
  async (action) => {
    const { client, result } = await setup();
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const editor = await renderHook(() => useUpdateTask(task.id), { wrapper });
    const toggle = await renderHook(useToggleTask, { wrapper });
    const saved = { ...task, calendar_export: false };
    let finish!: () => void;
    jest.mocked(tasksApi.update).mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => action === 'failed' ? reject(new Error('offline')) : resolve(saved);
    }));
    jest.mocked(tasksApi.replaceReminders).mockResolvedValue([]);
    jest.mocked(tasksApi.toggle).mockResolvedValue({ ...saved, completed: true, next_occurrence: { ...saved, id: 'next' } });
    jest.mocked(tasksApi.remove).mockResolvedValue({ receipt: 'saved' });
    jest.mocked(tasksApi.restore).mockResolvedValue(saved);

    let saving!: Promise<unknown>;
    await act(async () => {
      saving = editor.result.current.mutateAsync({ calendar_export: false }, []);
    });
    await waitFor(() => expect(tasksApi.update).toHaveBeenCalledWith(task.id, { calendar_export: false }));
    await editor.unmount();
    let dependent!: Promise<unknown>;
    await act(async () => {
      dependent = action === 'delete'
        ? result.current.remove.mutateAsync(task)
        : toggle.result.current.mutateAsync({ task, session: getSessionVersion() });
    });
    expect(tasksApi.toggle).not.toHaveBeenCalled();
    expect(tasksApi.remove).not.toHaveBeenCalled();
    if (action === 'session') switchAccount(client);
    await act(async () => {
      const settled = Promise.allSettled([saving, dependent]);
      finish();
      const outcomes = await settled;
      expect(outcomes[1]?.status).toBe(action === 'failed' || action === 'session' ? 'rejected' : 'fulfilled');
    });
    if (action === 'complete') {
      expect(tasksApi.toggle).toHaveBeenCalledWith(task.id);
      expect(client.getQueryData(queryKeys.tasks)).toContainEqual({ ...saved, id: 'next' });
    } else if (action === 'delete') {
      expect(tasksApi.remove).toHaveBeenCalledWith(task.id);
      await act(async () => { mockToast.mock.calls[0]![0].onAction(); });
      await waitFor(() => expect(client.getQueryData(queryKeys.tasks)).toEqual([saved]));
    } else {
      expect(tasksApi.toggle).not.toHaveBeenCalled();
      expect(tasksApi.replaceReminders).not.toHaveBeenCalled();
      if (action === 'session') expect(client.getQueryData(queryKeys.tasks)).toEqual([otherTask]);
    }
  },
);
