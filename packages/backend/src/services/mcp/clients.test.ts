import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it, type TestContext } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
import { registerOAuthClient, resolveOAuthClient } from './clients';
import { approveAuthorization, authorizationServerMetadata, exchangeToken, readOAuthRequest } from './oauth';
import { upsertOAuthClient } from './store';

// TEST-NET address avoids DNS. Every metadata request is intercepted locally.
const base = 'https://192.0.2.1/oauth';
const redirectUri = 'https://assistant.example.test/callback';
const issuer = 'https://api.example.test';

function mockMetadata(t: TestContext, document: Record<string, unknown>) {
  return t.mock.method(globalThis, 'fetch', async () => Response.json({
    client_name: 'Assistant',
    redirect_uris: [redirectUri],
    ...document,
  }));
}

describe('MCP OAuth client metadata', () => {
  before(async () => {
    process.env.DATABASE_URL = 'sqlite::memory:';
    await initializeDatabase();
    await getDatabase().run(
      `INSERT INTO users (id, email, name, password, subscription_status, email_verified)
       VALUES ('ana', 'ana@example.test', 'Ana', 'x', 'active', 1)`,
    );
  });

  after(async () => { await getDatabase().close(); });

  it('accepts public PKCE when the supported methods include none despite a different preference', async (t) => {
    const clientId = `${base}/client.json`;
    mockMetadata(t, {
      client_id: clientId,
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
      token_endpoint_auth_method: 'private_key_jwt',
    });
    const server = authorizationServerMetadata(issuer);
    assert.deepEqual(server.token_endpoint_auth_methods_supported, ['none']);
    assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
    const verifier = 'v'.repeat(48);
    const request = readOAuthRequest({
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    await assert.rejects(approveAuthorization('ana', { ...request, codeChallenge: '' }, issuer),
      { code: 'invalid_request' });
    const { redirectTo } = await approveAuthorization('ana', request, issuer);
    const result = await exchangeToken({
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      code: new URL(redirectTo).searchParams.get('code'),
    });
    assert.equal(result.token_type, 'Bearer');
  });

  it('requires the exact requested client_id and rejects fragments before fetching', async (t) => {
    const id = `${base}/legacy.json`;
    const doc: Record<string, unknown> = { token_endpoint_auth_method: 'none' };
    const fetch = mockMetadata(t, doc);
    for (const suffix of ['#name', '#']) {
      assert.equal(await resolveOAuthClient(id + suffix), null);
    }
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(await resolveOAuthClient(id), null);
    doc.client_id = id;
    assert.equal(await resolveOAuthClient(id + '?variant=1'), null);
    assert.deepEqual(await resolveOAuthClient(id), {
      clientId: id, name: 'Assistant', redirectUris: [redirectUri],
    });
  });

  it('rejects incompatible or malformed metadata even when an old database row exists', async (t) => {
    const clientId = `${base}/old.json`;
    await upsertOAuthClient({ clientId, clientName: 'Old client', redirectUris: [redirectUri] });
    const doc: Record<string, unknown> = { client_id: clientId };
    mockMetadata(t, doc);
    assert.equal(await resolveOAuthClient(clientId), null);
    doc.token_endpoint_auth_method = 'private_key_jwt';
    assert.equal(await resolveOAuthClient(clientId), null);
    doc.token_endpoint_auth_method = 'none';
    for (const methods of [null, 'none', [], [null, 'none'], ['private_key_jwt']]) {
      doc.token_endpoint_auth_methods_supported = methods;
      assert.equal(await resolveOAuthClient(clientId), null);
    }
  });

  it('keeps dynamically registered public clients independent of CIMD', async (t) => {
    const fetch = mockMetadata(t, {});
    for (const tokenEndpointAuthMethod of [undefined, 'none']) {
      const registered = await registerOAuthClient({
        clientName: 'Desktop', redirectUris: [redirectUri], tokenEndpointAuthMethod,
      });
      assert.deepEqual(await resolveOAuthClient(registered.clientId), registered);
    }
    assert.equal(fetch.mock.callCount(), 0);
  });
});
