import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Button, ListCard, ListCardGroup, TextArea } from '../../ui';
import { useAuth } from '../../../contexts/AuthContext';
import { refreshTaskListInBackground } from '../../../contexts/taskRealtime';
import { appName } from './AppConnectPages';
import { mailApi, MailError, type MailProvider, type MailAccount, type MailStatus, type Suggestion } from './mailApi';
import { useAutoSizeTextarea } from '../../../hooks/useAutoSizeTextarea';
import mailStyles from './MailConnectPage.module.css';
import styles from './AppConnectPages.module.css';

export function MailConnectPage({ provider }: { provider: MailProvider }) {
  const { token, user } = useAuth();
  return token ? <MailPanel key={provider + user?.id} provider={provider} token={token} /> : null;
}

function MailPanel({ provider, token }: { provider: MailProvider; token: string }) {
  const { t } = useTranslation(['apps', 'common']);
  const client = useQueryClient();
  const name = appName(provider === 'gmail' ? 'gmail' : 'outlook-mail');
  const api = useMemo(() => mailApi(provider, token), [provider, token]);
  const [status, setStatus] = useState<MailStatus>();
  const [selected, setSelected] = useState<MailAccount>();
  const [suggestions, setSuggestions] = useState<Suggestion[]>();
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const completion = useRef<Promise<boolean>>();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let active = true;
    // StrictMode replays this effect. Consume the handoff only once.
    completion.current ??= api.finishReturn();
    const load = async () => {
      try {
        if (await completion.current && active) setNotice(t('mail.connected'));
      } catch {
        if (active) setError(t('mail.connectFailed'));
      }
      try {
        const result = await api.status();
        if (active) setStatus(result);
      } catch {
        if (active) setError(t('mail.failed'));
      } finally {
        if (active) setBusy(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [api, t]);

  const clear = () => {
    setNotice('');
    setError('');
  };
  const show = (account?: MailAccount) => {
    clear();
    setSelected(account);
    setRemoving(false);
    setSuggestions(undefined);
    heading.current?.focus();
  };

  const run = async (action: () => Promise<void>) => {
    clear();
    setBusy(true);
    try {
      await action();
    } catch (err) {
      if (err instanceof MailError && err.status === 409) setError(t('mail.changed'));
      else if (err instanceof MailError && err.status === 403) setError(t('mail.limit'));
      else setError(t('mail.failed'));
    } finally {
      setBusy(false);
    }
  };

  const label = (a: MailAccount) => a.legacy ? t('mail.legacy') : a.email ?? t('mail.account', { id: a.id.slice(0, 6) });
  const icon = <img className={styles.appIcon} src={'/icons/apps/' + provider + '.svg'} alt="" />;
  const confirm = async (id: string, suggestion: Suggestion) => {
    await api.confirm(id, suggestion);
    setSuggestions(current => current?.filter(item => item.ticket !== suggestion.ticket));
    setNotice(t('mail.created'));
    refreshTaskListInBackground(client);
  };

  return (
    <div className={styles.subPageWrapper + ' ph-no-capture ph-mask'}>
      <div className={styles.subPageAppHeader}>
        <div className={styles.iconContainer}>{icon}</div>
        <h1 className={styles.subPageAppName} ref={heading} tabIndex={-1}>{name}</h1>
      </div>
      {error && <p className={styles.feedbackError} role="alert">{error}</p>}
      {notice && <p className={styles.feedbackSuccess} role="status">{notice}</p>}
      {!status && (busy
        ? <p role="status" className={styles.note}>{t('common:status.loading')}</p>
        : <Button variant="secondary" onClick={() => run(async () => setStatus(await api.status()))}>
            {t('common:actions.retry')}
          </Button>)}
      {status && !selected && (
        <>
          <p className={styles.pageSubtitle}>{t('mail.intro')}</p>
          {status.accounts.length > 0 && (
            <ListCardGroup>
              {status.accounts.map(a => (
                <ListCard as="li" key={a.id} icon={icon} title={label(a)}
                  description={a.legacy ? t('mail.legacyShort') : a.available ? t('mail.manual') : t('mail.unavailable')}
                  action={<Button variant="secondary" size="small" disabled={busy}
                    aria-description={label(a)} onClick={() => show(a)}>
                    {t('list.manage')}
                  </Button>}
                />
              ))}
            </ListCardGroup>
          )}
          {status.configured ? (
            <div className={styles.formSection}>
              <p className={styles.note}>{t('mail.consent')}</p>
              <Button loading={busy} onClick={() => run(api.connect)}>
                {t('mail.connect', { app: name })}
              </Button>
            </div>
          ) : <p className={styles.note}>{t('common:status.comingSoon')}</p>}
        </>
      )}
      {selected && (
        <>
          <p className={styles.tokenValue}>{label(selected)}</p>
          {removing ? (
            <>
              <p className={styles.pageSubtitle}>{selected.legacy ? t('mail.removeLegacy') : t('mail.removeInfo')}</p>
              <div className={styles.actionsRow}>
                <Button variant="secondary" disabled={busy} onClick={() => setRemoving(false)}>
                  {t('common:actions.cancel')}
                </Button>
                <Button variant="destructive" loading={busy} onClick={() => run(async () => {
                  await api.disconnect(selected);
                  setStatus(current => current && {
                    ...current, accounts: current.accounts.filter(a => a.id !== selected.id),
                  });
                  show();
                  setNotice(t('mail.disconnected'));
                })}>{t('common:actions.disconnect')}</Button>
              </div>
            </>
          ) : (
            <>
              <p className={styles.note}>{selected.legacy ? t('mail.legacyInfo') : selected.available ? t('mail.review') : t('mail.unavailable')}</p>
              <div className={styles.actionsRow}>
                {selected.available && <Button disabled={busy} onClick={() => run(async () => {
                  setSuggestions(undefined);
                  setSuggestions((await api.preview(selected.id)).suggestions);
                })}>{t('mail.preview')}</Button>}
                <Button variant="secondary" disabled={busy} onClick={() => {
                  clear();
                  setSuggestions(undefined);
                  setRemoving(true);
                }}>{t('common:actions.disconnect')}</Button>
                <Button variant="ghost" disabled={busy} onClick={() => show()}>{t('common:actions.back')}</Button>
              </div>
              {busy && <p className={styles.note} role="status">{t('common:status.loading')}</p>}
              {suggestions?.length === 0 && <p className={styles.note} role="status">{t('mail.empty')}</p>}
              {suggestions?.map((item, i) => (
                <SuggestionRow key={item.ticket} initial={item} number={i + 1} disabled={busy}
                  onConfirm={edited => run(() => confirm(selected.id, edited))} />
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}

function SuggestionRow({ initial, number, disabled, onConfirm }: {
  initial: Suggestion;
  number: number;
  disabled: boolean;
  onConfirm: (item: Suggestion) => void;
}) {
  const { t } = useTranslation('apps');
  const [title, setTitle] = useState(initial.title);
  const ref = useAutoSizeTextarea(title);
  const id = useId();
  const label = t('mail.title', { number });
  return (
    <div className={mailStyles.suggestion}>
      <TextArea id={id} label={label} ref={ref} rows={1} resize="none" maxLength={200}
        className={mailStyles.title} value={title} disabled={disabled}
        onChange={event => setTitle(event.target.value.replace(/[\r\n]+/g, ' '))} />
      <Button variant="secondary" aria-description={label} disabled={disabled || !title.trim()}
        onClick={() => onConfirm({ ticket: initial.ticket, title })}>
        {t('mail.create')}
      </Button>
    </div>
  );
}
