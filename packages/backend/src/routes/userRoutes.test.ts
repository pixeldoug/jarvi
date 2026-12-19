import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import * as database from '../database';

async function deleteAna(t: TestContext) {
  process.env.JWT_SECRET = 'a'.repeat(64);
  process.env.RESEND_API_KEY = 're_test_placeholder';
  const { default: router } = await import('./userRoutes');
  const { generateToken } = await import('../middleware/auth');
  const stripe = await import('../services/stripeService');
  const calendar = await import('../controllers/googleCalendarController');
  t.mock.method(stripe, 'cancelSubscriptionForDeletion', async () => {});
  // The cleanup deadline can expire with the connection still present.
  t.mock.method(calendar, 'revokeGoogleCalendarAccess', async () => {});
  const token = generateToken({ id: 'ana', name: 'Ana', email: 'ana@example.test' });
  const req = {
    method: 'DELETE', url: '/me', headers: { authorization: 'Bearer ' + token }, localeSource: 'header',
  } as Request;
  const result = await new Promise<{ success: boolean }>((resolve, reject) => {
    const res = { status() { return this; }, json: resolve } as unknown as Response;
    router(req, res, reject);
  });
  assert.equal(result.success, true);
}

it('DELETE /me locks Calendar before deleting tasks and clears MCP grants before the account', async t => {
  const calls: string[] = [];
  const client = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes('google_calendar_connections') && sql.includes('FOR UPDATE')) {
        assert.deepEqual(params, ['ana']);
        calls.push('lock');
      } else if (sql.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        assert.deepEqual(params, ['ana']);
        calls.push('lockAccount');
      } else if (/DELETE FROM (task_subtasks|tasks|google_calendar_connections|oauth_authorization_codes|mcp_credentials|users) /.test(sql)) {
        assert.deepEqual(params, ['ana']);
        calls.push(sql.split(' ')[2]);
      } else if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) calls.push(sql);
      return { rowCount: 1 };
    },
    release: () => calls.push('release'),
  };
  t.mock.method(database, 'isPostgreSQL', () => true);
  t.mock.method(database, 'getPool', () => ({ connect: async () => client }));
  await deleteAna(t);
  assert.deepEqual(calls, [
    'BEGIN', 'lock', 'lockAccount', 'task_subtasks', 'tasks', 'google_calendar_connections',
    'oauth_authorization_codes', 'mcp_credentials', 'users', 'COMMIT', 'release',
  ]);
});

it('DELETE /me removes only that account’s OAuth codes, tokens and private note history', async t => {
  process.env.DATABASE_URL = 'sqlite::memory:';
  const { approveAuthorization, createPersonalToken, registerDynamicClient } = await import('../services/mcp/oauth');
  const { createNote, updateNote } = await import('../services/mcp/notes');
  await database.initializeDatabase();
  const db = database.getDatabase();
  t.after(() => db.close());
  const client = await registerDynamicClient({ redirect_uris: ['https://example.com/callback'] });
  for (const id of ['ana', 'bia']) {
    await db.run(
      "INSERT INTO users (id, email, name, password, subscription_status, email_verified) VALUES (?, ?, ?, 'x', 'active', 1)",
      [id, id + '@example.test', id],
    );
    await createPersonalToken(id, 'Test', true);
    await approveAuthorization(id, {
      clientId: client.client_id, redirectUri: client.redirect_uris[0], codeChallenge: 'a'.repeat(43),
      codeChallengeMethod: 'S256', state: 'test', scope: 'tasks notes', resource: null,
    }, 'https://example.test', true);
    const note = await createNote(id, { title: 'Before' }, 'en-US');
    await updateNote(id, note.id, { title: 'After', expected_updated_at: note.updated_at }, 'en-US');
  }
  await deleteAna(t);
  for (const table of ['mcp_credentials', 'oauth_authorization_codes', 'note_mcp_versions', 'notes']) {
    assert.deepEqual(await db.all(`SELECT user_id FROM ${table}`), [{ user_id: 'bia' }], table);
  }
  assert.ok(await db.get('SELECT 1 FROM oauth_clients WHERE client_id = ?', [client.client_id]));
});
