import type { Request } from 'express';
import { requireActiveSubscription } from '../../middleware/requireSubscription';
import {
  MCP_NOTES_SCOPE,
  MCP_SCOPE,
  MCP_SUPPORTED_SCOPES,
  isAllowedRedirectUri,
  randomToken,
  verifyPkce,
} from './crypto';
import { atomic, type Rows, type Write } from '../../database/atomic';
import { registerOAuthClient, resolveOAuthClient } from './clients';
import {
  consumeAuthCode,
  consumeRefreshToken,
  countPersonalTokens,
  findCredential,
  getAccount,
  insertAuthCode,
  insertCredential,
  listConnectedClients,
  listPersonalTokens,
  lockAccount,
  revokeClientAccess,
  revokeCredentialById,
  type ConnectedClient,
} from './store';
import { frontendBaseUrl, mcpResourceUrl, publicBaseUrl, resourcesMatch } from './urls';
import { DEFAULT_LOCALE, t, type Locale, type TranslationKey, type TranslationVars } from '../../i18n';

const CODE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PERSONAL_TOKEN_LIMIT = 10;
/** Stored name of an unnamed personal key (data, shown translated). */
const DEFAULT_TOKEN_NAME = 'Chave';

/**
 * OAuth / MCP error. `code` is the OAuth error code (spec, never translated);
 * `key` is the catalog message for `error_description`, rendered with
 * `describe(locale)`. `message` keeps the pt-BR text for logs.
 */
export class OAuthError extends Error {
  constructor(
    public status: number,
    public code: string,
    public key: TranslationKey,
    public vars?: TranslationVars,
  ) {
    super(t(DEFAULT_LOCALE, key, vars));
  }

  describe(locale: Locale | string | null | undefined): string {
    return t(locale, this.key, this.vars);
  }
}

export interface OAuthRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state: string;
  scope: string;
  resource: string | null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Tasks remain the base grant. Advertising notes must never add them to a grant. */
function grantScope(notesApproved: boolean): string {
  return notesApproved === true ? `${MCP_SCOPE} ${MCP_NOTES_SCOPE}` : MCP_SCOPE;
}

function validatedScope(scope: string): string {
  const requested = new Set(scope.split(' ').filter(Boolean));
  if (!requested.has(MCP_SCOPE) || [...requested].some((s) => s !== MCP_SCOPE && s !== MCP_NOTES_SCOPE)) {
    throw new OAuthError(400, 'invalid_scope', 'errors.mcp.invalidScope');
  }
  return grantScope(requested.has(MCP_NOTES_SCOPE));
}

export function readOAuthRequest(source: Record<string, unknown>): OAuthRequest {
  const resource = asString(source.resource).trim();
  return {
    clientId: asString(source.client_id).trim(),
    redirectUri: asString(source.redirect_uri).trim(),
    codeChallenge: asString(source.code_challenge).trim(),
    codeChallengeMethod: asString(source.code_challenge_method).trim() || 'S256',
    state: asString(source.state).slice(0, 2048),
    scope: asString(source.scope).trim() || MCP_SCOPE,
    resource: resource || null,
  };
}

function authorizationErrorRedirect(
  redirectUri: string,
  issuer: string,
  state: string,
  error: string,
  description: string,
): string {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  url.searchParams.set('iss', issuer);
  if (state) url.searchParams.set('state', state);
  return url.toString();
}

async function validatedClient(request: OAuthRequest, issuer: string) {
  if (!request.clientId) throw new OAuthError(400, 'invalid_request', 'errors.mcp.clientIdRequired');
  if (!isAllowedRedirectUri(request.redirectUri)) {
    throw new OAuthError(400, 'invalid_request', 'errors.mcp.invalidRedirectUri');
  }
  const client = await resolveOAuthClient(request.clientId);
  if (!client) throw new OAuthError(400, 'invalid_client', 'errors.mcp.unknownClient');
  if (!client.redirectUris.includes(request.redirectUri)) {
    throw new OAuthError(400, 'invalid_request', 'errors.mcp.redirectUriNotAllowed');
  }
  if (request.codeChallengeMethod !== 'S256' || request.codeChallenge.length < 43) {
    throw new OAuthError(400, 'invalid_request', 'errors.mcp.pkceRequired');
  }
  if (!resourcesMatch(request.resource, mcpResourceUrl(issuer))) {
    throw new OAuthError(400, 'invalid_target', 'errors.mcp.resourceMismatch');
  }
  return { ...client, scope: validatedScope(request.scope) };
}

