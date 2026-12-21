import { z } from 'zod';
import { gmailBody, graphBody, readJson, type MailBody } from './body';

const googleScope = (body: boolean) => 'https://www.googleapis.com/auth/gmail.' + (body ? 'readonly' : 'metadata');
const graphScope = (body: boolean) => body ? 'Mail.Read' : 'Mail.ReadBasic';
const googleApi = 'https://gmail.googleapis.com/gmail/v1/users/me';
const microsoft = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const limit = 10;

interface Account {
  subject: string;
  email: string | null;
}
interface Message {
  id: string;
  subject: string;
}

interface Provider {
  authorize: string;
  token: string;
  scopes: (body: boolean) => string[];
  accepts: (granted: string[], body: boolean) => boolean;
  body: (access: string, id: string) => Promise<MailBody>;
  account: (access: string) => Promise<Account>;
  inbox: (access: string, active: () => Promise<boolean>, signal: AbortSignal) => Promise<Message[]>;
}

// Only fixed endpoints and GETs for mailbox data. No pagination URLs, HTML,
// attachment endpoints or requests to URLs found in the messages.
async function get(
  url: string, access: string, prefer?: string, cancel?: AbortSignal, allowMissing = false,
): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + access, ...(prefer ? { Prefer: prefer } : {}) },
    redirect: 'error',
    signal: cancel ? AbortSignal.any([cancel, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (allowMissing && response.status === 404) return undefined;
    throw new Error('Mail read failed');
  }
  return readJson(response);
}

const id = z.string().min(1).max(1024);
const gmailList = z.object({ messages: z.array(z.object({ id })).optional() });
const gmailDetail = z.object({
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).optional(),
});
const graphMessages = z.object({ value: z.array(z.object({ id, subject: z.string().nullish() })) });

const gmail: Provider = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  scopes: body => [googleScope(body)],
  accepts: (scopes, body) => scopes.length === 1 && scopes[0] === googleScope(body),
  async body(access, id) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid message id');
    const query = new URLSearchParams({ format: 'full', fields: 'internalDate,payload' });
    return gmailBody(await get(googleApi + '/messages/' + id + '?' + query, access));
  },
  async account(access) {
    const { emailAddress } = z.object({ emailAddress: z.email() }).parse(
      await get(googleApi + '/profile?fields=emailAddress', access),
    );
    return { subject: emailAddress.toLowerCase(), email: emailAddress };
  },
  async inbox(access, active, signal) {
    const query = new URLSearchParams({ labelIds: 'INBOX', maxResults: String(limit), fields: 'messages(id)' });
    const { messages = [] } = gmailList.parse(await get(googleApi + '/messages?' + query, access, undefined, signal));
    // A disconnect or replacement on another replica may have completed
    // while messages.list was in flight. Recheck before the parallel GETs.
    if (!messages.length || signal.aborted || !await active()) return [];
    const params = new URLSearchParams({
      format: 'metadata', metadataHeaders: 'Subject', fields: 'payload/headers(name,value)',
    });
    const details = await Promise.all(messages.slice(0, limit).map(async ({ id }) => {
      if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid message id');
      const url = googleApi + '/messages/' + id + '?' + params;
      // A message may have disappeared since messages.list. Do not turn
      // a missing list, mailbox, body or any other provider error into success.
      const detail = await get(url, access, undefined, signal, true);
      if (detail === undefined) return null;
      const { payload } = gmailDetail.parse(detail);
      return { id, subject: payload?.headers?.find(h => h.name.toLowerCase() === 'subject')?.value ?? '' };
    }));
    return details.filter((item): item is Message => item !== null);
  },
};

const outlook: Provider = {
  authorize: microsoft + '/authorize',
  token: microsoft + '/token',
  scopes: body => ['https://graph.microsoft.com/' + graphScope(body), 'offline_access', 'openid', 'email'],
  async body(access, id) {
    if (!/^[a-zA-Z0-9_+=/-]+$/.test(id)) throw new Error('Invalid message id');
    const url = 'https://graph.microsoft.com/v1.0/me/messages/' + encodeURIComponent(id) + '?$select=body,receivedDateTime';
    return graphBody(await get(url, access, 'IdType="ImmutableId", outlook.body-content-type="text"'));
  },
  accepts(scopes, body) {
    // Entra can return short names for the Graph resource.
    const names = scopes.map(s => s.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase());
    const mail = graphScope(body).toLowerCase();
    return names.includes(mail) &&
      names.every(s => [mail, 'offline_access', 'openid', 'email'].includes(s));
  },
  async account(access) {
    const info = z.object({ sub: id, email: z.email().optional() }).parse(
      await get('https://graph.microsoft.com/oidc/userinfo', access),
    );
    return { subject: info.sub, email: info.email ?? null };
  },
  async inbox(access, _active, signal) {
    const query = new URLSearchParams({
      $select: 'id,subject', $top: String(limit), $orderby: 'receivedDateTime desc',
    });
    const url = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?' + query;
    const { value } = graphMessages.parse(await get(url, access, 'IdType="ImmutableId"', signal));
    return value.slice(0, limit).map(m => ({ id: m.id, subject: m.subject ?? '' }));
  },
};

