import type { ComponentType, Dispatch, SetStateAction } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Button, ListCard, ListCardGroup } from '../../ui';
import { useAuth } from '../../../contexts/AuthContext';
import { refreshTaskListInBackground } from '../../../contexts/taskRealtime';
import { appName } from './AppConnectPages';
import { mailApi, MailError, type MailProvider, type MailAccount, type MailStatus, type Suggestion } from './mailApi';
import { SuggestionRow } from './MailSuggestionRow';
import styles from './AppConnectPages.module.css';

export interface ArrivalProps {
  provider: MailProvider;
  id: string;
  busy: boolean;
  setSuggestions: Dispatch<SetStateAction<Suggestion[] | undefined>>;
}
type PageProps = { provider: MailProvider; Arrivals?: ComponentType<ArrivalProps> };

export function MailConnectPage({ provider, Arrivals }: PageProps) {
  const { token, user } = useAuth();
  return token ? <MailPanel key={provider + user?.id} provider={provider} token={token} Arrivals={Arrivals} /> : null;
}

function MailPanel({ provider, token, Arrivals }: PageProps & { token: string }) {
  const { t } = useTranslation(['apps', 'common']);
  const client = useQueryClient();
  const name = appName(provider === 'gmail' ? 'gmail' : 'outlook-mail');
  const api = useMemo(() => mailApi(provider, token), [provider, token]);
  const [status, setStatus] = useState<MailStatus>();
  const [selected, setSelected] = useState<MailAccount>();
  const [suggestions, setSuggestions] = useState<Suggestion[]>();
  const [watch, setWatch] = useState<{ enabled: boolean; paused?: string | null; expiresAt?: number | null }>();
  const [watchBusy, setWatchBusy] = useState(false);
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

  useEffect(() => {
    if (provider !== 'gmail' || Arrivals || !selected?.available) return;
    let active = true;
    setWatchBusy(true);
    void api.watchStatus(selected.id).then(result => {
      if (active) setWatch(result);
    }).catch(() => {
      if (active) setError(t('mail.failed'));
    }).finally(() => {
      if (active) setWatchBusy(false);
    });
    return () => { active = false; };
  }, [api, provider, Arrivals, selected?.id, selected?.available, t]);

  const clear = () => {
    setNotice('');
    setError('');
  };
  const show = (account?: MailAccount) => {
    clear();
    setSelected(account);
    setRemoving(false);
    setSuggestions(undefined);
    setWatch(undefined);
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
  const confirm = async (id: string, suggestion: Suggestion, saved: () => void) => {
    await api.confirm(id, suggestion);
    saved();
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
                  description={a.legacy ? t('mail.legacyShort') : a.bodyAccess ? t('mail.bodyAllowed') : a.available ? t('mail.metadataAllowed') : t('mail.unavailable')}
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
                  const result = await api.disconnect(selected);
                  setStatus(current => current && {
                    ...current, accounts: current.accounts.filter(a => a.id !== selected.id),
                  });
                  show();
                  setNotice(result.remoteStopped === false ? t('mail.remoteStopFailed') : t('mail.disconnected'));
                })}>{t('common:actions.disconnect')}</Button>
              </div>
            </>
          ) : (
            <>
              <p className={styles.note}>{selected.legacy ? t('mail.legacyInfo') : selected.available ? t('mail.review') : t('mail.unavailable')}</p>
              {provider === 'gmail' && !Arrivals && selected.available && (
                <div className={styles.formSection}>
                  <p className={styles.note}>{t('mail.watchConsent')}</p>
                  {watchBusy ? <p role="status" className={styles.note}>{t('common:status.loading')}</p> :
                    watch?.enabled ? <>
                      <p className={styles.note}>{watch.paused === 'gap' ? t('mail.watchGap') :
                        watch.paused === 'revoked' ? t('mail.watchRevoked') :
                        watch.paused === 'configuration' ? t('mail.watchConfiguration') :
                        watch.paused === 'capacity' ? t('mail.watchCapacity') :
                        watch.paused ? t('mail.watchFailed') : t('mail.watchActive')}</p>
                      <div className={styles.actionsRow}>
                        {status?.watchAvailable && ['gap', 'failed', 'capacity'].includes(watch.paused ?? '') &&
                          <Button variant="secondary" disabled={busy} onClick={() => run(async () => {
                            await api.recoverWatch(selected.id, watch.paused === 'gap' || watch.paused === 'capacity');
                            setWatch(await api.watchStatus(selected.id));
                            setNotice(t('mail.watchRecovering'));
                          })}>{watch.paused === 'gap' || watch.paused === 'capacity' ? t('mail.watchRestartGap') : t('mail.watchRetry')}</Button>}
                        <Button variant="secondary" disabled={busy} onClick={() => run(async () => {
                          const stopped = await api.disableWatch(selected.id);
                          setWatch({ enabled: false });
                          setNotice(stopped?.remoteStopped === false ? t('mail.remoteStopFailed') : t('mail.watchStopped'));
                        })}>{t('mail.watchStop')}</Button>
                      </div>
                    </> : status?.watchAvailable ?
                      <Button disabled={busy} onClick={() => run(async () => {
                        await api.enableWatch(selected.id);
                        setWatch(await api.watchStatus(selected.id));
                        setNotice(t('mail.watchStarting'));
                      })}>{t('mail.watchStart')}</Button> :
                      <p className={styles.note}>{t('mail.watchUnavailable')}</p>}
                </div>
              )}
              {Arrivals && selected.available && (
                <Arrivals key={selected.id} provider={provider} id={selected.id} busy={busy} setSuggestions={setSuggestions} />
              )}
              <div className={styles.actionsRow}>
                {!Arrivals && selected.available && <Button disabled={busy} onClick={() => run(async () => {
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
              {selected.bodyAccess && <p className={styles.note}>{t('mail.bodyInfo')}</p>}
              {status?.aiConfigured && selected.available && !selected.bodyAccess && (
                <div className={styles.formSection}>
                  <p className={styles.note}>{t('mail.upgradeInfo', { app: name })}</p>
                  <div className={styles.actionsRow}>
                    <Button variant="secondary" disabled={busy} onClick={() => run(() => api.connect(selected.id))}>
                      {t('mail.upgrade')}
                    </Button>
                  </div>
                </div>
              )}
              {busy && <p className={styles.note} role="status">{t('common:status.loading')}</p>}
              {suggestions?.length === 0 && <p className={styles.note} role="status">{t('mail.empty')}</p>}
              {suggestions?.map((item, i) => (
                <SuggestionRow key={item.ticket} initial={item} number={i + 1} disabled={busy}
                  onAnalyze={(ticket, receive) => run(async () => {
                    receive((await api.analyze(selected.id, ticket)).suggestions);
                  })}
                  onRemove={() => setSuggestions(current => current?.filter(row => row.ticket !== item.ticket))}
                  onConfirm={(edited, saved) => run(() => confirm(selected.id, edited, saved))} />
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
