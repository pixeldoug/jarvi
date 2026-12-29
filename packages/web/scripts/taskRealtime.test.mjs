import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { getCurrentWeekUpcomingBounds, getNextWeekBounds, taskDateGroup } from '../src/lib/taskDateGroup.ts';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  applyConfirmedTaskChange, createTaskOrderQueue, insertTaskIfMissing, refreshTaskList, saveTaskEdit, subscribeToTaskRefresh,
  calendarExportKey, pendingCalendarWrites, trackTaskChanges,
} from '../src/contexts/taskRealtime.ts';

function observeTasks(t, queryFn) {
  const client = new QueryClient();
  const socket = new EventEmitter();
  const queryKey = ['tasks'];
  const orderQueue = createTaskOrderQueue(client);
  const observer = new QueryObserver(client, {
    queryKey, queryFn: async () => orderQueue.withPendingOrder(await queryFn()), retry: false, staleTime: 30_000,
  });
  const stop = observer.subscribe(() => {});
  const unsubscribe = subscribeToTaskRefresh(socket, client);
  t.after(() => {
    unsubscribe();
    stop();
    client.clear();
  });
  return { client, socket, unsubscribe, orderQueue, tasks: () => client.getQueryData(queryKey) };
}

function writePreference(client, id, gate, owner = 'ana') {
  const mutation = client.getMutationCache().build(client, {
    mutationKey: [...calendarExportKey(owner), id],
    scope: { id: `calendar-export:${id}` },
    mutationFn: () => gate.promise,
  });
  return mutation.execute(false);
}

it('waits for the final calendar choice on all affected tasks, ignoring other sessions and tasks', async t => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const unrelated = Promise.withResolvers();
  const others = [writePreference(client, 'c', unrelated), writePreference(client, 'd', unrelated, 'bia')];
  assert.equal(pendingCalendarWrites(client, 'ana', ['a', 'b', 'd']), undefined);

  const first = Promise.withResolvers();
  const next = Promise.withResolvers();
  const secondTask = Promise.withResolvers();
  const failed = writePreference(client, 'a', first);
  const saved = writePreference(client, 'b', secondTask);
  let ready = false;
  const waiting = pendingCalendarWrites(client, 'ana', ['a', 'b', 'd']).then(ok => { ready = ok; });
  const latest = writePreference(client, 'a', next);
  first.reject(new Error('earlier click failed'));
  await assert.rejects(failed, /earlier click failed/);
  secondTask.resolve();
  await saved;
  await setImmediate();
  assert.equal(ready, false);
  next.resolve();
  await latest;
  await waiting;
  assert.equal(ready, true);
  unrelated.resolve();
  await Promise.all(others);
});

it('cancels the dependent action on a failed last choice or a cleared session', async () => {
  for (const reset of [false, true]) {
    const client = new QueryClient();
    const gate = Promise.withResolvers();
    const write = writePreference(client, 'a', gate);
    const ready = pendingCalendarWrites(client, 'ana', ['a']);
    if (reset) {
      client.clear();
      gate.resolve();
      await write;
    } else {
      gate.reject(new Error('save failed'));
      await assert.rejects(write, /save failed/);
    }
    assert.equal(await ready, false);
    client.clear();
  }
});

const ranked = (...ids) => ids.map((id, sort_order) => ({ id, sort_order }));

it('settles an edit before a stalled reconciliation and keeps the newer cache on failure', async t => {
  const get = Promise.withResolvers();
  const { client, tasks } = observeTasks(t, () => [{ id: 'a' }]);
  await setImmediate();
  t.mock.method(client, 'invalidateQueries', () => get.promise);
  const warn = t.mock.method(console, 'warn', () => {});
  let settled = false;
  const edit = saveTaskEdit(client, 'a', async () => {
    client.setQueryData(['tasks'], [{ id: 'a', title: 'newer' }]);
    return { id: 'a', title: 'older' };
  }, rows => rows).then(() => { settled = true; });
  await setImmediate();
  assert.equal(settled, true);
  get.reject(new Error('offline'));
  await edit;
  await setImmediate();
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(tasks()[0].title, 'newer');
});