export const providers = { gmail, outlook };
export type ProviderId = keyof typeof providers;

export interface MailConfig {
  provider: ProviderId;
  clientId: string;
  secret: string;
  redirect: string;
  frontend: string;
  key: Buffer;
}

function safeUrl(value: string | undefined, path: string): value is string {
  if (!value || !URL.canParse(value)) return false;
  const url = new URL(value);
  const local = url.protocol === 'http:' && url.hostname === 'localhost' && process.env.NODE_ENV !== 'production';
  return (local || url.protocol === 'https:') && url.pathname === path &&
    !url.username && !url.password && !url.search && !url.hash;
}

export function mailConfig(provider: ProviderId): MailConfig | null {
  const prefix = 'MAIL_' + provider.toUpperCase();
  const clientId = process.env[prefix + '_CLIENT_ID']?.trim();
  const secret = process.env[prefix + '_CLIENT_SECRET']?.trim();
  const redirect = process.env[prefix + '_REDIRECT_URI']?.trim();
  const frontend = process.env.FRONTEND_URL?.trim();
  const key = process.env.MAIL_TOKEN_KEY?.trim();
  if (!clientId || !secret || !key || !/^[a-fA-F0-9]{64}$/.test(key) ||
      !safeUrl(redirect, '/api/mail/' + provider + '/callback') || !safeUrl(frontend, '/')) return null;
  if (provider === 'gmail' && [process.env.GOOGLE_CLIENT_ID_OAUTH, process.env.GOOGLE_CLIENT_ID]
    .some(id => id?.trim() === clientId)) return null;
  return { provider, clientId, secret, redirect, frontend, key: Buffer.from(key, 'hex') };
}

export function authorizationUrl(config: MailConfig, state: string, challenge: string, bodyAccess = false): string {
  const provider = providers[config.provider];
  const params = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirect, response_type: 'code',
    scope: provider.scopes(bodyAccess).join(' '), state, prompt: 'consent',
    code_challenge: challenge, code_challenge_method: 'S256',
  });
  if (config.provider === 'gmail') {
    params.set('access_type', 'offline');
    params.set('include_granted_scopes', 'false');
    params.set('prompt', 'select_account consent');
  }
  return provider.authorize + '?' + params;
}

export class MailAuthorizationRevoked extends Error {}

type Grant = { code: string; verifier: string } | { refresh: string };

export async function requestTokens(config: MailConfig, grant: Grant, bodyAccess = false) {
  const provider = providers[config.provider];
  const body = new URLSearchParams({ client_id: config.clientId, client_secret: config.secret });
  if ('code' in grant) {
    body.set('grant_type', 'authorization_code');
    body.set('code', grant.code);
    body.set('redirect_uri', config.redirect);
    body.set('code_verifier', grant.verifier);
  } else {
    body.set('grant_type', 'refresh_token');
    body.set('refresh_token', grant.refresh);
    if (config.provider === 'outlook') body.set('scope', provider.scopes(bodyAccess).join(' '));
  }
  const response = await fetch(provider.token, {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    if (response.status === 400 && 'refresh' in grant) {
      const error = z.object({ error: z.literal('invalid_grant') }).safeParse(await readJson(response, 8192).catch(() => null));
      if (error.success) throw new MailAuthorizationRevoked('Mail authorization failed');
    }
    throw new Error('Mail authorization failed');
  }
  const tokens = z.object({
    scope: z.string(), access_token: z.string().min(1), refresh_token: z.string().min(1).optional(),
  }).parse(await response.json());
  if (!provider.accepts(tokens.scope.trim().split(/\s+/), bodyAccess)) throw new Error('Unexpected mail scope');
  const refresh = tokens.refresh_token ?? ('refresh' in grant ? grant.refresh : null);
  if (!refresh) throw new Error('Missing refresh token');
  return { access: tokens.access_token, refresh };
}
