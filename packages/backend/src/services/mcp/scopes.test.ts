import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
import * as store from './store';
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

  it('lets clients discover both scopes but defaults a missing request to tasks', async () => {
    const id = await client();
    assert.deepEqual(authorizationServerMetadata(issuer).scopes_supported, ['tasks', 'notes']);
    assert.deepEqual(protectedResourceMetadata(issuer).scopes_supported, ['tasks', 'notes']);
    // The MCP SDK takes the challenge's scope before the metadata (SEP-835).
    assert.equal(wwwAuthenticate(issuer), `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`);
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

  it('binds authorization and refresh to this MCP resource, including when initially omitted', async () => {
    const id = await client();
    const wrong = 'https://other.example.test/mcp';
    const params = request(id, 'tasks notes');
    await assert.rejects(
      approveAuthorization('ana', { ...params, resource: wrong }, issuer, true),
      { code: 'invalid_target' },
    );
    const { redirectTo } = await approveAuthorization('ana', { ...params, resource: null }, issuer, true);
    const tokens = await exchangeToken({
      grant_type: 'authorization_code', client_id: id, redirect_uri: redirectUri,
      code_verifier: verifier, code: new URL(redirectTo).searchParams.get('code'), resource: resource + '/',
    });
    await assert.rejects(authenticateMcpBearer(tokens.access_token, wrong), { code: 'invalid_token' });
    await assert.rejects(exchangeToken({
      grant_type: 'refresh_token', client_id: id, refresh_token: tokens.refresh_token, resource: wrong,
    }), { code: 'invalid_target' });
    assert.equal((await refresh(id, tokens.refresh_token)).scope, 'tasks notes');
  });

  it('disconnects pending codes and concurrent rotations for this account only', async () => {
    const id = await client();
    const ana = await authorize(id, 'tasks notes', true);
    const bia = await authorize(id, 'tasks notes', true, 'bia');
    const pending = await approveAuthorization('ana', request(id, 'tasks notes'), issuer, true);
    const [rotation] = await Promise.allSettled([
      refresh(id, ana.refresh_token),
      disconnectClient('ana', id),
    ]);
    if (rotation.status === 'fulfilled') {
      await assert.rejects(authenticateMcpBearer(rotation.value.access_token, resource), { code: 'invalid_token' });
      await assert.rejects(refresh(id, rotation.value.refresh_token), { code: 'invalid_grant' });
    } else {
      assert.equal(rotation.reason.code, 'invalid_grant');
    }
    await assert.rejects(exchangeToken({
      grant_type: 'authorization_code', client_id: id, redirect_uri: redirectUri,
      code_verifier: verifier, code: new URL(pending.redirectTo).searchParams.get('code'),
    }), { code: 'invalid_grant' });
    await assert.rejects(authenticateMcpBearer(ana.access_token, resource), { code: 'invalid_token' });
    assert.equal((await refresh(id, bia.refresh_token)).scope, 'tasks notes');
  });

  it('keeps the old grant and no partial access token on a failed rotation', async () => {
    const id = await client();
    const tokens = await authorize(id, 'tasks notes', true);
    const db = getDatabase();
    await db.exec(`CREATE TRIGGER reject_refresh BEFORE INSERT ON mcp_credentials
      WHEN NEW.kind = 'refresh' BEGIN SELECT RAISE(ABORT, 'blocked'); END`);
    try {
      await assert.rejects(refresh(id, tokens.refresh_token), /blocked/);
    } finally {
      await db.exec('DROP TRIGGER reject_refresh');
    }
    const row = await db.get('SELECT COUNT(*) AS count FROM mcp_credentials WHERE client_id = ?', [id]);
    assert.equal(row.count, 2);
    assert.equal((await refresh(id, tokens.refresh_token)).scope, 'tasks notes');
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

  it('enforces the personal key limit across simultaneous requests', async () => {
    const keys = await Promise.allSettled(
      Array.from({ length: 11 }, (_, index) => createPersonalToken('bia', String(index), true)),
    );
    assert.equal(keys.filter((key) => key.status === 'fulfilled').length, 10);
    assert.equal(keys.find((key) => key.status === 'rejected')?.reason.key, 'errors.mcp.tokenLimit');
    assert.equal((await personalTokenStatus('bia', issuer)).tokens.length, 10);
  });

  it('allows simultaneous first registrations of the same metadata client', async () => {
    const metadata = { clientId: 'https://example.test/client.json', clientName: 'SDK', redirectUris: [redirectUri] };
    await Promise.all([store.upsertOAuthClient(metadata), store.upsertOAuthClient(metadata)]);
    assert.equal((await store.getOAuthClient(metadata.clientId))?.client_name, 'SDK');
  });

  it('rechecks the account inside the transaction before issuing a code or personal key', async (t) => {
    const id = await client();
    const db = getDatabase();
    await db.run(`INSERT INTO users (id, email, name, password, subscription_status, email_verified)
      VALUES ('gone', 'gone@jarvi.test', 'Gone', 'x', 'active', 1)`);
    const read = store.getAccount;
    t.mock.method(store, 'getAccount', async (userId: string) => {
      const account = await read(userId);
      assert.ok(account);
      // The deletion commits after the initial account check, before issuance.
      await db.run('DELETE FROM users WHERE id = ?', [userId]);
      return account;
    });
    await assert.rejects(approveAuthorization('gone', request(id, 'tasks notes'), issuer, true),
      { key: 'errors.mcp.accountNotFound' });
    assert.equal(await db.get("SELECT 1 FROM oauth_authorization_codes WHERE user_id = 'gone'"), undefined);
    await db.run(`INSERT INTO users (id, email, name, password, subscription_status, email_verified)
      VALUES ('gone', 'gone@jarvi.test', 'Gone', 'x', 'active', 1)`);
    await assert.rejects(createPersonalToken('gone', 'Notes', true), { key: 'errors.mcp.accountNotFound' });
    assert.equal(await db.get("SELECT 1 FROM mcp_credentials WHERE user_id = 'gone'"), undefined);
  });
});