it('reconciles a failed group immediately while preserving newer and unrelated ranks', async t => {
  const first = Promise.withResolvers();
  const last = Promise.withResolvers();
  const rows = ranked('a', 'b', 'c', 'd');
  const { orderQueue, tasks } = observeTasks(t, () => rows);
  await setImmediate();
  const failed = orderQueue.save(['b', 'a'], () => first.promise);
  const next = orderQueue.save(['d', 'c', 'b'], () => last.promise);
  first.reject(new Error('first failed'));
  await assert.rejects(failed, /first failed/);
  await setImmediate();
  assert.deepEqual(tasks().map(row => row.sort_order), [0, 2, 1, 0]);
  last.resolve();
  await next;
  assert.deepEqual(tasks(), rows);
});

it('uses local calendar days for the list and reorder boundaries', () => {
  const today = new Date(2026, 11, 16);
  const group = taskDateGroup(today, 1);
  assert.equal(group({ due_date: '2026-12-27' }), 'proximaSemana');
  assert.equal(group({ due_date: '2026-12-28' }), 'maisTarde');
  assert.equal(group({ due_date: '2026-12-15' }), 'vencidas');
  assert.equal(group({ due_date: '2026-12-16' }), 'hoje');
  assert.equal(group({ due_date: '2026-12-17' }), 'amanha');
  assert.equal(group({ due_date: '2026-12-20' }), 'estaSemana');
  assert.equal(group({ due_date: '2026-12-21' }), 'proximaSemana');
  assert.deepEqual(getCurrentWeekUpcomingBounds(today, 1), { start: '2026-12-18', end: '2026-12-21' });
  assert.deepEqual(getNextWeekBounds(today, 1), { start: '2026-12-21', end: '2026-12-28' });
});

it('keeps pending order inside a week but ignores it after a move to another group', async t => {
  const pending = Promise.withResolvers();
  const group = taskDateGroup(new Date(2026, 11, 15, 12), 1);
  const today = '2026-12-15';
  let rows = ranked('a', 'b').map(row => ({ ...row, due_date: '2026-12-18' }));
  const { orderQueue, tasks, socket } = observeTasks(t, () => rows);
  await setImmediate();
  const save = orderQueue.save(['b', 'a'], () => pending.promise, group);
  rows = [{ ...rows[0], due_date: '2026-12-17' }, { ...rows[1], due_date: today, sort_order: 8 }];
  socket.emit('task:changed');
  await setImmediate();
  assert.deepEqual(tasks().map(row => row.sort_order), [1, 8]);
  pending.resolve();
  await save;
  assert.deepEqual(tasks(), rows);
});

it('keeps cached tasks, including an empty list, when a background GET fails', async t => {
  for (const rows of [[], ranked('a')]) {
    let fail = false;
    const { client, tasks } = observeTasks(t, () => {
      if (fail) throw new Error('offline');
      return rows;
    });
    await setImmediate();
    fail = true;
    await refreshTaskList(client);
    assert.equal(client.getQueryState(['tasks']).status, 'error');
    assert.deepEqual(tasks(), rows);
  }
});

for (const ids of [['a'], ['a', 'b']]) {
  it(`reconciles a late completion PATCH for ${ids.length} task(s) after a calendar move`, async t => {
    const before = ids.map(id => ({ id, title: id, time: '09:00', completed: false }));
    const response = before.map(row => ({ ...row, completed: true }));
    let rows = before;
    let reads = 0;
    const { client, socket, tasks } = observeTasks(t, async () => { reads++; return rows; });
    await setImmediate();
    client.setQueryData(['tasks'], response);
    const settle = trackTaskChanges(client, new Set(ids));
    rows = [{ ...response[0], title: 'Moved', time: '15:00' }, ...before.slice(1)];
    socket.emit('task:changed');
    await setImmediate();
    assert.deepEqual(tasks(), rows);
    rows = [rows[0], ...response.slice(1), { id: 'next' }];
    await settle(() => response);
    await setImmediate();
    assert.deepEqual(tasks(), rows);
    assert.equal(reads, 3);
  });
}

