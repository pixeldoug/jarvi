import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
import {
  approveAuthorization,
  authenticateMcpBearer,
  authorizationServerMetadata,
  beginAuthorization,
  createPersonalToken,
  disconnectClient,
  exchangeToken,
  personalTokenStatus,
  protectedResourceMetadata,
  readOAuthRequest,
  registerDynamicClient,
  revokePersonalToken,
  wwwAuthenticate,
} from './oauth';

const issuer = 'https://api.example.test';
const resource = `${issuer}/mcp`;
const redirectUri = 'https://client.example.test/callback';
const verifier = 'v'.repeat(48);
const codeChallenge = createHash('sha256').update(verifier).digest('base64url');

async function client() {
  const result = await registerDynamicClient({ client_name: 'Test app', redirect_uris: [redirectUri] });
  return result.client_id;
}

function request(clientId: string, scope: string) {
  return readOAuthRequest({
    client_id: clientId, redirect_uri: redirectUri, code_challenge: codeChallenge, scope, resource,
  });
}

async function authorize(clientId: string, scope: string, notesApproved?: boolean, user = 'ana') {
  const { redirectTo } = await approveAuthorization(user, request(clientId, scope), issuer, notesApproved);
  return exchangeToken({
    grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri,
    code_verifier: verifier, code: new URL(redirectTo).searchParams.get('code'),
    // Repeating a requested scope at exchange must never override what the user granted.
    scope,
  });
}

function refresh(clientId: string, token: string, scope?: string) {
  return exchangeToken({ grant_type: 'refresh_token', client_id: clientId, refresh_token: token, scope });
}

describe('MCP notes consent', () => {
  before(async () => {
    process.env.DATABASE_URL = 'sqlite::memory:';
    await initializeDatabase();
    for (const id of ['ana', 'bia']) {
      await getDatabase().run(
        `INSERT INTO users (id, email, name, password, subscription_status, email_verified)
         VALUES (?, ?, ?, 'x', 'active', 1)`,
        [id, `${id}@jarvi.test`, id],
      );
    }
  });

  after(async () => { await getDatabase().close(); });

  it('advertises both scopes but requests only tasks by default', async () => {
    const id = await client();
    assert.deepEqual(authorizationServerMetadata(issuer).scopes_supported, ['tasks', 'notes']);
    assert.deepEqual(protectedResourceMetadata(issuer).scopes_supported, ['tasks', 'notes']);
    assert.match(wwwAuthenticate(issuer), /scope="tasks"/);
    assert.equal(readOAuthRequest({}).scope, 'tasks');
    const consent = await beginAuthorization(request(id, 'notes  tasks notes'), issuer);
    assert.equal(new URL(consent.redirectTo).searchParams.get('scope'), 'tasks notes');
    for (const invalid of ['notes', 'tasks notestaking', 'tasks notes admin']) {
      await assert.rejects(authorize(id, invalid, true), { code: 'invalid_scope' });
    }
  });

  it('requires both a request and consent, including on clients with an existing notes grant', async () => {
    const id = await client();
    for (const [scope, approved, expected] of [
      ['tasks notes', true, 'tasks notes'],
      ['tasks notes', undefined, 'tasks'],
      ['tasks notes', false, 'tasks'],
      ['tasks', true, 'tasks'],
      ['tasks', undefined, 'tasks'],
    ] as const) {
      const tokens = await authorize(id, scope, approved);
      assert.equal(tokens.scope, expected);
      const principal = await authenticateMcpBearer(tokens.access_token, resource);
      assert.deepEqual(principal.scopes, expected.split(' '));
      assert.equal((await refresh(id, tokens.refresh_token)).scope, expected);
    }
  });

  it('rejects escalation without consuming a refresh token and keeps narrowed grants narrow', async () => {
    const id = await client();
    const initial = await authorize(id, 'tasks notes', true);
    const narrowed = await refresh(id, initial.refresh_token, 'tasks');
    assert.equal(narrowed.scope, 'tasks');
    await assert.rejects(refresh(id, narrowed.refresh_token, 'tasks notes'), { code: 'invalid_scope' });
    const rotated = await refresh(id, narrowed.refresh_token);
    assert.equal(rotated.scope, 'tasks');
    await assert.rejects(refresh(id, narrowed.refresh_token), { code: 'invalid_grant' });
  });

  it('allows only one concurrent rotation of the same refresh token', async () => {
    const id = await client();
    const tokens = await authorize(id, 'tasks notes', true);
    const results = await Promise.allSettled([
      refresh(id, tokens.refresh_token),
      refresh(id, tokens.refresh_token),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.find((result) => result.status === 'rejected')?.reason.code, 'invalid_grant');
  });

  it('merges only active grants for this account and client, including unexpired access tokens', async () => {
    const id = await client();
    const status = async () => (await personalTokenStatus('ana', issuer)).clients.find((c) => c.client_id === id);
    await authorize(id, 'tasks notes', true, 'bia');
    await authorize(id, 'tasks');
    assert.deepEqual((await status())?.scopes, ['tasks']);
    const expanded = await authorize(id, 'tasks notes', true);
    await refresh(id, expanded.refresh_token, 'tasks');
    assert.deepEqual((await status())?.scopes, ['tasks', 'notes']);
    await getDatabase().run(
      "UPDATE mcp_credentials SET expires_at = '2000-01-01' WHERE user_id = ? AND client_id = ? AND scopes = ?",
      ['ana', id, 'tasks notes'],
    );
    assert.deepEqual((await status())?.scopes, ['tasks']);
    await disconnectClient('ana', id);
    assert.equal(await status(), undefined);
  });

  it('keeps personal keys independent and reports only their own scopes', async () => {
    const old = await createPersonalToken('ana', 'Legacy');
    const extra = await createPersonalToken('ana', 'Notes', true);
    assert.deepEqual((await authenticateMcpBearer(old.token, resource)).scopes, ['tasks']);
    assert.deepEqual((await authenticateMcpBearer(extra.token, resource)).scopes, ['tasks', 'notes']);
    const { tokens } = await personalTokenStatus('ana', issuer);
    assert.deepEqual(tokens.find((key) => key.id === old.id)?.scopes, ['tasks']);
    assert.deepEqual(tokens.find((key) => key.id === extra.id)?.scopes, ['tasks', 'notes']);
    await revokePersonalToken('ana', extra.id);
    assert.deepEqual((await personalTokenStatus('ana', issuer)).tokens.map((key) => key.id), [old.id]);
  });
});
