import { consumeUrlSecret } from '../../../lib/urlSecrets';
import { API_URL } from './AppConnectPages';

export type MailProvider = 'gmail' | 'outlook';
export interface MailAccount {
  id: string;
  email: string | null;
  available: boolean;
}
export interface MailStatus {
  configured: boolean;
  accounts: MailAccount[];
}
export interface Suggestion {
  ticket: string;
  title: string;
}

export class MailError extends Error {
  constructor(readonly status: number) {
    super('Mail request failed');
  }
}

export function mailApi(provider: MailProvider, token: string) {
  const base = API_URL.replace(/\/(api\/?)?$/, '') + '/api/mail/' + provider;
  const storage = 'jarvi:mail:verifier:' + provider;
  const account = (id: string) => '/accounts/' + encodeURIComponent(id);

  async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await fetch(base + path, {
      method, cache: 'no-store', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new MailError(response.status);
    return response.json();
  }

  return {
    status: () => request<MailStatus>('/status'),
    async connect() {
      const { url, verifier } = await request<{ url: string; verifier: string }>('/connect', 'POST', { consent: true });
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
      await request('/complete', 'POST', { handoff, verifier });
      return true;
    },
    disconnect: (id: string) => request(account(id), 'DELETE'),
    preview: (id: string) => request<{ suggestions: Suggestion[] }>(account(id) + '/preview', 'POST'),
    confirm: (id: string, suggestion: Suggestion) =>
      request(account(id) + '/tasks', 'POST', { ...suggestion, confirmed: true }),
  };
}