it('does not apply a late completion rollback after a removal or a concurrent edit', async t => {
  let rows = [{ id: 'a', completed: true }, { id: 'b', completed: true }];
  const { client, socket, tasks } = observeTasks(t, async () => rows);
  await setImmediate();
  const settle = trackTaskChanges(client, new Set(['a', 'b']));
  rows = [{ id: 'b', completed: true, time: '13:00' }];
  socket.emit('task:changed');
  await setImmediate();
  await settle(old => old.map(row => ({ ...row, completed: false })));
  assert.deepEqual(tasks(), rows);
});

it('keeps a moved or cancelled task current when an earlier description PUT returns late', async t => {
  const original = { id: 'meeting', title: 'Before', time: '09:00', due_date: '2026-12-16' };
  const edited = { ...original, description: 'Notes' };
  const moved = { ...edited, title: 'After', time: '15:00', due_date: '2026-12-17' };
  let rows = [original];
  let reads = 0;
  const { client, socket, tasks } = observeTasks(t, async () => { reads++; return rows; });
  await setImmediate();
  const save = () => {
    const put = Promise.withResolvers();
    const done = saveTaskEdit(client, original.id, () => put.promise, rows => rows);
    return async response => { put.resolve(response); await done; };
  };
  const finish = save();
  rows = [moved];
  socket.emit('task:changed');
  await setImmediate();
  assert.deepEqual(tasks(), [moved]);
  await finish(edited);
  assert.deepEqual(tasks(), [moved]);
  const finishSecond = save();
  rows = [];
  socket.emit('task:changed');
  await setImmediate();
  await finishSecond(moved);
  assert.deepEqual(tasks(), []);
  assert.equal(reads, 5);
});

it('confirms a task edit without a second GET when only a different row changed', async t => {
  const original = { id: 'one' };
  const saved = { ...original, description: 'Notes' };
  const imported = { id: 'two' };
  let reads = 0;
  const { client, socket, tasks } = observeTasks(t, async () => ++reads === 1 ? [original] : [original, imported]);
  await setImmediate();
  const put = Promise.withResolvers();
  const done = saveTaskEdit(client, original.id, () => put.promise, rows => rows);
  socket.emit('task:changed');
  await setImmediate();
  put.resolve(saved);
  await done;
  assert.deepEqual(tasks(), [saved, imported]);
  assert.equal(reads, 2);
});

it('keeps the latest drag across reconnects and reconciles once after both saves', async t => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let rows = ranked('a', 'b', 'c');
  let reads = 0;
  const { orderQueue, socket, tasks } = observeTasks(t, async () => {
    reads++;
    return rows;
  });
  await setImmediate();
  const writes = [];
  const one = orderQueue.save(['b', 'c', 'a'], async () => {
    writes.push(1);
    await first.promise;
  });
  const two = orderQueue.save(['c', 'a', 'b'], async () => {
    writes.push(2);
    await second.promise;
  });
  rows = [...rows, { id: 'imported', title: 'Calendar' }];
  socket.emit('connect');
  await setImmediate();
  assert.deepEqual(writes, [1]);
  assert.deepEqual(tasks().map(task => task.sort_order), [1, 2, 0, undefined]);
  assert.equal(tasks()[3].title, 'Calendar');
  first.resolve();
  await one;
  await setImmediate();
  assert.deepEqual(writes, [1, 2]);
  assert.equal(reads, 2);
  rows = [...ranked('c', 'a', 'b'), { id: 'imported', title: 'Updated' }];
  second.resolve();
  await two;
  assert.equal(reads, 3);
  assert.deepEqual(tasks(), rows);
  rows = ranked('a', 'b', 'c');
  socket.emit('task:changed');
  await setImmediate();
  assert.deepEqual(tasks(), rows);
});

it('ignores an old reconnect response arriving after the order was saved', async t => {
  const stale = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const rows = [ranked('a', 'b'), stale.promise, ranked('b', 'a')];
  const { orderQueue, socket, tasks } = observeTasks(t, () => rows.shift());
  await setImmediate();
  const save = orderQueue.save(['b', 'a'], () => pending.promise);
  socket.emit('connect');
  await setImmediate();
  pending.resolve();
  await save;
  stale.resolve(ranked('a', 'b'));
  await setImmediate();
  assert.deepEqual(tasks(), ranked('b', 'a'));
  assert.equal(rows.length, 0);
});

