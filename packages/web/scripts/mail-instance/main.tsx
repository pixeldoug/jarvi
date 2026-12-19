import { i18n, useFormat } from '../../src/i18n';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { Button } from '../../src/components/ui/Button';
import { ListCard, ListCardGroup } from '../../src/components/ui/ListCard';
import { SuggestionRow } from '../../src/components/features/apps/MailSuggestionRow';
import type { MailProvider, MailStatus, Suggestion } from '../../src/components/features/apps/mailApi';
import '../../src/styles/globals.css';
import './local.css';

type Profile = { id: string; name: string; email: string };
type Task = { id: string; title: string; source: MailProvider; due_date: string | null };
type Approval = { state: string; verifier: string; scope: string; full: boolean; email: string };
type Screen =
  | { step: 'home' | 'reset' }
  | { step: 'inbox' | 'disconnect'; provider: MailProvider }
  | { step: 'consent'; provider: MailProvider; approval: Approval };
type LocalStatus = MailStatus & { legacy: boolean };
type Instance = {
  users: number; storage: string; simulated: boolean; readOnly: boolean;
  workers: boolean; external: boolean; telemetry: boolean;
};

async function request<T>(path: string, input?: object): Promise<T> {
  const response = await fetch('/api/' + path, {
    cache: 'no-store', credentials: 'omit', redirect: 'error',
    ...(input && {
      method: 'POST', headers: { 'X-Jarvi-Simulation': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function verify() {
  const [profile, instance, tasks, gmail, outlook] = await Promise.all([
    request<Profile>('auth/profile'), request<Instance>('instance'), request<Task[]>('tasks'),
    request<LocalStatus>('mail/gmail/status'), request<LocalStatus>('mail/outlook/status'),
  ]);
  if (!['mail-a', 'mail-b'].includes(profile.id) || instance.users !== 2 ||
      instance.storage !== 'memory' || instance.simulated !== true || instance.readOnly !== false ||
      instance.workers !== false || instance.external !== false || instance.telemetry !== false ||
      [gmail, outlook].some(state => !state.configured || !state.aiConfigured ||
        state.legacy !== false || state.accounts.length > 1)) throw new Error('Unexpected local state');
  return { profile, tasks, gmail, outlook };
}

function LocalMail() {
  const { t } = useTranslation(['apps', 'common']);
  const { formatDate } = useFormat();
  const [data, setData] = useState<Awaited<ReturnType<typeof verify>>>();
  const [screen, setScreen] = useState<Screen>({ step: 'home' });
  const [messages, setMessages] = useState<(Suggestion & { excerpt?: string; receivedDate?: string })[]>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const provider = 'provider' in screen ? screen.provider : undefined;
  const account = provider && data?.[provider].accounts[0];
  const base = 'mail/' + provider + '/accounts/' + account?.id;
  const name = (p: MailProvider) => p === 'gmail' ? t('catalog.gmail.name') : t('catalog.outlook-mail.name');

  const show = (next: Screen, message = '') => {
    setError('');
    setNotice(message);
    setScreen(next);
    setMessages(undefined);
  };
  useEffect(() => { heading.current?.focus(); }, [screen]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (err) {
      setError(err instanceof Error && err.message === '409' ? t('mail.changed') : t('mail.failed'));
    } finally { setBusy(false); }
  };
  useEffect(() => { void run(async () => setData(await verify())); }, []);

  const connect = (p: MailProvider, accountId?: string) => run(async () => {
    const approval = await request<Approval>('mail/' + p + '/connect',
      accountId ? { consent: true, accountId, bodyAccess: true } : { consent: true });
    show({ step: 'consent', provider: p, approval });
  });
  const decide = (approved: boolean) => run(async () => {
    if (screen.step !== 'consent') return;
    const { state, verifier } = screen.approval;
    const p = screen.provider;
    await request('mail/' + p + '/decision', { state, verifier, approved });
    const updated = await verify();
    setData(updated);
    show(updated[p].accounts.length ? { step: 'inbox', provider: p } : { step: 'home' },
      approved ? t('localValidation.allowed') : t('localValidation.denied'));
  });

  return (
    <main>
      <header>
        <img src="/symbol.svg" alt="" width="26" height="30" />
        {t('localValidation.brand')}
      </header>
      <h1>{t('localValidation.title')}</h1>
      <p>{t('localValidation.intro')}</p>
      {!data && (busy ? <p role="status">{t('localValidation.checking')}</p> : <>
        <p role="alert">{t('localValidation.failed')}</p>
        <Button onClick={() => window.location.reload()}>{t('common:actions.retry')}</Button>
      </>)}
      {data && <>
        <div className="profile">
          <strong>{data.profile.name}</strong>
          <span>{data.profile.email}</span>
        </div>
        <section>
          <h2 tabIndex={-1} ref={heading}>
            {screen.step === 'consent' ? t('localValidation.consent', { app: name(screen.provider) })
              : screen.step === 'reset' ? t('localValidation.reset')
              : provider ? name(provider) : t('localValidation.providers')}
          </h2>
          {error && <div role="alert">
            <p>{error}</p>
            <Button size="small" variant="secondary" onClick={() => window.location.reload()}>
              {t('common:actions.retry')}
            </Button>
          </div>}
          <div role="status">{notice}</div>
          {screen.step === 'home' && (
            <ListCardGroup>
              {(['gmail', 'outlook'] as const).map(p => {
                const linked = data[p].accounts[0];
                return (
                  <ListCard as="li" className="provider" key={p} icon={<img src={'/' + p + '.svg'} alt="" />}
                    title={name(p)} description={linked?.email ?? t('localValidation.available')}
                    action={<Button size="small" variant={linked ? 'secondary' : 'primary'}
                      aria-description={name(p)} disabled={busy}
                      onClick={() => linked ? show({ step: 'inbox', provider: p }) : connect(p)}>
                      {linked ? t('list.manage') : t('common:actions.connect')}
                    </Button>} />
                );
              })}
            </ListCardGroup>
          )}
          {screen.step === 'consent' && <>
            <strong>{screen.approval.email}</strong>
            <p>{screen.approval.full ? t('localValidation.bodyConsent') : t('mail.consent')}</p>
            <p className="scope">{t('localValidation.scope')} <code>{screen.approval.scope}</code></p>
            <div className="actions">
              <Button variant="secondary" disabled={busy} onClick={() => decide(false)}>{t('localValidation.deny')}</Button>
              <Button disabled={busy} onClick={() => decide(true)}>{t('localValidation.allow')}</Button>
            </div>
          </>}
          {screen.step === 'reset' && <>
            <p>{t('localValidation.resetInfo', { name: data.profile.name })}</p>
            <div className="actions">
              <Button variant="secondary" disabled={busy} onClick={() => show({ step: 'home' })}>{t('common:actions.cancel')}</Button>
              <Button variant="destructive" disabled={busy} onClick={() => run(async () => {
                await request('instance/reset', { confirmed: true });
                setData(await verify());
                show({ step: 'home' }, t('localValidation.cleared'));
              })}>{t('localValidation.clear')}</Button>
            </div>
          </>}
          {screen.step === 'disconnect' && account && <>
            <strong>{account.email}</strong>
            <p>{t('localValidation.remove')}</p>
            <div className="actions">
              <Button variant="secondary" disabled={busy} onClick={() => show({ step: 'inbox', provider: screen.provider })}>
                {t('common:actions.cancel')}
              </Button>
              <Button variant="destructive" disabled={busy} onClick={() => run(async () => {
                await request(base + '/disconnect', { confirmed: true });
                setData(await verify());
                show({ step: 'home' }, t('mail.disconnected'));
              })}>{t('common:actions.disconnect')}</Button>
            </div>
          </>}
          {screen.step === 'inbox' && account && <>
            <strong>{account.email}</strong>
            <p>{account.bodyAccess ? t('localValidation.bodyEnabled') : t('localValidation.basic')}</p>
            <div className="actions">
              <Button disabled={busy} onClick={() => run(async () => {
                const result = await request<{ suggestions: Suggestion[] }>(base + '/preview', {});
                setMessages(result.suggestions);
              })}>{t('mail.preview')}</Button>
              {!account.bodyAccess && <Button variant="secondary" disabled={busy}
                onClick={() => connect(screen.provider, account.id)}>{t('mail.upgrade')}</Button>}
              <Button variant="ghost" disabled={busy} onClick={() => show({ step: 'home' })}>{t('common:actions.back')}</Button>
              <Button variant="ghost" disabled={busy} onClick={() => show({ step: 'disconnect', provider: screen.provider })}>
                {t('common:actions.disconnect')}
              </Button>
            </div>
            {messages?.length === 0 && <p role="status">{t('mail.empty')}</p>}
            {messages?.map((item, index) => (
              <div className="message" key={item.ticket}>
                {item.excerpt && item.receivedDate && <blockquote>
                  <strong>{t('localValidation.received', { date: formatDate(item.receivedDate, 'longDate') })}</strong>
                  <p>{item.excerpt}</p>
                </blockquote>}
                <SuggestionRow initial={item} number={index + 1} disabled={busy}
                  analysisConsent={{ notice: t('localValidation.aiConsent'), action: t('localValidation.simulate') }}
                  onAnalyze={(ticket, receive) => run(async () => {
                    const result = await request<{ suggestions: Suggestion[]; excerpt: string; receivedDate: string }>(
                      base + '/analyze', { ticket, simulateAI: true },
                    );
                    setMessages(rows => rows?.map(row => row === item
                      ? { ...item, excerpt: result.excerpt, receivedDate: result.receivedDate } : row));
                    receive(result.suggestions);
                  })}
                  onRemove={() => setMessages(rows => rows?.filter(row => row.ticket !== item.ticket))}
                  onConfirm={(edited, saved) => run(async () => {
                    await request(base + '/tasks', { ...edited, confirmed: true });
                    saved();
                    setData(await verify());
                    setNotice(t('mail.created'));
                  })} />
              </div>
            ))}
          </>}
        </section>
        <section className="tasks">
          <h2>{t('localValidation.tasks')}</h2>
          {!data.tasks.length ? <p>{t('localValidation.empty')}</p> : <ul>
            {data.tasks.map(task => <li key={task.id}>
              <strong>{task.title}</strong>
              <span>{name(task.source)} · {task.due_date ? formatDate(task.due_date, 'longDate') : t('localValidation.noDate')}</span>
            </li>)}
          </ul>}
        </section>
        <footer>
          <span>{t('localValidation.storageInfo')}</span>
          {screen.step === 'home' && <Button variant="secondary" size="small" disabled={busy}
            onClick={() => show({ step: 'reset' })}>{t('localValidation.reset')}</Button>}
        </footer>
      </>}
    </main>
  );
}

document.title = i18n.t('apps:localValidation.brand');
createRoot(document.getElementById('root')!).render(<LocalMail />);