export async function beginAuthorization(
  request: OAuthRequest,
  issuer: string,
  locale?: Locale | string | null,
): Promise<{ redirectTo: string }> {
  try {
    const client = await validatedClient(request, issuer);
    const params = new URLSearchParams({
      client_id: request.clientId,
      redirect_uri: request.redirectUri,
      code_challenge: request.codeChallenge,
      code_challenge_method: 'S256',
      scope: client.scope,
      client_name: client.name,
    });
    if (request.state) params.set('state', request.state);
    if (request.resource) params.set('resource', request.resource);
    return { redirectTo: `${frontendBaseUrl()}/oauth/consent?${params.toString()}` };
  } catch (error) {
    if (error instanceof OAuthError && isAllowedRedirectUri(request.redirectUri)) {
      const client = await resolveOAuthClient(request.clientId);
      if (client?.redirectUris.includes(request.redirectUri)) {
        return {
          redirectTo: authorizationErrorRedirect(
            request.redirectUri,
            issuer,
            request.state,
            error.code,
            error.describe(locale),
          ),
        };
      }
    }
    throw error;
  }
}

export async function describeClient(
  clientId: string,
  redirectUri?: string,
): Promise<{ name: string; redirect_host?: string } | null> {
  const client = await resolveOAuthClient(clientId);
  if (!client) return null;
  // Only a registered redirect gets a host: the consent screen shows where the
  // approval code will be sent, and refuses an unregistered one.
  if (redirectUri && client.redirectUris.includes(redirectUri)) {
    return { name: client.name, redirect_host: new URL(redirectUri).host };
  }
  return { name: client.name };
}

async function assertSubscribed(userId: string, email: string, name: string): Promise<void> {
  const req = { user: { id: userId, email, name } } as Request;
  let status = 200;
  await new Promise<void>((resolve, reject) => {
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {
        resolve();
        return this;
      },
    };
    void requireActiveSubscription(
      req,
      res as unknown as Parameters<typeof requireActiveSubscription>[1],
      (err?: unknown) => {
        if (err) reject(err);
        else resolve();
      },
    );
  });
  if (status >= 400) {
    throw new OAuthError(403, 'access_denied', 'errors.mcp.subscriptionRequired');
  }
}

export async function approveAuthorization(
  userId: string,
  request: OAuthRequest,
  issuer: string,
  notesApproved = false,
): Promise<{ redirectTo: string }> {
  const account = await getAccount(userId);
  if (!account) throw new OAuthError(401, 'access_denied', 'errors.mcp.accountNotFound');
  await assertSubscribed(account.id, account.email, account.name);
  const client = await validatedClient(request, issuer);
  const code = randomToken('jarvi_oac');
  await atomic(async (write, rows) => {
    if (!(await lockAccount(rows, userId))) throw new OAuthError(401, 'access_denied', 'errors.mcp.accountNotFound');
    await insertAuthCode(write, {
      code,
      clientId: client.clientId,
      userId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      // Older consent screens forward the URL's scope without showing notes.
      scopes: notesApproved === true ? client.scope : MCP_SCOPE,
      resource: mcpResourceUrl(issuer),
      expiresAt: new Date(Date.now() + CODE_TTL_MS).toISOString(),
    });
  });
  const url = new URL(request.redirectUri);
  url.searchParams.set('code', code);
  url.searchParams.set('iss', issuer);
  if (request.state) url.searchParams.set('state', request.state);
  return { redirectTo: url.toString() };
}

export async function denyAuthorization(
  request: OAuthRequest,
  issuer: string,
  locale?: Locale | string | null,
): Promise<{ redirectTo: string }> {
  const client = await resolveOAuthClient(request.clientId);
  if (!client || !isAllowedRedirectUri(request.redirectUri) || !client.redirectUris.includes(request.redirectUri)) {
    throw new OAuthError(400, 'invalid_request', 'errors.mcp.invalidRedirectUri');
  }
  return {
    redirectTo: authorizationErrorRedirect(
      request.redirectUri,
      issuer,
      request.state,
      'access_denied',
      t(locale, 'errors.mcp.accessDenied'),
    ),
  };
}

