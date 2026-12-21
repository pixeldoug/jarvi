import { consume, leave } from './return';
import { setLabSession } from '../full/guard';
import { request, MailError } from '../full/mailApi';
import type { MailAccount, MailProvider, MailStatus, Suggestion } from '../../../src/components/features/apps/mailApi';

export { MailError };
type Instance = { provider: MailProvider; body: boolean; ai: 'fixture'; name: string };
let session = '';
let completed: { provider: string; success: boolean } | undefined;

export async function unlock(value: string) {
  if (!/^[\w-]{43}$/.test(value)) throw new MailError(401);
  setLabSession(value);
  const instance = await request<Instance>('instance');
  if (instance.ai !== 'fixture' || !['gmail', 'outlook'].includes(instance.provider)) throw new MailError(403);
  session = value;
  return instance;
}

export async function restore() {
  const saved = consume();
  if (!saved) return;
  const instance = await unlock(saved.session);
  const { handoff, provider, verifier } = saved;
  let success = false;
  if (provider === instance.provider && handoff) {
    try {
      await request('mail/' + provider + '/complete', { handoff, verifier });
      success = true;
    } catch { /* Generic failure in the normal mail panel. */ }
  }
  completed = { provider, success };
  return instance;
}

export function mailApi(provider: MailProvider, _token: string): ReturnType<typeof import('../../../src/components/features/apps/mailApi').mailApi> {
  const base = 'mail/' + provider;
  const account = (id: string) => base + '/accounts/' + encodeURIComponent(id);
  return {
    status: () => request<MailStatus>(base + '/status'),
    async connect(accountId?: string) {
      const { url, verifier } = await request<{ url: string; verifier: string }>(base + '/connect',
        accountId ? { consent: true, accountId, bodyAccess: true } : { consent: true });
      leave(url, { provider, verifier, session });
    },
    async finishReturn() {
      if (completed?.provider !== provider) return false;
      const result = completed;
      completed = undefined;
      if (!result.success) throw new MailError(400);
      return true;
    },
    preview: id => request<{ suggestions: Suggestion[] }>(account(id) + '/preview', {}),
    analyze: (id, ticket) => request<{ suggestions: Suggestion[] }>(account(id) + '/analyze', { ticket, simulateAI: true }),
    confirm: (id, edited) => request(account(id) + '/tasks', { ...edited, confirmed: true }),
    disconnect: (item: MailAccount) => request(account(item.id) + '/disconnect', { confirmed: true }),
  };
}
