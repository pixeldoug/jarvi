import type { MailAccount, MailProvider, MailStatus, Suggestion } from '../../../src/components/features/apps/mailApi';

export type Approval = {
  state: string; verifier: string; scope: string; email: string; full: boolean; provider: MailProvider;
};

export class MailError extends Error {
  constructor(readonly status: number) { super('Offline request failed'); }
}

export async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch('/api/' + path, body ? {
    method: 'POST', headers: { 'X-Jarvi-Simulation': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : {});
  if (!response.ok) throw new MailError(response.status);
  return response.json();
}

let showApproval: ((flow: Approval) => void) | undefined;
let returned: MailProvider | undefined;
export function onApproval(handler: (flow: Approval) => void) {
  showApproval = handler;
  return () => { showApproval = undefined; };
}

export async function decide({ state, verifier, provider }: Approval, approved: boolean) {
  await request('mail/' + provider + '/decision', { state, verifier, approved });
  returned = approved ? provider : undefined;
}

// Substituted only by the standalone Vite build. AppDialog, MailConnectPage,
// SuggestionRow and React Query remain the same ones used by the normal app.
export function mailApi(provider: MailProvider, _token: string): ReturnType<typeof import('../../../src/components/features/apps/mailApi').mailApi> {
  const base = 'mail/' + provider;
  const account = (id: string) => base + '/accounts/' + encodeURIComponent(id);
  return {
    status: () => request<MailStatus>(base + '/status'),
    async connect(accountId?: string) {
      if (!showApproval) throw new MailError(400);
      const flow = await request<Omit<Approval, 'provider'>>(base + '/connect',
        accountId ? { consent: true, accountId, bodyAccess: true } : { consent: true });
      showApproval({ ...flow, provider });
    },
    async finishReturn() {
      const success = returned === provider;
      returned = undefined;
      return success;
    },
    preview: id => request<{ suggestions: Suggestion[] }>(account(id) + '/preview', {}),
    analyze: (id, ticket) => request<{ suggestions: Suggestion[] }>(account(id) + '/analyze', { ticket, simulateAI: true }),
    confirm: (id, edited) => request(account(id) + '/tasks', { ...edited, confirmed: true }),
    disconnect: (item: MailAccount) => request(account(item.id) + '/disconnect', { confirmed: true }),
  };
}
