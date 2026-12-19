import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { setSessionToken } from '@/api/client';
import { tasksApi } from '@/api/endpoints';
import type { Task } from '@/types/models';
import { useDeleteTask } from './use-tasks';

const mockToast = jest.fn();
jest.mock('@/ui/toast', () => ({ useToast: () => mockToast }));
jest.mock('@/api/endpoints', () => ({
  tasksApi: { remove: jest.fn(), restore: jest.fn(), create: jest.fn() },
}));

const task: Task = {
  id: 'one', user_id: 'ana', title: 'Private', calendar_export: true,
  time: '09:00', due_date: '2099-01-01', completed: false, created_at: '', updated_at: '',
};

beforeEach(() => {
  jest.clearAllMocks();
  setSessionToken('test');
});

afterEach(() => setSessionToken(null));

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  client.setQueryData(['tasks'], [task]);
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