interface IssuedTokens {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function issuePair(write: Write, input: {
  userId: string;
  clientId: string;
  resource: string | null;
  scope: string;
}): Promise<IssuedTokens> {
  const accessToken = randomToken('jarvi_oat');
  const refreshToken = randomToken('jarvi_ort');
  const accessExpires = new Date(Date.now() + ACCESS_TTL_MS).toISOString();
  const refreshExpires = new Date(Date.now() + REFRESH_TTL_MS).toISOString();
  await insertCredential(write, {
    rawToken: accessToken,
    kind: 'access',
    clientId: input.clientId,
    userId: input.userId,
    scopes: input.scope,
    resource: input.resource,
    name: null,
    expiresAt: accessExpires,
  });
  await insertCredential(write, {
    rawToken: refreshToken,
    kind: 'refresh',
    clientId: input.clientId,
    userId: input.userId,
    scopes: input.scope,
    resource: input.resource,
    name: null,
    expiresAt: refreshExpires,
  });
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_MS / 1000,
    refresh_token: refreshToken,
    scope: input.scope,
  };
}

export async function exchangeToken(body: Record<string, unknown>): Promise<IssuedTokens> {
  // Consumption and both inserts must succeed together. A failed rotation
  // must not strand the user or leave an unpaired credential behind.
  return atomic((write, rows) => exchangeGrant(body, write, rows));
}

async function exchangeGrant(body: Record<string, unknown>, write: Write, rows: Rows): Promise<IssuedTokens> {
  const grantType = asString(body.grant_type);
  const clientId = asString(body.client_id).trim();
  if (grantType === 'authorization_code') {
    const code = asString(body.code);
    const redirectUri = asString(body.redirect_uri);
    const verifier = asString(body.code_verifier);
    const resource = asString(body.resource).trim();
    const stored = await consumeAuthCode(code, rows);
    if (!stored || stored.client_id !== clientId || stored.redirect_uri !== redirectUri) {
      throw new OAuthError(400, 'invalid_grant', 'errors.mcp.invalidAuthCode');
    }
    if (!verifyPkce(verifier, stored.code_challenge)) {
      throw new OAuthError(400, 'invalid_grant', 'errors.mcp.codeVerifierMismatch');
    }
    if (resource && !resourcesMatch(stored.resource, resource)) {
      throw new OAuthError(400, 'invalid_target', 'errors.mcp.resourceMismatch');
    }
    return issuePair(write, {
      userId: stored.user_id,
      clientId,
      resource: stored.resource,
      scope: validatedScope(stored.scopes),
    });
  }
  if (grantType === 'refresh_token') {
    const refreshToken = asString(body.refresh_token);
    const stored = await consumeRefreshToken(refreshToken, rows, write);
    if (!stored || stored.client_id !== clientId) {
      throw new OAuthError(400, 'invalid_grant', 'errors.mcp.invalidRefreshToken');
    }
    const resource = asString(body.resource).trim();
    if (resource && !resourcesMatch(stored.resource, resource)) {
      throw new OAuthError(400, 'invalid_target', 'errors.mcp.resourceMismatch');
    }
    const granted = validatedScope(stored.scopes);
    const scope = body.scope === undefined ? granted : validatedScope(asString(body.scope).trim());
    if (scope !== granted && scope !== MCP_SCOPE) {
      throw new OAuthError(400, 'invalid_scope', 'errors.mcp.invalidScope');
    }
    return issuePair(write, {
      userId: stored.user_id,
      clientId,
      resource: stored.resource,
      scope,
    });
  }
  throw new OAuthError(400, 'unsupported_grant_type', 'errors.mcp.unsupportedGrant');
}

export async function registerDynamicClient(body: Record<string, unknown>) {
  try {
    const client = await registerOAuthClient({
      clientName: body.client_name,
      redirectUris: body.redirect_uris,
      tokenEndpointAuthMethod: body.token_endpoint_auth_method,
    });
    return {
      client_id: client.clientId,
      client_name: client.name,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    };
  } catch (error) {
    const code = error instanceof Error ? error.message : 'invalid_client_metadata';
    throw new OAuthError(400, code, 'errors.mcp.registerFailed');
  }
}

export interface McpPrincipal {
  userId: string;
  email: string;
  name: string;
  clientId: string;
  scopes: string[];
  expiresAt?: number;
}

