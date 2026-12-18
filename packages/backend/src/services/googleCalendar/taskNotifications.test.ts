import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { it } from 'node:test';
import * as database from '../../database';
import * as ioManager from '../../utils/ioManager';
import { commitImport, type ImportLease } from './importQueue';
import { calendarTransaction, deleteConnection, getConnection, insertImportedTask, saveConnection } from './store';
import { disableCalendarImports } from './sync';
import { listenForCalendarTasks, retryCalendarTaskNotifications } from './taskNotifications';

it('rolls back the cursor when pg_notify fails and emits only once after a successful retry', async (t) => {
  const log: string[] = [];
  let failPublish = true;
  const client = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes('pg_notify')) {
        log.push('notify');
        assert.equal(params[0], 'jarvi_calendar_tasks');
        const payload = JSON.parse(String(params[1]));
        assert.equal(payload.userId, 'ana');
        assert.deepEqual(Object.keys(payload).sort(), ['instanceId', 'userId']);
        if (failPublish) throw new Error('synthetic publish failure');
      } else if (sql.includes('INSERT INTO tasks')) log.push('insert');
      else if (sql.includes('SET sync_token')) log.push('cursor');
      else if (sql.includes('FOR UPDATE')) log.push('lock');
      else log.push(sql);
      return { rowCount: 1 };
    },
    release: () => log.push('release'),
  };
  t.mock.method(database, 'isPostgreSQL', () => true);
  t.mock.method(database, 'getPool', () => ({ connect: async () => client }));
  t.mock.method(ioManager, 'hasIO', () => true);
  t.mock.method(ioManager, 'getIO', () => ({
    to: (room: string) => ({ emit: (event: string) => log.push(room + ' ' + event) }),
  }));
  const lease: ImportLease = {
    user_id: 'ana', lease_id: 'lease', connected_at: 'grant', revision: 1,
    attempts: 0, full_run: false, sync_token: null, window_key: null, watch_due: 0,
  };
  const importBatch = (ids: string[]) => calendarTransaction('ana', async () => {
    for (const id of ids) {
      await insertImportedTask('ana', id, { title: 'Consulta', dueDate: '2026-12-16', time: null });
    }
    await commitImport(lease, 'window', 'next');
  });
  const writes = ['BEGIN', 'lock', 'insert', 'insert', 'cursor', 'notify'];
  await assert.rejects(importBatch(['one', 'two']), /synthetic publish failure/);
  assert.deepEqual(log, [...writes, 'ROLLBACK', 'release']);
  log.length = 0;
  failPublish = false;
  await importBatch(['one', 'two']);
  assert.deepEqual(log, [...writes, 'COMMIT', 'release', 'user:ana task:changed']);
  log.length = 0;
  await importBatch([]);
  assert.deepEqual(log, ['BEGIN', 'lock', 'cursor', 'COMMIT', 'release']);
});

for (const action of ['opt-out', 'disconnect', 'account replacement']) {
  it(`commits ${action} and refreshes local tasks even if PostgreSQL cannot publish`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const log: string[] = [];
    const attempts: unknown[][] = [];
    let pending: string | undefined;
    const client = {
      query: async (sql: string, params: unknown[]) => {
        if (sql.includes('INSERT INTO google_calendar_task_notifications')) {
          log.push('queue');
          pending = String(params[1]);
        }
        if (sql.includes('pg_notify')) {
          log.push('notify');
          attempts.push(params);
          if (attempts.length <= 2) throw new Error('synthetic publish failure');
          if (sql.includes('DELETE FROM google_calendar_task_notifications')) pending = undefined;
        }
        if (sql === 'COMMIT' || sql === 'ROLLBACK') log.push(sql);
        if (sql.includes('DELETE FROM tasks')) log.push('cleanup');
        if (sql.includes('DELETE FROM google_calendar_connections')) log.push('disconnect');
        if (sql.includes('SET import_events')) log.push('opt-out');
        if (sql.includes('INSERT INTO google_calendar_connections')) log.push('account replacement');
        const rows = sql.includes('SELECT c.*')
          ? [{ user_id: 'ana', connected_at: 'grant', google_email: 'original@example.test' }]
          : [];
        return { rowCount: 1, rows };
      },
      release: () => {},
    };
    t.mock.method(database, 'isPostgreSQL', () => true);
    t.mock.method(database, 'getPool', () => ({ connect: async () => client, query: client.query }));
    t.mock.method(ioManager, 'hasIO', () => true);
    t.mock.method(ioManager, 'getIO', () => ({
      to: (room: string) => ({ emit: (event: string) => log.push(room + ' ' + event) }),
    }));
    const connection = await getConnection('ana');
    assert.ok(connection);
    let removed: number | null;
    if (action === 'opt-out') removed = await disableCalendarImports(connection);
    else if (action === 'disconnect') removed = await deleteConnection('ana', connection.connectedAt);
    else {
      process.env.JWT_SECRET ??= 'a'.repeat(64);
      removed = await saveConnection('ana', { accessToken: 'new', refreshToken: 'new-r' }, 'other@example.test');
    }
    assert.equal(removed, 1);
    assert.deepEqual(log, [
      ...(action === 'opt-out' ? [action, 'cleanup'] : ['cleanup', action]),
      'queue', 'COMMIT', 'notify', 'user:ana task:changed',
    ]);
    await retryCalendarTaskNotifications();
    assert.ok(pending);
    assert.equal(JSON.parse(pending).userId, 'ana');
    t.mock.timers.tick(10_000);
    await setImmediate();
    assert.equal(pending, undefined);
    assert.deepEqual(attempts, [
      ['jarvi_calendar_tasks', 'ana'], ['jarvi_calendar_tasks', null], ['jarvi_calendar_tasks', null],
    ]);
    assert.equal(log.filter(item => item === 'user:ana task:changed').length, 1);
  });
}

it('refreshes connected sockets after the initial LISTEN and each successful reconnect', async (t) => {
  const log: string[] = [];
  const clients: EventEmitter[] = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(database, 'isPostgreSQL', () => true);
  t.mock.method(database, 'getPool', () => ({
    connect: async () => {
      const client = Object.assign(new EventEmitter(), {
        query: async (query: string) => {
          log.push(query);
          if (clients.length === 2) throw new Error('synthetic LISTEN failure');
        },
        release: () => log.push('released'),
      });
      clients.push(client);
      return client;
    },
  }));
  t.mock.method(ioManager, 'hasIO', () => true);
  t.mock.method(ioManager, 'getIO', () => ({
    local: { emit: (event: string) => log.push('local ' + event) },
    to: (room: string) => ({ emit: (event: string) => log.push(room + ' ' + event) }),
  }));

  const listen = 'LISTEN jarvi_calendar_tasks';
  const message = { channel: 'jarvi_calendar_tasks', payload: JSON.stringify({ instanceId: 'remote', userId: 'ana' }) };
  await listenForCalendarTasks();
  assert.deepEqual(log.splice(0), [listen, 'local task:changed']);
  clients[0].emit('error', new Error('connection lost'));
  clients[0].emit('end');
  clients[0].emit('notification', message);
  t.mock.timers.tick(10_000);
  await setImmediate();
  assert.deepEqual(log, ['released', listen, 'released']);

  t.mock.timers.tick(10_000);
  await setImmediate();
  assert.deepEqual(log, ['released', listen, 'released', listen, 'local task:changed']);
  clients[2].emit('notification', message);
  assert.equal(log.at(-1), 'user:ana task:changed');
  t.mock.timers.tick(10_000);
  await setImmediate();
  assert.equal(clients.length, 3);
});
