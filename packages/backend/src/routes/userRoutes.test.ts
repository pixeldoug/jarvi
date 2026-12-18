import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Request, Response } from 'express';
import * as database from '../database';

it('locks the Calendar connection before deleting task rows in DELETE /me', async t => {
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
  const client = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes('google_calendar_connections') && sql.includes('FOR UPDATE')) {
        assert.deepEqual(params, ['ana']);
        calls.push('lock');
      } else if (/DELETE FROM (task_subtasks|tasks|google_calendar_connections) /.test(sql)) {
        calls.push(sql.split(' ')[2]);
      } else if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) calls.push(sql);
      return { rowCount: 1 };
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
    'BEGIN', 'lock', 'task_subtasks', 'tasks', 'google_calendar_connections', 'COMMIT', 'release',
  ]);
});
