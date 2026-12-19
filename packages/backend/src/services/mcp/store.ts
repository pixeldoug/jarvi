import { v4 as uuidv4 } from 'uuid';
import { getDatabase, getPool, isPostgreSQL } from '../../database';
import { MCP_SUPPORTED_SCOPES, sha256 } from './crypto';
import { atomic, sqlite, type Rows, type Write } from '../../database/atomic';

export interface OAuthClientRow {
  client_id: string;
  client_name: string | null;
  redirect_uris: string;
  created_at: string;
}

export interface AuthCodeRow {
  code_hash: string;
  client_id: string;
  user_id: string;
  redirect_uri: string;
  code_challenge: string;
  scopes: string;
  resource: string | null;
  expires_at: string;
  used: number;
}

export interface CredentialRow {
  id: string;
  token_hash: string;
  kind: 'access' | 'refresh' | 'personal';
  client_id: string | null;
  user_id: string;
  scopes: string;
  resource: string | null;
  name: string | null;
  expires_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface AccountRow {
  id: string;
  email: string;
  name: string;
}

async function many<T>(text: string, params: unknown[]): Promise<T[]> {
  if (isPostgreSQL()) {
    const result = await getPool().query(text, params);
    return result.rows as T[];
  }
  const rows = await getDatabase().all<T[]>(sqlite(text), params);
  return rows ?? [];
}

async function one<T>(text: string, params: unknown[]): Promise<T | null> {
  const rows = await many<T>(text, params);
  return rows[0] ?? null;
}

async function exec(text: string, params: unknown[]): Promise<number> {
  if (isPostgreSQL()) {
    const result = await getPool().query(text, params);
    return result.rowCount ?? 0;
  }
  const result = await getDatabase().run(sqlite(text), params);
  return result.changes ?? 0;
}

export async function upsertOAuthClient(input: {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
}): Promise<void> {
  await exec(
    `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (client_id) DO UPDATE SET
       client_name = COALESCE(excluded.client_name, oauth_clients.client_name),
       redirect_uris = excluded.redirect_uris`,
    [input.clientId, input.clientName, JSON.stringify(input.redirectUris), new Date().toISOString()],
  );
}

export async function getOAuthClient(clientId: string): Promise<OAuthClientRow | null> {
  return one<OAuthClientRow>(
    'SELECT client_id, client_name, redirect_uris, created_at FROM oauth_clients WHERE client_id = $1',
    [clientId],
  );
}

export function parseRedirectUris(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export async function insertAuthCode(write: Write, input: {
  code: string;
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string;
  resource: string | null;
  expiresAt: string;
}): Promise<void> {
  await write(
    `INSERT INTO oauth_authorization_codes
      (code_hash, client_id, user_id, redirect_uri, code_challenge, scopes, resource, expires_at, used)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0)`,
    [
      sha256(input.code),
      input.clientId,
      input.userId,
      input.redirectUri,
      input.codeChallenge,
      input.scopes,
      input.resource,
      input.expiresAt,
    ],
  );
}

// Serialize exchanges and disconnects on the same user in PostgreSQL. Locking
// just the old grant would let a disconnect miss the newly issued pair.
// SQLite already holds a write lock for the whole transaction.
export async function lockAccount(rows: Rows, userId: string): Promise<boolean> {
  const lock = isPostgreSQL() ? ' FOR UPDATE' : '';
  const accounts = await rows(`SELECT id FROM users WHERE id = $1${lock}`, [userId]);
  return accounts.length > 0;
}

export async function consumeAuthCode(code: string, rows: Rows): Promise<AuthCodeRow | null> {
  const hash = sha256(code);
  const [grant] = await rows<{ user_id: string }>(
    'SELECT user_id FROM oauth_authorization_codes WHERE code_hash = $1 AND used = 0',
    [hash],
  );
  if (!grant || !(await lockAccount(rows, grant.user_id))) return null;
  const [consumed] = await rows<AuthCodeRow>(
    `UPDATE oauth_authorization_codes
       SET used = 1
     WHERE code_hash = $1 AND used = 0 AND expires_at > $2
     RETURNING *`,
    [hash, new Date().toISOString()],
  );
  return consumed ?? null;
}

export async function insertCredential(write: Write, input: {
  rawToken: string;
  kind: CredentialRow['kind'];
  clientId: string | null;
  userId: string;
  scopes: string;
  resource: string | null;
  name: string | null;
  expiresAt: string | null;
}): Promise<{ id: string }> {
  const id = uuidv4();
  await write(
    `INSERT INTO mcp_credentials
      (id, token_hash, kind, client_id, user_id, scopes, resource, name, expires_at, created_at, revoked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL)`,
    [
      id,
      sha256(input.rawToken),
      input.kind,
      input.clientId,
      input.userId,
      input.scopes,
      input.resource,
      input.name,
      input.expiresAt,
      new Date().toISOString(),
    ],
  );
  return { id };
}

export async function findCredential(rawToken: string, rows: Rows = many): Promise<CredentialRow | null> {
  const [row] = await rows<CredentialRow>(
    `SELECT id, token_hash, kind, client_id, user_id, scopes, resource, name, expires_at, created_at, revoked_at
     FROM mcp_credentials WHERE token_hash = $1`,
    [sha256(rawToken)],
  );
  if (!row || row.revoked_at) return null;
  if (row.expires_at && row.expires_at <= new Date().toISOString()) return null;
  return row;
}

export async function revokeCredentialById(id: string, userId: string): Promise<boolean> {
  const changes = await exec(
    `UPDATE mcp_credentials
     SET revoked_at = $1
     WHERE id = $2 AND user_id = $3 AND kind = 'personal' AND revoked_at IS NULL`,
    [new Date().toISOString(), id, userId],
  );
  return changes > 0;
}

export async function consumeRefreshToken(token: string, rows: Rows, write: Write): Promise<CredentialRow | null> {
  const grant = await findCredential(token, rows);
  if (grant?.kind !== 'refresh' || !(await lockAccount(rows, grant.user_id))) return null;
  const now = new Date().toISOString();
  const changes = await write(
    `UPDATE mcp_credentials SET revoked_at = $1
     WHERE id = $2 AND revoked_at IS NULL AND expires_at > $3`,
    [now, grant.id, now],
  );
  return changes ? grant : null;
}

export async function countPersonalTokens(userId: string, rows: Rows): Promise<number> {
  const [row] = await rows<{ count: number | string }>(
    `SELECT COUNT(*) AS count FROM mcp_credentials
     WHERE user_id = $1 AND kind = 'personal' AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > $2)`,
    [userId, new Date().toISOString()],
  );
  return Number(row?.count ?? 0);
}

export async function listPersonalTokens(userId: string): Promise<CredentialRow[]> {
  return many<CredentialRow>(
    `SELECT id, token_hash, kind, client_id, user_id, scopes, resource, name, expires_at, created_at, revoked_at
     FROM mcp_credentials
     WHERE user_id = $1 AND kind = 'personal' AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > $2)
     ORDER BY created_at DESC`,
    [userId, new Date().toISOString()],
  );
}

export interface ConnectedClient {
  client_id: string;
  client_name: string | null;
  connected_at: string;
  scopes: string[];
}

export async function listConnectedClients(userId: string): Promise<ConnectedClient[]> {
  // A client can have several grants. Count an unexpired access token even
  // after its matching refresh token has rotated to a narrower scope.
  const aggregate = isPostgreSQL() ? 'STRING_AGG' : 'GROUP_CONCAT';
  const rows = await many<Omit<ConnectedClient, 'scopes'> & { scopes: string }>(
    `SELECT c.client_id, c.client_name, MIN(t.created_at) AS connected_at, ${aggregate}(t.scopes, ' ') AS scopes
     FROM mcp_credentials t
     JOIN oauth_clients c ON c.client_id = t.client_id
     WHERE t.user_id = $1 AND t.kind IN ('access', 'refresh') AND t.revoked_at IS NULL
       AND (t.expires_at IS NULL OR t.expires_at > $2)
     GROUP BY c.client_id, c.client_name
     ORDER BY connected_at DESC`,
    [userId, new Date().toISOString()],
  );
  return rows.map((row) => {
    const active = new Set(row.scopes.split(' '));
    return { ...row, scopes: MCP_SUPPORTED_SCOPES.filter((scope) => active.has(scope)) };
  });
}

export async function revokeClientAccess(userId: string, clientId: string): Promise<void> {
  await atomic(async (write, rows) => {
    await lockAccount(rows, userId);
    // A pending approval must not let the client reconnect after a disconnect.
    await write(
      'UPDATE oauth_authorization_codes SET used = 1 WHERE user_id = $1 AND client_id = $2 AND used = 0',
      [userId, clientId],
    );
    await write(
      `UPDATE mcp_credentials SET revoked_at = $1
       WHERE user_id = $2 AND client_id = $3 AND revoked_at IS NULL`,
      [new Date().toISOString(), userId, clientId],
    );
  });
}

export async function getAccount(userId: string): Promise<AccountRow | null> {
  return one<AccountRow>('SELECT id, email, name FROM users WHERE id = $1', [userId]);
}
