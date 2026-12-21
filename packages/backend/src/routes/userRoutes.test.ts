import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Request, Response } from 'express';
import * as database from '../database';

it('locks Calendar and notes before deleting tasks and notifies affected recipients after commit in DELETE /me', async t => {
  process.env.JWT_SECRET = 'a'.repeat(64);
  process.env.RESEND_API_KEY = 're_test_placeholder';
  const { default: router } = await import('./userRoutes');
  const { generateToken } = await import('../middleware/auth');
  const stripe = await import('../services/stripeService');
  const calendar = await import('../controllers/googleCalendarController');
  t.mock.method(stripe, 'cancelSubscriptionForDeletion', async () => {});
  // The cleanup deadline can expire with the connection still present.
  t.mock.method(calendar, 'revokeGoogleCalendarAccess', async () => {});
  const calls: string[] = [];
  const tasks = await import('../services/taskInsert');
  t.mock.method(tasks, 'emitTaskEvent', (id: string, event: string, source: string) => {
    calls.push(`${event}:${source}:${id}`);
  });
  const client = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes('google_calendar_connections') && sql.includes('FOR UPDATE')) {
        assert.deepEqual(params, ['ana']);
        calls.push('lock');
      } else if (sql.includes('FROM categories') && sql.includes('ORDER BY id FOR UPDATE')) {
        assert.deepEqual(params, ['ana']);
        calls.push('lock categories');
      } else if (sql.includes('FROM tasks') && sql.includes('ORDER BY id FOR UPDATE')) {
        assert.match(sql, /source_note_id IN/);
        assert.deepEqual(params, ['ana']);
        calls.push('lock tasks');
      } else if (sql.includes('FROM notes') && sql.includes('FOR UPDATE')) {
        assert.deepEqual(params, ['ana']);
        calls.push('lock notes');
      } else if (sql.includes('UPDATE tasks SET source_note_id = NULL')) {
        assert.deepEqual(params, ['ana']);
        calls.push('unlink');
        return { rowCount: 2, rows: [{ user_id: 'bia' }, { user_id: 'bia' }] };
      } else if (/DELETE FROM (task_subtasks|tasks|note_shares|notes|google_calendar_connections) /.test(sql)) {
        calls.push(sql.split(' ')[2]);
      } else if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) calls.push(sql);
      return { rowCount: 1, rows: [] };
    },
    release: () => calls.push('release'),
  };
  t.mock.method(database, 'isPostgreSQL', () => true);
  t.mock.method(database, 'getPool', () => ({ connect: async () => client }));
  const token = generateToken({ id: 'ana', name: 'Ana', email: 'ana@example.test' });
  const req = {
    method: 'DELETE', url: '/me', headers: { authorization: 'Bearer ' + token }, localeSource: 'header',
  } as Request;
  const result = await new Promise<{ success: boolean }>((resolve, reject) => {
    const res = { status() { return this; }, json: resolve } as unknown as Response;
    router(req, res, reject);
  });
  assert.equal(result.success, true);
  assert.deepEqual(calls, [
    'BEGIN', 'lock', 'lock categories', 'lock notes', 'lock tasks', 'task_subtasks', 'tasks',
    'unlink', 'note_shares', 'notes',
    'google_calendar_connections', 'COMMIT', 'release', 'task:changed:notes:bia',
  ]);
});

for (const accountGone of [false, true]) {
  it(`locks recipient tasks before revoking a share, like DELETE /me (account gone: ${accountGone})`, async t => {
    const { unshareNote } = await import('../controllers/noteShareController');
    const tasks = await import('../services/taskInsert');
    const calls: string[] = [];
    t.mock.method(tasks, 'emitTaskEvent', (id: string) => calls.push(`notify ${id}`));
    const client = {
      query: async (sql: string, params: unknown[]) => {
        if (sql.includes('FROM notes')) {
          assert.match(sql, /FOR UPDATE/);
          assert.deepEqual(params, ['note', 'owner']);
          calls.push('lock note');
          return { rows: [{ id: 'note' }] };
        }
        if (sql.includes('FROM tasks')) {
          // A bare FOR UPDATE on this join would also lock the share too soon.
          assert.match(sql, /ORDER BY t\.id FOR UPDATE OF t$/);
          assert.match(sql, /s\.shared_with_user_id = t\.user_id/);
          assert.deepEqual(params, ['share', 'note', 'owner']);
          calls.push('lock tasks');
          return { rows: accountGone ? [] : [{ id: 'task' }] };
        }
        if (sql.includes('DELETE FROM note_shares')) {
          assert.deepEqual(params, ['share', 'note', 'owner']);
          calls.push('delete share');
          return { rows: accountGone ? [] : [{ shared_with_user_id: 'recipient' }] };
        }
        if (sql.includes('UPDATE tasks')) {
          assert.deepEqual(params, ['note', 'recipient']);
          calls.push('unlink');
          return { rowCount: 1 };
        }
        calls.push(sql);
      },
      release: () => calls.push('release'),
    };
    t.mock.method(database, 'isPostgreSQL', () => true);
    t.mock.method(database, 'getPool', () => ({ connect: async () => client }));
    let status = 200;
    const req = { user: { id: 'owner' }, params: { noteId: 'note', shareId: 'share' } } as unknown as Request;
    const res = { status(code: number) { status = code; return this; }, json() {} } as unknown as Response;
    await unshareNote(req, res);
    assert.equal(status, accountGone ? 404 : 200);
    assert.deepEqual(calls, [
      'BEGIN', 'lock note', 'lock tasks', 'delete share', ...(accountGone ? [] : ['unlink']),
      'COMMIT', 'release', ...(accountGone ? [] : ['notify recipient']),
    ]);
  });
}

it('locks the tasks of a shared note in DELETE /me order before unlinking them', async t => {
  const { deleteNote } = await import('../services/noteService');
  const plan = await import('../services/planService');
  const tasks = await import('../services/taskInsert');
  t.mock.method(plan, 'releaseUsage', async () => {});
  const calls: string[] = [];
  t.mock.method(tasks, 'emitTaskEvent', (id: string) => calls.push(`notify ${id}`));
  const client = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes('FOR UPDATE')) {
        assert.deepEqual(params, ['shared']);
        if (sql.includes('FROM tasks')) {
          assert.match(sql, /WHERE source_note_id = \$1 ORDER BY id FOR UPDATE/);
          calls.push('lock tasks');
        } else if (sql.includes('FROM notes')) {
          calls.push('lock note');
        }
      } else if (sql.includes('UPDATE tasks')) {
        assert.deepEqual(params, ['shared']);
        calls.push('unlink');
        return { rows: [{ user_id: 'recipient' }, { user_id: 'recipient' }] };
      } else if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) calls.push(sql);
      return { rows: [] };
    },
    release: () => calls.push('release'),
  };
  t.mock.method(database, 'isPostgreSQL', () => true);
  t.mock.method(database, 'getPool', () => ({ connect: async () => client }));
  await deleteNote('shared');
  assert.deepEqual(calls, [
    'BEGIN', 'lock note', 'lock tasks', 'unlink', 'COMMIT', 'release', 'notify recipient',
  ]);
});
