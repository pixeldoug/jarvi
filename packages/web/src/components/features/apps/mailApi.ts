import { consumeUrlSecret } from '../../../lib/urlSecrets';
import { API_URL } from './AppConnectPages';

export type MailProvider = 'gmail' | 'outlook';
export interface MailAccount {
  id: string;
  email: string | null;
  available: boolean;
  legacy?: boolean;
  bodyAccess?: boolean;
}
export interface MailStatus {
  configured: boolean;
  aiConfigured: boolean;
  watchAvailable?: boolean;
  accounts: MailAccount[];
}
export interface Suggestion {
  id?: string;
  ticket: string;
  title: string;
  analysisTicket?: string;
  dueDate?: string | null;
}

export class MailError extends Error {
  constructor(readonly status: number) {
    super('Mail request failed');
  }
}

export function mailApi(provider: MailProvider, token: string) {
  const base = API_URL.replace(/\/(api\/?)?$/, '') + '/api';
  const path = '/mail/' + provider;
  const storage = 'jarvi:mail:verifier:' + provider;
  const account = (id: string) => path + '/accounts/' + encodeURIComponent(id);

  async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await fetch(base + path, {
      method, cache: 'no-store', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new MailError(response.status);
    return response.status === 204 ? undefined as T : response.json();
  }

  return {
    async status(): Promise<MailStatus> {
      const result = await request<MailStatus & { legacy?: boolean }>(path + '/status');
      if (provider === 'gmail' && result.legacy) {
        result.accounts.push({ id: 'legacy', legacy: true, available: false, email: null });
      }
      return result;
    },
    async connect(accountId?: string) {
      const consent = accountId ? { consent: true, bodyAccess: true, accountId } : { consent: true };
      const { url, verifier } = await request<{ url: string; verifier: string }>(path + '/connect', 'POST', consent);
      const origin = provider === 'gmail' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com';
      if (new URL(url).origin !== origin) throw new MailError(400);
      sessionStorage.setItem(storage, verifier);
      window.location.assign(url);
    },
    async finishReturn() {
      const url = new URL(window.location.href);
      const outcome = url.searchParams.get('mail');
      if (!outcome) return false;
      url.searchParams.delete('mail');
      window.history.replaceState(window.history.state, '', url);
      // main.tsx removed the random single-use reference before analytics.
      const handoff = consumeUrlSecret('handoff');
      const verifier = sessionStorage.getItem(storage);
      sessionStorage.removeItem(storage);
      if (outcome !== 'confirm' || !handoff || !verifier) throw new MailError(400);
      await request(path + '/complete', 'POST', { handoff, verifier });
      return true;
    },
    disconnect: (item: MailAccount) =>
      request<{ success: boolean; remoteStopped?: boolean }>(
        provider === 'gmail' && item.legacy ? '/gmail/disconnect' : account(item.id), 'DELETE'),
    preview: (id: string) => request<{ suggestions: Suggestion[] }>(account(id) + '/preview', 'POST'),
    analyze: (id: string, ticket: string) => request<{ suggestions: Suggestion[] }>(
      account(id) + '/analyze', 'POST', { shareWithOpenAI: true, ticket },
    ),
    confirm: (id: string, suggestion: Suggestion) =>
      request(account(id) + '/tasks', 'POST', { ...suggestion, confirmed: true }),
    watchStatus: (id: string) => request<{ enabled: boolean; paused?: string | null; expiresAt?: number | null }>(account(id) + '/watch'),
    enableWatch: (id: string) => request(account(id) + '/watch', 'POST', { consent: true }),
    disableWatch: (id: string) => request<{ remoteStopped?: boolean } | undefined>(account(id) + '/watch', 'DELETE'),
    recoverWatch: (id: string, gap: boolean) => request(account(id) + '/watch/recover', 'POST',
      gap ? { acknowledgeGap: true } : { retry: true }),
  };
}
