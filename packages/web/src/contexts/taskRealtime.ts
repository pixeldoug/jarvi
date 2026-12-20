import type { QueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';

const taskList = { queryKey: ['tasks'], exact: true };

export const calendarExportKey = (userId?: string) => ['calendar-export', userId];

// Scheduling, recurrence and undo depend on the server's current preference.
// Wait for the last queued choice per affected task, including paused writes.
// Do not add an async boundary to ordinary optimistic task actions.
export function pendingCalendarWrites(client: QueryClient, userId: string | undefined, ids: readonly string[]) {
  const cache = client.getMutationCache();
  const tasks = new Set(ids);
  const pending = cache.findAll({
    mutationKey: calendarExportKey(userId), status: 'pending',
    predicate: m => tasks.has(m.options.mutationKey?.[2] as string),
  });
  if (!pending.length) return;
  const latest = new Map(pending.map(m => [m.options.mutationKey![2], m]));
  return new Promise<boolean>(resolve => {
    const unsubscribe = cache.subscribe(event => {
      if (event.type !== 'updated' && event.type !== 'removed') return;
      const { mutation } = event;
      const [name, owner, id] = mutation.options.mutationKey ?? [];
      if (name !== 'calendar-export' || owner !== userId || typeof id !== 'string' || !tasks.has(id)) return;
      if (event.type === 'updated' && event.action.type === 'pending') {
        latest.set(id, mutation);
        return;
      }
      if (latest.get(id) !== mutation) return;
      if (event.type === 'updated' && mutation.state.status === 'pending') return;
      latest.delete(id);
      const saved = mutation.state.status === 'success';
      if (saved && latest.size) return;
      unsubscribe();
      resolve(saved);
    });
  });
}

// A list request started before the write may still be on the way. Cancel
// it without rolling back other local changes, then fetch a new snapshot
// so the socket update that caused the old request isn't lost either.
export function applyConfirmedTaskChange<T>(client: QueryClient, update: (tasks: T[]) => T[]): void {
  const state = client.getQueryState(taskList.queryKey);
  const refreshing = state && state.fetchStatus !== 'idle';
  if (refreshing) void client.cancelQueries(taskList, { revert: false, silent: true });
  client.setQueryData<T[]>(taskList.queryKey, (old) => update(old ?? []));
  if (refreshing) void client.invalidateQueries(taskList);
}

// A GET triggered by the socket may already include the POST result.
// Keep the cached row, which can also contain a more recent edit.
export function insertTaskIfMissing<T extends { id: string }>(tasks: T[] = [], task: T, index = tasks.length): T[] {
  if (tasks.some((row) => row.id === task.id)) return tasks;
  const next = [...tasks];
  next.splice(index, 0, task);
  return next;
}

// A calendar sync can finish before the first task GET, even if the socket
// never connects. With no cached data, invalidation alone reuses that GET.
export async function refreshTaskList(client: QueryClient, isActive?: () => boolean): Promise<void> {
  const state = client.getQueryState(taskList.queryKey);
  if (state?.status === 'pending' && state.fetchStatus === 'fetching') {
    await client.cancelQueries(taskList);
    if (isActive && !isActive()) return;
  }
  await client.invalidateQueries(taskList);
}

// The server write is final even if the follow-up GET stalls or fails.
export function refreshTaskListInBackground(client: QueryClient): void {
  void refreshTaskList(client).catch(() => console.warn('Could not refresh the task list'));
}

// Capture the optimistic rows before sending a PUT or PATCH. A socket GET
// can finish first, making both an old response and a rollback unsafe.
export function trackTaskChanges<T extends { id: string }>(client: QueryClient, ids: ReadonlySet<string>) {
  const rows = () => client.getQueryData<T[]>(taskList.queryKey) ?? [];
  const optimistic = new Map(rows().filter(row => ids.has(row.id)).map(row => [row.id, row]));
  return async (apply: (tasks: T[]) => T[]): Promise<void> => {
    const current = rows().filter(row => ids.has(row.id));
    if (current.length !== optimistic.size || current.some(row => optimistic.get(row.id) !== row)) {
      // One fresh read reconciles the entire batch, including recurrences.
      return refreshTaskListInBackground(client);
    }
    applyConfirmedTaskChange<T>(client, apply);
  };
}

export async function saveTaskEdit<T extends { id: string }>(
  client: QueryClient, id: string, save: () => Promise<T>, sort: (rows: T[]) => T[],
): Promise<void> {
  const settle = trackTaskChanges<T>(client, new Set([id]));
  const saved = await save();
  await settle(rows => sort(rows.map(row => row.id === id ? saved : row)));
}

// A reconnect can read the old order while a drag is being saved. Keep
// only the pending ranks over incoming rows, so other changes still show.
export function createTaskOrderQueue<T extends { id: string; sort_order?: number | null; due_date?: string | null }>(client: QueryClient) {
  const ranks = new Map<string, {
    rank: number; owner: symbol; group: string; groupOf: (task: T) => string;
  }>();
  let tail = Promise.resolve();

  function withPendingOrder(tasks: T[]): T[] {
    if (!ranks.size) return tasks;
    return tasks.map(task => {
      const pending = ranks.get(task.id);
      if (!pending || pending.groupOf(task) !== pending.group) return task;
      return { ...task, sort_order: pending.rank };
    });
  }

  async function save(
    ids: string[], persist: () => Promise<void>,
    groupOf: (task: T) => string = task => task.due_date?.split('T')[0] ?? '',
  ): Promise<void> {
    const owner = Symbol();
    const rows = new Map(client.getQueryData<T[]>(taskList.queryKey)?.map(task => [task.id, task]));
    ids.forEach((id, rank) => {
      const task = rows.get(id);
      if (task) ranks.set(id, { rank, owner, group: groupOf(task), groupOf });
    });
    client.setQueryData<T[]>(taskList.queryKey, old => withPendingOrder(old ?? []));

    const write = tail.catch(() => undefined).then(persist);
    tail = write;
    try {
      await write;
    } catch (error) {
      for (const id of ids) {
        if (ranks.get(id)?.owner === owner) ranks.delete(id);
      }
      if (tail !== write) refreshTaskListInBackground(client);
      throw error;
    } finally {
      // Only the last drag reconciles the whole list, including earlier
      // changes to other groups and partially successful chunked writes.
      if (tail === write) {
        ranks.clear();
        await refreshTaskList(client);
      }
    }
  }

  return { save, withPendingOrder };
}

// Socket.IO does not replay changes missed before joining the room.
export function subscribeToTaskRefresh(socket: Socket, client: QueryClient): () => void {
  let active = true;
  const refresh = () => refreshTaskList(client, () => active);

  socket.on('connect', refresh);
  socket.on('task:changed', refresh);
  return () => {
    active = false;
    socket.off('connect', refresh);
    socket.off('task:changed', refresh);
  };
}
