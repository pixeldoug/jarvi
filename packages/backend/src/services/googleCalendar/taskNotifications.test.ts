import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { it } from 'node:test';
import * as database from '../../database';
import * as ioManager from '../../utils/ioManager';
import { commitImport, type ImportLease } from './importQueue';
import { calendarTransaction, insertImportedTask } from './store';
import { listenForCalendarTasks } from './taskNotifications';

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
