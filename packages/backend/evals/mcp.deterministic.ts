/**
 * OAuth + MCP task and note tools, without the network and without the Jarvi model.
 * Run with a local JWT_SECRET: DATABASE_URL=sqlite::memory: npx ts-node -P tsconfig.eval.json evals/mcp.deterministic.ts
 */
import assert from 'assert/strict';
import { createHash, randomBytes } from 'crypto';
import express from 'express';
import type { AddressInfo } from 'net';
import { initializeDatabase, getDatabase } from '../src/database';
import { t } from '../src/i18n';
import {
  approveAuthorization,
  authenticateMcpBearer,
  createPersonalToken,
  exchangeToken,
  OAuthError,
  registerDynamicClient,
} from '../src/services/mcp/oauth';
import { createTask, listTasks, removeTask } from '../src/services/mcp/tasks';
import { verifyPkce, isAllowedRedirectUri } from '../src/services/mcp/crypto';
import mcpRoutes from '../src/routes/mcpRoutes';
import { markdownToTiptapDoc } from '../src/utils/markdownToTiptapDoc';

// Never write test accounts or notes to the developer’s database.
process.env.DATABASE_URL = 'sqlite::memory:';

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function main(): Promise<void> {
  assert.equal(verifyPkce('abc', createHash('sha256').update('abc').digest('base64url')), true);
  assert.equal(isAllowedRedirectUri('http://evil.example/callback'), false);
  assert.equal(isAllowedRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect'), true);

  await initializeDatabase();
  const db = getDatabase();
  await db.run(
    `INSERT INTO users (id, email, name, password, subscription_status, email_verified)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['user-mcp', 'mcp-test@jarvi.test', 'MCP Test', 'x', 'active', 1],
  );

  const client = await registerDynamicClient({
    client_name: 'Test Client',
    redirect_uris: ['https://example.com/callback'],
    token_endpoint_auth_method: 'none',
  });
  assert.ok(client.client_id);

  const { verifier, challenge } = pkce();
  const approved = await approveAuthorization(
    'user-mcp',
    {
      clientId: client.client_id,
      redirectUri: 'https://example.com/callback',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'xyz',
      scope: 'tasks',
      resource: 'http://localhost:3001/mcp',
    },
    'http://localhost:3001',
  );
  const redirected = new URL(approved.redirectTo);
  assert.equal(redirected.searchParams.get('state'), 'xyz');
  assert.equal(redirected.searchParams.get('iss'), 'http://localhost:3001');
  const code = redirected.searchParams.get('code');
  assert.ok(code);

  const tokens = await exchangeToken({
    grant_type: 'authorization_code',
    code,
    client_id: client.client_id,
    redirect_uri: 'https://example.com/callback',
    code_verifier: verifier,
    resource: 'http://localhost:3001/mcp',
  });
  assert.equal(tokens.token_type, 'Bearer');
  assert.ok(tokens.access_token.startsWith('jarvi_oat_'));

  await assert.rejects(
    () =>
      exchangeToken({
        grant_type: 'authorization_code',
        code,
        client_id: client.client_id,
        redirect_uri: 'https://example.com/callback',
        code_verifier: verifier,
      }),
    (error: unknown) => error instanceof OAuthError && error.code === 'invalid_grant',
  );

  const principal = await authenticateMcpBearer(tokens.access_token, 'http://localhost:3001/mcp');
  assert.equal(principal.userId, 'user-mcp');

  const created = await createTask(principal.userId, {
    title: 'ligar para o cliente',
    dueDate: '2026-10-20',
    priority: 'high',
  });
  assert.equal(created.title, 'Ligar para o cliente');
  const listed = await listTasks(principal.userId, { query: 'cliente' });
  assert.equal(listed.length, 1);
  await removeTask(principal.userId, created.id);

  const personal = await createPersonalToken(principal.userId, 'Cursor');
  const personalPrincipal = await authenticateMcpBearer(personal.token, 'http://localhost:3001/mcp');
  assert.equal(personalPrincipal.clientId, 'jarvi-personal');

  await assert.rejects(
    () => authenticateMcpBearer('not-a-jarvi-token', 'http://localhost:3001/mcp'),
    (error: unknown) => error instanceof OAuthError && error.status === 401,
  );

  const app = express();
  app.use(express.json());
  app.use(mcpRoutes);
  const server = await new Promise<import('http').Server>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  try {
    const metadata = await fetch(`http://127.0.0.1:${port}/.well-known/oauth-authorization-server`);
    const document = (await metadata.json()) as { code_challenge_methods_supported?: string[] };
    assert.equal(metadata.status, 200);
    assert.ok(document.code_challenge_methods_supported?.includes('S256'));

    const anonymous = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('www-authenticate') || '', /oauth-protected-resource/);

    let id = 1;
    async function rpc(token: string, method: string, params = {}, locale = 'pt-BR') {
      const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'X-Jarvi-Locale': locale,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      });
      const body = await response.text();
      assert.equal(response.status, 200, body);
      // The stateless MCP handler can return JSON or a single SSE message.
      return JSON.parse(body.match(/^data: *(.*)$/m)?.[1] ?? body);
    }

    async function toolNames(token: string): Promise<string[]> {
      const { result } = await rpc(token, 'tools/list');
      return result.tools.map((tool: { name: string }) => tool.name);
    }

    async function call(token: string, name: string, args: Record<string, unknown>, locale = 'pt-BR') {
      const { result, error } = await rpc(token, 'tools/call', { name, arguments: args }, locale);
      assert.equal(error, undefined, error?.message);
      assert.equal(result.content[0].type, 'text');
      return { isError: result.isError === true, text: result.content[0].text as string };
    }

    const noteTools = [
      'list_notes', 'get_note', 'create_note', 'update_note', 'pin_note', 'create_tasks_from_note',
      'list_note_versions', 'get_note_version', 'restore_note_version',
    ];
    const names = await toolNames(personal.token);
    assert.ok(names.includes('list_tasks'));
    assert.ok(names.includes('create_task'));
    assert.deepEqual(names.filter((name) => noteTools.includes(name)), []);
    const denied = await rpc(personal.token, 'tools/call', { name: 'list_notes', arguments: {} });
    assert.equal(denied.error?.code, -32602); // The SDK treats an unregistered tool as invalid params.

    const createViaMcp = (args: Record<string, unknown>, locale?: string) =>
      call(personal.token, 'create_task', args, locale);
    const args = { title: 'Revisar orçamento', due_date: '2028-02-29', time: '09:45' };
    const first = await createViaMcp(args);
    assert.equal(first.isError, false, first.text);
    const task = JSON.parse(first.text);
    assert.ok(task.id);
    assert.equal(task.title, args.title);
    assert.equal(task.due_date, args.due_date);
    assert.equal(task.time, args.time);
    assert.equal(task.reminder_created, false);

    const duplicate = await createViaMcp(args);
    assert.equal(duplicate.isError, true);
    assert.match(duplicate.text, /allow_duplicate/);
    const tasks = () => listTasks(principal.userId, { query: args.title });
    assert.deepEqual((await tasks()).map((row) => row.id), [task.id]);
    const confirmed = await createViaMcp({ ...args, allow_duplicate: true });
    assert.equal(confirmed.isError, false, confirmed.text);
    const second = JSON.parse(confirmed.text);
    assert.ok(second.id && second.id !== task.id);

    assert.deepEqual(await createViaMcp({ ...args, due_date: '2027-02-29' }), {
      isError: true, text: t('pt-BR', 'errors.mcp.invalidDueDate'),
    });
    assert.deepEqual(await createViaMcp({ ...args, time: '24:00' }, 'en-US'), {
      isError: true, text: t('en-US', 'errors.mcp.invalidTime'),
    });
    assert.deepEqual((await tasks()).map((row) => row.id).sort(), [task.id, second.id].sort());

    const withNotes = await createPersonalToken(principal.userId, 'Notes', true);
    const extended = await toolNames(withNotes.token);
    for (const name of [...names, ...noteTools]) assert.ok(extended.includes(name), name);

    const noteCall = async (name: string, input: Record<string, unknown>) => {
      const result = await call(withNotes.token, name, input);
      assert.equal(result.isError, false, result.text);
      return JSON.parse(result.text);
    };
    const note = await noteCall('create_note', { title: 'Orçamento', content: 'Primeira versão' });
    assert.ok(note.id && note.updated_at);
    assert.equal(note.title, 'Orçamento');
    const ref = { note_id: note.id };
    const saved = await noteCall('get_note', ref);
    assert.equal(saved.id, note.id);
    assert.equal(saved.title, note.title);
    assert.equal(saved.updated_at, note.updated_at);
    assert.match(saved.content, /Primeira versão/);
    await noteCall('update_note', { ...ref, expected_updated_at: saved.updated_at, append: 'Revisado' });
    const updated = await noteCall('get_note', ref);
    assert.match(updated.content, /Primeira versão[\s\S]*Revisado/);

    const { versions } = await noteCall('list_note_versions', ref);
    assert.equal(versions.length, 1);
    const version = { ...ref, version_id: versions[0].version_id };
    assert.equal((await noteCall('get_note_version', version)).content, saved.content);
    const stale = await call(withNotes.token, 'restore_note_version', {
      ...version, expected_updated_at: saved.updated_at,
    });
    assert.deepEqual(stale, { isError: true, text: t('pt-BR', 'errors.mcp.noteConflict') });
    await noteCall('restore_note_version', { ...version, expected_updated_at: updated.updated_at });
    const restored = await noteCall('get_note', ref);
    assert.equal(restored.content, saved.content);
    await noteCall('update_note', {
      ...ref, expected_updated_at: restored.updated_at, replace: { from: 'Primeira', to: 'Segunda' },
    });
    assert.equal((await noteCall('pin_note', { ...ref, pinned: true })).pinned, true);
    const found = await noteCall('list_notes', { query: 'Segunda versão' });
    assert.deepEqual(found.notes.map((item: { id: string }) => item.id), [note.id]);

    const summary = markdownToTiptapDoc('- [ ] Conferir planilha');
    summary.content[0].content![0].attrs = { stepId: 'mcp-test-step' };
    await db.run('UPDATE notes SET summary = ? WHERE id = ?', [JSON.stringify(summary), note.id]);
    const { next_steps } = await noteCall('get_note', ref);
    const steps = [{ step_id: next_steps[0].step_id }];
    const fromNote = () => noteCall('create_tasks_from_note', { ...ref, steps });
    const initial = (await fromNote()).tasks[0];
    assert.equal(initial.status, 'created');
    assert.equal(initial.title, 'Conferir planilha');
    const repeated = (await fromNote()).tasks[0];
    assert.equal(repeated.status, 'existing');
    assert.equal(repeated.id, initial.id);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('mcp oauth deterministic: ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
