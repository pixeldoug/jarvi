import { randomUUID } from 'crypto';
import { isAllowedRedirectUri, isPublicHttpsUrl } from './crypto';
import { getOAuthClient, parseRedirectUris, upsertOAuthClient } from './store';

export interface ResolvedClient {
  clientId: string;
  name: string;
  redirectUris: string[];
}

const metadataCache = new Map<string, { at: number; client: ResolvedClient }>();
const CACHE_MS = 10 * 60 * 1000;

// Anyone can register a client, and its name is shown on our consent screen,
// so a name that reads as "Jarvi" (any case, spacing or 1/l/! for the i) would
// pass a phishing client off as us.
const IMPERSONATES_JARVI = /j[\W_]*a[\W_]*r[\W_]*v[\W_]*[i1l!|]/i;

function clientName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
  if (IMPERSONATES_JARVI.test(cleaned.normalize('NFKC'))) return fallback;
  return cleaned || fallback;
}

function hostLabel(clientId: string): string {
  try {
    return new URL(clientId).host;
  } catch {
    return 'Aplicativo';
  }
}

function supportsPublicClient(metadata: Record<string, unknown>): boolean {
  // With CIMD, the plural list declares capabilities. The legacy singular
  // field may prefer private_key_jwt even when public PKCE is supported.
  const methods = metadata.token_endpoint_auth_methods_supported;
  if (methods === undefined) return metadata.token_endpoint_auth_method === 'none';
  return Array.isArray(methods) &&
    methods.every((method) => typeof method === 'string' && method.length > 0) &&
    methods.includes('none');
}

async function fetchMetadataDocument(
  clientId: string,
): Promise<{ client_name?: unknown; redirect_uris: unknown[] } | null> {
  if (clientId.includes('#') || !(await isPublicHttpsUrl(clientId))) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(clientId, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'Jarvi-MCP' },
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (text.length > 65536) return null;
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (record.client_id !== clientId || !supportsPublicClient(record)) return null;
    if (!Array.isArray(record.redirect_uris)) return null;
    return { client_name: record.client_name, redirect_uris: record.redirect_uris as unknown[] };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMetadataClient(clientId: string): Promise<ResolvedClient | null> {
  const cached = metadataCache.get(clientId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.client;
  const document = await fetchMetadataDocument(clientId);
  if (!document) return null;
  const redirectUris = document.redirect_uris.filter(
    (uri): uri is string => typeof uri === 'string' && isAllowedRedirectUri(uri),
  );
  if (redirectUris.length === 0) return null;
  const client: ResolvedClient = {
    clientId,
    name: clientName(document.client_name, hostLabel(clientId)),
    redirectUris,
  };
  metadataCache.set(clientId, { at: Date.now(), client });
  await upsertOAuthClient({
    clientId,
    clientName: client.name,
    redirectUris,
  });
  return client;
}

export async function resolveOAuthClient(clientId: string): Promise<ResolvedClient | null> {
  if (!clientId || clientId.length > 512) return null;
  // Stored CIMD rows label existing connections. They must not authorize a
  // URL whose current metadata is missing or no longer valid.
  if (clientId.startsWith('https://')) return resolveMetadataClient(clientId);
  const stored = await getOAuthClient(clientId);
  if (!stored) return null;
  const redirectUris = parseRedirectUris(stored.redirect_uris).filter(isAllowedRedirectUri);
  if (redirectUris.length === 0) return null;
  return {
    clientId,
    name: clientName(stored.client_name, 'Aplicativo'),
    redirectUris,
  };
}

export async function registerOAuthClient(input: {
  clientName: unknown;
  redirectUris: unknown;
  tokenEndpointAuthMethod: unknown;
}): Promise<ResolvedClient> {
  if (
    input.tokenEndpointAuthMethod != null &&
    input.tokenEndpointAuthMethod !== 'none'
  ) {
    throw new Error('unsupported_auth_method');
  }
  if (!Array.isArray(input.redirectUris) || input.redirectUris.length === 0 || input.redirectUris.length > 10) {
    throw new Error('invalid_redirect_uri');
  }
  const redirectUris = input.redirectUris.filter(
    (uri): uri is string => typeof uri === 'string' && isAllowedRedirectUri(uri),
  );
  if (redirectUris.length !== input.redirectUris.length) {
    throw new Error('invalid_redirect_uri');
  }
  const clientId = randomUUID();
  const name = clientName(input.clientName, 'Aplicativo');
  await upsertOAuthClient({ clientId, clientName: name, redirectUris });
  return { clientId, name, redirectUris };
}
