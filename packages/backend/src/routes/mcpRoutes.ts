import { Router, type Request, type Response } from 'express';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { authenticateToken } from '../middleware/auth';
import {
  approveAuthorization,
  authenticateMcpBearer,
  authorizationServerMetadata,
  beginAuthorization,
  createPersonalToken,
  denyAuthorization,
  describeClient,
  disconnectClient,
  exchangeToken,
  issuerFromRequest,
  OAuthError,
  personalTokenStatus,
  protectedResourceMetadata,
  readOAuthRequest,
  registerDynamicClient,
  revokePersonalToken,
  wwwAuthenticate,
} from '../services/mcp/oauth';
import { allowMcpCall, handleMcpRequest } from '../services/mcp/server';
import { mcpResourceUrl, publicBaseUrl } from '../services/mcp/urls';
import { isProUser } from '../services/planService';
import { t } from '../i18n';
import { getRequestLocale } from '../middleware/locale';

const router = Router();

// Discovery metadata is public. Grants, credentials and account-specific
// tools must not be reused by a browser or intermediary after a scope change.
router.use(['/oauth', '/api/oauth', '/api/mcp', '/mcp'], (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  next();
});

/** A JSON-RPC answer refusing a `tools/call` (single message only), or null for anything else. */
function proToolCallRefusal(body: unknown, text: string): Record<string, unknown> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const message = body as { method?: unknown; id?: unknown };
  if (message.method !== 'tools/call') return null;
  return {
    jsonrpc: '2.0',
    id: message.id ?? null,
    result: { content: [{ type: 'text', text }], isError: true },
  };
}

const oauthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 300 : 2000,
  message: (req: Request) => ({
    error: 'too_many_requests',
    error_description: t(req.locale, 'errors.mcp.tooManyRequests'),
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * OAuth-style errors: `error` is the spec code (clients branch on it) and
 * `error_description` is the message in the request language.
 */
function sendOAuthError(req: Request, res: Response, error: unknown): void {
  if (error instanceof OAuthError) {
    res.status(error.status).json({ error: error.code, error_description: error.describe(req.locale) });
    return;
  }
  console.error('OAuth request failed', error);
  res.status(500).json({ error: 'server_error', error_description: t(req.locale, 'errors.mcp.internal') });
}

function metadata(res: Response, body: unknown): void {
  res.set('Cache-Control', 'public, max-age=300');
  res.json(body);
}

router.get('/.well-known/openai-apps-challenge', (_req, res) => {
  const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
  if (!token) {
    res.status(404).end();
    return;
  }
  res.type('text/plain').send(token);
});

router.get('/.well-known/oauth-protected-resource', (req, res) => {
  metadata(res, protectedResourceMetadata(publicBaseUrl(req)));
});

router.get('/.well-known/oauth-protected-resource/mcp', (req, res) => {
  metadata(res, protectedResourceMetadata(publicBaseUrl(req)));
});

router.get('/.well-known/oauth-authorization-server', (req, res) => {
  metadata(res, authorizationServerMetadata(publicBaseUrl(req)));
});

router.get('/.well-known/oauth-authorization-server/mcp', (req, res) => {
  metadata(res, authorizationServerMetadata(publicBaseUrl(req)));
});

router.get('/oauth/authorize', oauthLimiter, async (req, res) => {
  const request = readOAuthRequest(req.query as Record<string, unknown>);
  if (request.codeChallengeMethod === '' ) request.codeChallengeMethod = 'S256';
  try {
    const result = await beginAuthorization(request, issuerFromRequest(req), req.locale);
    res.redirect(result.redirectTo);
  } catch (error) {
    sendOAuthError(req, res, error);
  }
});

const handleDescribeClient = async (req: Request, res: Response) => {
  const clientId = typeof req.query.client_id === 'string' ? req.query.client_id : '';
  const redirectUri = typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri : undefined;
  const client = await describeClient(clientId, redirectUri);
  if (!client) {
    res.status(404).json({
      error: 'invalid_client',
      error_description: t(req.locale, 'errors.mcp.unknownClient'),
    });
    return;
  }
  res.json(client);
};

router.get('/oauth/client', oauthLimiter, handleDescribeClient);
// Same lookup under /api, which the web app's host proxies to the backend.
router.get('/api/oauth/client', oauthLimiter, handleDescribeClient);

router.post('/oauth/register', oauthLimiter, async (req, res) => {
  try {
    const client = await registerDynamicClient((req.body ?? {}) as Record<string, unknown>);
    res.status(201).json(client);
  } catch (error) {
    sendOAuthError(req, res, error);
  }
});

router.post(
  '/oauth/token',
  oauthLimiter,
  express.urlencoded({ extended: false }),
  async (req, res) => {
    try {
      const tokens = await exchangeToken((req.body ?? {}) as Record<string, unknown>);
      res.json(tokens);
    } catch (error) {
      sendOAuthError(req, res, error);
    }
  },
);

router.post('/api/oauth/approve', authenticateToken, async (req, res) => {
  try {
    const result = await approveAuthorization(
      req.user!.id,
      readOAuthRequest((req.body ?? {}) as Record<string, unknown>),
      issuerFromRequest(req),
      req.body?.notesApproved === true,
    );
    res.json(result);
  } catch (error) {
    sendOAuthError(req, res, error);
  }
});

router.post('/api/oauth/deny', async (req, res) => {
  try {
    const result = await denyAuthorization(
      readOAuthRequest((req.body ?? {}) as Record<string, unknown>),
      issuerFromRequest(req),
      req.locale,
    );
    res.json(result);
  } catch (error) {
    sendOAuthError(req, res, error);
  }
});

router.get('/api/mcp/status', authenticateToken, async (req, res) => {
  try {
    res.json(await personalTokenStatus(req.user!.id, publicBaseUrl(req), req.locale));
  } catch (error) {
    sendOAuthError(req, res, error);
  }
});

router.post('/api/mcp/tokens', authenticateToken, async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const created = await createPersonalToken(req.user!.id, name, req.body?.notesApproved === true);
    res.status(201).json(created);
  } catch (error) {
    sendOAuthError(req, res, error);
  }
});