it('reconciles a failed order save and accepts the next drag', async t => {
  let rows = ranked('a', 'b');
  const { orderQueue, tasks } = observeTasks(t, async () => rows);
  await setImmediate();
  await assert.rejects(orderQueue.save(['b', 'a'], async () => { throw new Error('order failed'); }), /order failed/);
  assert.deepEqual(tasks(), rows);
  await orderQueue.save(['b', 'a'], async () => { rows = ranked('b', 'a'); });
  assert.deepEqual(tasks(), rows);
});

it('keeps one copy and the newest data when a socket refresh beats the POST response', async (t) => {
  let rows = [{ id: 'first' }];
  const { client, socket, tasks } = observeTasks(t, async () => rows);
  await setImmediate();
  rows = [...rows, { id: 'created', title: 'Revisada' }];
  socket.emit('task:changed');
  await setImmediate();
  const cached = tasks();
  applyConfirmedTaskChange(client, (old) => insertTaskIfMissing(old, { id: 'created', title: 'Original' }));
  assert.equal(tasks(), cached);
  assert.deepEqual(tasks(), rows);
  assert.deepEqual(insertTaskIfMissing(rows, { id: 'restored' }, 1).map(t => t.id), ['first', 'restored', 'created']);
  assert.deepEqual(insertTaskIfMissing(undefined, rows[0]), [rows[0]]);
});

it('rejects a late socket GET after a confirmed creation and reconciles the concurrent import', async (t) => {
  const old = { id: 'first' };
  const imported = { id: 'calendar' };
  const created = { id: 'new' };
  const stale = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const responses = [Promise.resolve([old]), stale.promise, fresh.promise];
  const { client, socket, tasks } = observeTasks(t, () => responses.shift());
  await setImmediate();
  socket.emit('task:changed');
  applyConfirmedTaskChange(client, (rows) => insertTaskIfMissing(rows, created));
  stale.resolve([old, imported]);
  await setImmediate();
  assert.deepEqual(tasks(), [old, created]);
  fresh.resolve([old, imported, created]);
  await setImmediate();
  assert.deepEqual(tasks(), [old, imported, created]);
  assert.equal(responses.length, 0);
});

it('loads changes missed before the first connect and during reconnect, even with a fresh cache', async (t) => {
  let rows = [];
  const { socket, tasks, unsubscribe } = observeTasks(t, async () => rows);
  await setImmediate();
  assert.deepEqual(tasks(), []);
  // A background import finished, but the opening sync returned no changes.
  rows = ['first'];
  socket.emit('connect');
  await setImmediate();
  assert.deepEqual(tasks(), ['first']);
  socket.emit('disconnect');
  rows = ['second'];
  socket.emit('connect');
  await setImmediate();
  assert.deepEqual(tasks(), ['second']);
  rows = ['third'];
  socket.emit('task:changed');
  await setImmediate();
  assert.deepEqual(tasks(), ['third']);
  unsubscribe();
  rows = [];
  socket.emit('connect');
  socket.emit('task:changed');
  await setImmediate();
  assert.deepEqual(tasks(), ['third']);
});

it('refreshes after a calendar sync without a socket even if the initial GET is still pending', async (t) => {
  const initial = Promise.withResolvers();
  let calls = 0;
  const { client, tasks, unsubscribe } = observeTasks(t, () =>
    ++calls === 1 ? initial.promise : Promise.resolve([{ id: 'imported' }]));
  unsubscribe();
  const refresh = refreshTaskList(client);
  await setImmediate();
  assert.equal(calls, 2);
  await refresh;
  assert.deepEqual(tasks(), [{ id: 'imported' }]);
  initial.resolve([]);
  await setImmediate();
  assert.deepEqual(tasks(), [{ id: 'imported' }]);
});

it('ignores a stale first GET that finishes after the post-connect refresh', async (t) => {
  let finishInitial;
  const initial = new Promise((resolve) => { finishInitial = resolve; });
  let calls = 0;
  const { socket, tasks } = observeTasks(t, () => ++calls === 1 ? initial : Promise.resolve(['new']));
  socket.emit('connect');
  await setImmediate();
  assert.equal(calls, 2);
  assert.deepEqual(tasks(), ['new']);
  finishInitial([]);
  await setImmediate();
  assert.deepEqual(tasks(), ['new']);
});