export async function authenticateMcpBearer(
  token: string,
  resource: string,
): Promise<McpPrincipal> {
  if (!token.startsWith('jarvi_oat_') && !token.startsWith('jarvi_mcp_')) {
    throw new OAuthError(401, 'invalid_token', 'errors.mcp.invalidToken');
  }
  const credential = await findCredential(token);
  if (!credential || (credential.kind !== 'access' && credential.kind !== 'personal')) {
    throw new OAuthError(401, 'invalid_token', 'errors.mcp.invalidToken');
  }
  if (!credential.scopes.split(' ').includes(MCP_SCOPE)) {
    throw new OAuthError(403, 'insufficient_scope', 'errors.mcp.insufficientScope');
  }
  if (!resourcesMatch(credential.resource, resource)) {
    throw new OAuthError(401, 'invalid_token', 'errors.mcp.tokenWrongResource');
  }
  const account = await getAccount(credential.user_id);
  if (!account) throw new OAuthError(401, 'invalid_token', 'errors.mcp.accountNotFound');
  await assertSubscribed(account.id, account.email, account.name);
  return {
    userId: account.id,
    email: account.email,
    name: account.name,
    clientId: credential.client_id || 'jarvi-personal',
    scopes: credential.scopes.split(' ').filter(Boolean),
    expiresAt: credential.expires_at
      ? Math.floor(new Date(credential.expires_at).getTime() / 1000)
      : undefined,
  };
}

export function authorizationServerMetadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [...MCP_SUPPORTED_SCOPES],
  };
}

export function protectedResourceMetadata(base: string) {
  return {
    resource: mcpResourceUrl(base),
    authorization_servers: [base],
    scopes_supported: [...MCP_SUPPORTED_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Jarvi',
  };
}

export async function createPersonalToken(
  userId: string,
  name: string,
  notesApproved = false,
): Promise<{ token: string; id: string }> {
  const account = await getAccount(userId);
  if (!account) throw new OAuthError(401, 'invalid_token', 'errors.mcp.accountNotFound');
  await assertSubscribed(account.id, account.email, account.name);
  return atomic(async (write, rows) => {
    if (!(await lockAccount(rows, userId))) throw new OAuthError(401, 'invalid_token', 'errors.mcp.accountNotFound');
    const existing = await countPersonalTokens(userId, rows);
    if (existing >= PERSONAL_TOKEN_LIMIT) {
      throw new OAuthError(400, 'invalid_request', 'errors.mcp.tokenLimit', {
        max: PERSONAL_TOKEN_LIMIT,
      });
    }
    const token = randomToken('jarvi_mcp');
    const created = await insertCredential(write, {
      rawToken: token,
      kind: 'personal',
      clientId: null,
      userId,
      scopes: grantScope(notesApproved),
      resource: null,
      name: name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || DEFAULT_TOKEN_NAME,
      expiresAt: null,
    });
    return { token, id: created.id };
  });
}

export async function personalTokenStatus(
  userId: string,
  base: string,
  locale?: Locale | string | null,
): Promise<{
  mcpUrl: string;
  tokens: Array<{ id: string; name: string; createdAt: string; scopes: string[] }>;
  clients: ConnectedClient[];
}> {
  const [tokens, clients] = await Promise.all([
    listPersonalTokens(userId),
    listConnectedClients(userId),
  ]);
  return {
    mcpUrl: mcpResourceUrl(base),
    tokens: tokens.map((token) => ({
      id: token.id,
      // 'Chave' is what createPersonalToken stores for an unnamed key.
      name: !token.name || token.name === DEFAULT_TOKEN_NAME
        ? t(locale, 'common.mcp.defaultTokenName')
        : token.name,
      createdAt: token.created_at,
      scopes: token.scopes.split(' ').filter(Boolean),
    })),
    clients,
  };
}

export async function revokePersonalToken(userId: string, id: string): Promise<boolean> {
  return revokeCredentialById(id, userId);
}

export async function disconnectClient(userId: string, clientId: string): Promise<void> {
  await revokeClientAccess(userId, clientId);
}

export function wwwAuthenticate(base: string): string {
  const metadata = `${base}/.well-known/oauth-protected-resource`;
  // MCP clients prioritize a scope challenge over scopes_supported (SEP-835).
  // Leave discovery to the metadata so optional notes can be requested.
  return `Bearer resource_metadata="${metadata}"`;
}

export function issuerFromRequest(req: Request): string {
  return publicBaseUrl(req);
}