router.delete('/api/mcp/tokens/:id', authenticateToken, async (req, res) => {
  const removed = await revokePersonalToken(req.user!.id, req.params.id);
  if (!removed) {
    res.status(404).json({
      error: 'not_found',
      error_description: t(req.locale, 'errors.notFound'),
    });
    return;
  }
  res.json({ revoked: true });
});

router.post('/api/mcp/clients/revoke', authenticateToken, async (req, res) => {
  const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId : '';
  if (!clientId) {
    res.status(400).json({
      error: 'invalid_request',
      error_description: t(req.locale, 'errors.mcp.clientIdRequired'),
    });
    return;
  }
  await disconnectClient(req.user!.id, clientId);
  res.json({ revoked: true });
});

router.all('/mcp', async (req: Request, res: Response) => {
  res.append('Access-Control-Expose-Headers', 'WWW-Authenticate');
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  const base = publicBaseUrl(req);
  if (!token) {
    res.set('WWW-Authenticate', wwwAuthenticate(base));
    res.status(401).json({
      error: 'invalid_token',
      error_description: t(req.locale, 'errors.mcp.authRequired'),
    });
    return;
  }
  try {
    const principal = await authenticateMcpBearer(token, mcpResourceUrl(base));
    // Tool errors are relayed to the person by the assistant: X-Jarvi-Locale,
    // else their stored language, else Accept-Language.
    const locale = await getRequestLocale(req, principal.userId);
    if (!allowMcpCall(principal.userId)) {
      res.status(429).json({
        error: 'rate_limited',
        error_description: t(locale, 'errors.mcp.rateLimited'),
      });
      return;
    }
    const auth: AuthInfo = {
      token,
      clientId: principal.clientId,
      scopes: principal.scopes,
      expiresAt: principal.expiresAt,
      resource: new URL(mcpResourceUrl(base)),
      extra: { userId: principal.userId, locale },
    };
    (req as Request & { auth?: AuthInfo }).auth = auth;
    // ChatGPT e Claude are Pro. The connection itself still works (so the
    // app stays installed); each tool call answers that the plan is needed.
    const toolCall = proToolCallRefusal(req.body, t(locale, 'errors.plans.assistantsProRequired'));
    if (toolCall && !(await isProUser(principal.userId))) {
      res.json(toolCall);
      return;
    }
    await handleMcpRequest(req, res, req.body);
  } catch (error) {
    if (res.headersSent) return;
    if (error instanceof OAuthError) {
      if (error.status === 401) res.set('WWW-Authenticate', wwwAuthenticate(base));
      res.status(error.status).json({ error: error.code, error_description: error.describe(req.locale) });
      return;
    }
    console.error('MCP request failed', error);
    res.status(500).json({ error: 'server_error', error_description: t(req.locale, 'errors.mcp.internal') });
  }
});

export default router;
