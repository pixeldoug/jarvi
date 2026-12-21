/**
 * Google Calendar connection page — the body of the app dialog.
 *
 * Connect with Google (OAuth redirect, like Gmail), then two switches: events
 * as tasks in the list, and tasks with a day and a time as events on the
 * calendar. The backend does the syncing (services/googleCalendar/sync.ts).
 */

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CalendarCheck, CalendarPlus } from '@phosphor-icons/react';
import { Button, ConnectionChip, ListCard, ListCardGroup, Select, Switch } from '../../ui';
import { useAuth } from '../../../contexts/AuthContext';
import { refreshTaskListInBackground } from '../../../contexts/taskRealtime';
import { useFormat } from '../../../i18n';
import { consumeUrlSecret } from '../../../lib/urlSecrets';
import { readCalendarSyncWait, refreshCalendarSyncWait, type CalendarSyncWait } from './calendarSyncWait';
import { API_URL, parseApiPayload } from './AppConnectPages';
import type { CalendarChange } from './useAppConnections';
import googleCalendarIcon from '../../../assets/icons/google-calendar.png';
import styles from './AppConnectPages.module.css';

// ============================================================================
// OAUTH RETURN
// ============================================================================

// Returning from Google, the callback hands back a sealed handoff (main.tsx
// moved it out of the URL before analytics loaded). Redeem it with this user's
// token; the backend rejects one issued to a different account. Shared
// promise: StrictMode runs effects twice.
interface RecoveryPrompt {
  handoff: string;
  email: string;
  canConnectSeparately: boolean;
  expiresAt?: number;
  checking?: boolean;
}

let calendarConfirmation: Promise<RecoveryPrompt | undefined> | null = null;
/**
 * The backend's own sentence for a refused /complete. Kept here, not in the
 * URL: what the page shows must not be something a crafted link can write.
 */
let calendarConfirmationError: string | null = null;
let oauthAccountId: string | undefined;

// A conflicting reconnect still identifies the intended account. The next
// status response supplies its current grant, if the account still exists.
function completionAccountId(res: Response, data: Record<string, unknown>) {
  const changed = res.status === 409 && data.code === 'GOOGLE_CALENDAR_CONNECTION_CHANGED';
  return (res.ok || changed) && typeof data.connectionId === 'string' ? data.connectionId : undefined;
}

const completeCalendarConnectFromUrl = (token: string): Promise<RecoveryPrompt | undefined> => {
  const params = new URLSearchParams(window.location.search);
  if (params.get('gcal') !== 'confirm') return calendarConfirmation ?? Promise.resolve(undefined);

  const url = new URL(window.location.href);
  url.searchParams.delete('gcal');
  window.history.replaceState({}, '', url.toString());
  const handoff = consumeUrlSecret('handoff');

  calendarConfirmation = (async () => {
    try {
      if (!handoff) throw new Error('missing_handoff');
      const res = await fetch(`${API_URL}/api/google-calendar/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ handoff }),
      });
      const data = await parseApiPayload(res);
      if (res.status === 409 && data.code === 'GOOGLE_CALENDAR_RECOVERY_REQUIRED' &&
          typeof data.handoff === 'string' && typeof data.email === 'string') {
        return {
          handoff: data.handoff, email: data.email, canConnectSeparately: data.canConnectSeparately === true,
          expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
        };
      }
      oauthAccountId = completionAccountId(res, data);
      url.searchParams.set('gcal', res.ok ? 'connected' : 'error');
      if (!res.ok) {
        calendarConfirmationError = typeof data.error === 'string' ? data.error : null;
        url.searchParams.set('reason', 'unknown');
      }
    } catch (err) {
      url.searchParams.set('gcal', 'error');
      url.searchParams.set('reason', err instanceof Error && err.message === 'missing_handoff' ? 'missing_handoff' : 'network');
    }
    window.history.replaceState({}, '', url.toString());
  })();
  return calendarConfirmation;
};

/** Reasons the backend callback sends as codes; anything else in the URL gets the generic message. */
const REASON_KEYS = {
  access_denied: 'googleCalendar.errors.reasons.accessDenied',
  missing_permission: 'googleCalendar.errors.reasons.missingPermission',
  invalid_state: 'googleCalendar.errors.reasons.expired',
  missing_handoff: 'googleCalendar.errors.reasons.expired',
  no_refresh_token: 'googleCalendar.errors.reasons.generic',
  token_exchange_failed: 'googleCalendar.errors.reasons.generic',
  oauth_error: 'googleCalendar.errors.reasons.generic',
  network: 'googleCalendar.errors.reasons.generic',
  unknown: 'googleCalendar.errors.reasons.generic',
} as const;

const isKnownReason = (reason: string): reason is keyof typeof REASON_KEYS => reason in REASON_KEYS;

// ============================================================================
// TYPES
// ============================================================================

interface CalendarStatus {
  id?: string;
  connectedAt?: string;
  /** False until the backend has its Google OAuth settings */
  configured: boolean;
  connected: boolean;
  email: string | null;
  importEvents: boolean;
  exportTasks: boolean;
  needsReconnect: boolean;
  importDays: number;
}

const INITIAL_STATUS: CalendarStatus = {
  configured: true,
  connected: false,
  email: null,
  importEvents: true,
  exportTasks: true,
  needsReconnect: false,
  importDays: 14,
};

const readStatus = (data: Record<string, unknown>): CalendarStatus => ({
  id: typeof data.id === 'string' ? data.id : undefined,
  connectedAt: typeof data.connectedAt === 'string' ? data.connectedAt : undefined,
  configured: data.configured !== false,
  connected: Boolean(data.connected),
  email: typeof data.email === 'string' ? data.email : null,
  importEvents: data.importEvents !== false,
  exportTasks: data.exportTasks !== false,
  needsReconnect: Boolean(data.needsReconnect),
  importDays: typeof data.importDays === 'number' ? data.importDays : INITIAL_STATUS.importDays,
});

type CalendarSetting = 'importEvents' | 'exportTasks';

// ============================================================================
// COMPONENT
// ============================================================================

export function GoogleCalendarConnectPage({ onCalendarChange }: { onCalendarChange: CalendarChange }) {
  const { t } = useTranslation(['apps', 'common']);
  const { token } = useAuth();
  const queryClient = useQueryClient();
  const { formatNumber } = useFormat();

  const [accounts, setAccounts] = useState<CalendarStatus[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [recovery, setRecovery] = useState<RecoveryPrompt>();
  const status = accounts.find(account => account.id === selectedId) ?? accounts[0] ?? INITIAL_STATUS;
  const target = { connectionId: status.id, connectedAt: status.connectedAt };
  const [statusRevision, setStatusRevision] = useState(0);
  const [statusLoading, setStatusLoading] = useState(true);
  const [settingsUnconfirmed, setSettingsUnconfirmed] = useState(false);
  const [connectLoading, setConnectLoading] = useState(false);
  const [disconnectLoading, setDisconnectLoading] = useState(false);
  const [syncLoading, setSyncLoading] = useState(false);
  const [savingSetting, setSavingSetting] = useState<CalendarSetting | null>(null);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [syncWait, setSyncWait] = useState<CalendarSyncWait | null>(null);

  useEffect(() => {
    if (!syncWait) return;
    const timer = window.setTimeout(() => setSyncWait(refreshCalendarSyncWait(syncWait)), 1000);
    return () => window.clearTimeout(timer);
  }, [syncWait]);

  const clearFeedback = () => {
    setConfirmDisconnect(false);
    setSyncWait(null);
    setError('');
    setSuccessMsg('');
  };

  const authHeaders = { Authorization: `Bearer ${token}` };

  // The challenge is single-use and stays in memory only. Retrying does
  // not extend the original authorization or put it back in the URL.
  const recoveryExpiry = recovery?.expiresAt;
  useEffect(() => {
    if (recoveryExpiry === undefined || connectLoading) return;
    const timer = window.setTimeout(() => {
      setRecovery(undefined);
      setError(t('googleCalendar.errors.reasons.expired'));
      setStatusLoading(true);
      setStatusRevision(value => value + 1);
    }, Math.max(0, recoveryExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [recoveryExpiry, connectLoading, t]);

  // Check the connection on mount and when returning from the OAuth redirect
  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const checkStatus = async () => {
      setStatusLoading(true);
      try {
        const prompt = await completeCalendarConnectFromUrl(token);
        if (cancelled) return;
        calendarConfirmation = null;
        if (prompt) {
          setRecovery(prompt);
          return;
        }

        const res = await fetch(`${API_URL}/api/google-calendar/status`, {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await parseApiPayload(res);
        if (cancelled) return;
        if (!res.ok) throw new Error('status');
        const all = Array.isArray(data.accounts) && data.accounts.length
          ? data.accounts.map(account => readStatus({ ...data, ...account, connected: true }))
          : [readStatus(data)];
        // Reconnecting changes the server's sort order. Remember even the
        // initial selection and any fallback by ID across status refreshes.
        let oauthTarget = oauthAccountId;
        if (recovery?.checking) {
          // A lost response may have committed. Use status only to display
          // the account, never to infer consent or resubmit a choice.
          if (!Array.isArray(data.accounts)) throw new Error('status');
          const email = recovery.email.trim().toLowerCase();
          const found = all.find(account => account.connected && account.email?.trim().toLowerCase() === email);
          if (found) {
            oauthTarget = found.id;
            setRecovery(undefined);
            setError('');
          } else {
            setRecovery({ ...recovery, checking: false });
            setError(t('googleCalendar.errors.connect'));
          }
        }
        oauthAccountId = undefined;
        setAccounts(all);
        setSettingsUnconfirmed(false);
        const [first] = all;
        onCalendarChange({ configured: first.configured, count: first.connected ? all.length : 0, email: first.email });
        setSelectedId(current => {
          const preferred = oauthTarget ?? current;
          return all.some(account => account.id === preferred) ? preferred : all[0]?.id;
        });
        void queryClient.invalidateQueries({ queryKey: ['calendarTaskPreference'] });

        // Query params left by the OAuth return
        const params = new URLSearchParams(window.location.search);
        const outcome = params.get('gcal');
        if (outcome === 'connected' || outcome === 'error') {
          if (outcome === 'connected') {
            setSuccessMsg(t('googleCalendar.success.connected'));
          } else {
            const reason = params.get('reason') ?? 'unknown';
            const serverMessage = calendarConfirmationError;
            calendarConfirmationError = null;
            setError(serverMessage ?? t(REASON_KEYS[isKnownReason(reason) ? reason : 'unknown']));
          }
          const url = new URL(window.location.href);
          url.searchParams.delete('gcal');
          url.searchParams.delete('reason');
          window.history.replaceState({}, '', url.toString());
        }
      } catch {
        if (!cancelled) setError(t('googleCalendar.errors.status'));
      } finally {
        if (!cancelled) setStatusLoading(false);
      }
    };

    void checkStatus();
    return () => {
      cancelled = true;
    };
    // `t` is read when a message is set, not a reason to re-check the status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, statusRevision, queryClient, onCalendarChange]);

  const resolveRecovery = async (choice?: 'recover' | 'separate') => {
    if (!recovery || connectLoading || (choice && recovery.checking)) return;
    clearFeedback();
    setConnectLoading(true);
    let checkStatus = false;
    try {
      if (!choice) return;
      if (recovery.expiresAt !== undefined && recovery.expiresAt <= Date.now()) {
        setError(t('googleCalendar.errors.reasons.expired'));
        return;
      }
      const res = await fetch(`${API_URL}/api/google-calendar/complete`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ handoff: recovery.handoff, recovery: choice }),
      });
      const data = await parseApiPayload(res);
      const accountId = completionAccountId(res, data);
      if (accountId) setSelectedId(accountId);
      if (res.ok && accountId) {
        setSuccessMsg(t('googleCalendar.success.connected'));
      } else if (res.status >= 400 && res.status < 500 && ![408, 429, 499].includes(res.status)) {
        setError(String(data.error || t('googleCalendar.errors.connect')));
      } else {
        checkStatus = true;
      }
    } catch {
      checkStatus = true;
    } finally {
      setRecovery(checkStatus ? { ...recovery, checking: true } : undefined);
      setConnectLoading(false);
      setStatusLoading(true);
      setStatusRevision(value => value + 1);
    }
  };

  const handleConnect = async (reconnect = false) => {
    clearFeedback();
    setConnectLoading(true);
    try {
      const params = !reconnect ? '?intent=add' : status.id && status.connectedAt
        ? '?' + new URLSearchParams({ connectionId: status.id, connectedAt: status.connectedAt }) : '';
      const res = await fetch(`${API_URL}/api/google-calendar/connect${params}`, { headers: authHeaders });
      const data = await parseApiPayload(res);
      if (res.status === 409 && data.code === 'GOOGLE_CALENDAR_CONNECTION_CHANGED') {
        setStatusRevision(value => value + 1);
      }
      if (!res.ok) throw new Error(String(data.error || t('googleCalendar.errors.connect')));
      const url = typeof data.url === 'string' ? data.url : '';
      if (url) window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('googleCalendar.errors.connect'));
    } finally {
      setConnectLoading(false);
    }
  };

  const handleDisconnect = async () => {
    setError('');
    setSuccessMsg('');
    setSyncWait(null);
    setDisconnectLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/google-calendar/disconnect`, {
        method: 'DELETE',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(target),
      });
      const data = await parseApiPayload(res);
      if (res.status === 409 && data.code === 'GOOGLE_CALENDAR_CONNECTION_CHANGED') {
        setStatusRevision(value => value + 1);
      }
      if (!res.ok) throw new Error(String(data.error || t('googleCalendar.errors.disconnect')));
      // A confirmed DELETE is final even if the next status request fails.
      const remaining = accounts.filter(account => account.id !== status.id);
      setAccounts(remaining.length ? remaining : [{ ...INITIAL_STATUS, configured: status.configured }]);
      onCalendarChange({ configured: status.configured, count: remaining.length, email: remaining[0]?.email });
      setSelectedId(remaining[0]?.id);
      void queryClient.invalidateQueries({ queryKey: ['calendarTaskPreference'] });
      setStatusRevision(value => value + 1);
      refreshTaskListInBackground(queryClient);
      setSuccessMsg(t('googleCalendar.success.disconnected'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('googleCalendar.errors.disconnect'));
    } finally {
      setConfirmDisconnect(false);
      setDisconnectLoading(false);
    }
  };

  const handleSyncNow = async () => {
    clearFeedback();
    setSyncLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/google-calendar/sync`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target, supportsContinuation: true }),
      });
      const data = await parseApiPayload(res);
      // A newly hit quota comes with an error response. Later requests
      // return the same deadline as a throttled result.
      const wait = readCalendarSyncWait(data);
      if (wait) {
        setSyncWait(wait);
        refreshTaskListInBackground(queryClient);
        return;
      }
      if (!res.ok) {
        if (res.status === 409) setStatusRevision(value => value + 1);
        throw new Error(String(data.error || t('googleCalendar.errors.sync')));
      }
      // A manual refresh also recovers updates missed while disconnected.
      refreshTaskListInBackground(queryClient);
      if (typeof data.exportFailures === 'number' && data.exportFailures > 0) {
        setError(t('googleCalendar.errors.partialExport'));
        return;
      }
      if (data.status === 'continuing') {
        setSuccessMsg(t('googleCalendar.syncContinuing'));
        return;
      }
      if (data.status === 'throttled') {
        setSuccessMsg(t('googleCalendar.syncRecent'));
        return;
      }
      const count = (...keys: string[]) =>
        keys.reduce((sum, key) => sum + (typeof data[key] === 'number' ? (data[key] as number) : 0), 0);
      const tasks = count('imported', 'updated', 'removed');
      const events = count('exported', 'exportUpdated', 'exportRemoved');
      setSuccessMsg(
        tasks + events > 0
          ? t('googleCalendar.syncResult', { tasks, events })
          : t('googleCalendar.syncUpToDate'),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('googleCalendar.errors.sync'));
    } finally {
      setSyncLoading(false);
    }
  };

  const handleToggle = async (setting: CalendarSetting, value: boolean) => {
    clearFeedback();
    setSavingSetting(setting);

    try {
      const res = await fetch(`${API_URL}/api/google-calendar/settings`, {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target, [setting]: value }),
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('googleCalendar.errors.settings')));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('googleCalendar.errors.settings'));
    } finally {
      // Another tab can move the destination without changing either grant.
      // Even a lost response may have committed. Reread all accounts by ID.
      setSettingsUnconfirmed(true);
      setStatusLoading(true);
      setStatusRevision(revision => revision + 1);
      void queryClient.invalidateQueries({ queryKey: ['calendarTaskPreference'] });
      if (setting === 'importEvents' && !value) refreshTaskListInBackground(queryClient);
      setSavingSetting(null);
    }
  };

  const busy = disconnectLoading || syncLoading || connectLoading || savingSetting !== null;
  const connected = status.connected && !status.needsReconnect;
  const waitTime = syncWait && formatNumber(syncWait.seconds, { style: 'unit', unit: 'second', unitDisplay: 'long' });

  if (recovery) {
    return (
      <div className={styles.subPageWrapper}>
        <h1 className={styles.subPageAppName}>{t('googleCalendar.recoveryTitle')}</h1>
        <p className={styles.note}>{t('googleCalendar.recoveryHint', { email: recovery.email })}</p>
        {error && <p role="alert" className={styles.feedbackError}>{error}</p>}
        <div className={styles.actionsRow}>
          {recovery.checking ? (
            <Button variant="primary" loading={statusLoading} disabled={statusLoading} onClick={() => {
              clearFeedback();
              setStatusLoading(true);
              setStatusRevision(value => value + 1);
            }}>
              {t('common:actions.retry')}
            </Button>
          ) : (
            <>
              <Button variant="primary" disabled={busy} onClick={() => void resolveRecovery('recover')}>
                {t('googleCalendar.recover')}
              </Button>
              {recovery.canConnectSeparately && (
                <Button variant="secondary" disabled={busy} onClick={() => void resolveRecovery('separate')}>
                  {t('googleCalendar.connectSeparately')}
                </Button>
              )}
            </>
          )}
          <Button variant="secondary" disabled={busy} onClick={() => void resolveRecovery()}>
            {t('common:actions.cancel')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.subPageWrapper}>
      {/* App identity header */}
      <div className={styles.subPageAppHeader}>
        <div className={styles.iconContainer}>
          <img
            src={googleCalendarIcon}
            alt={t('googleCalendar.title')}
            className={styles.appIcon}
            draggable={false}
          />
        </div>
        <h1 className={styles.subPageAppName}>{t('googleCalendar.title')}</h1>
      </div>

      <p className={styles.pageSubtitle}>{t('googleCalendar.subtitle')}</p>

      {!statusLoading && !settingsUnconfirmed && status.connected && (
        <div className={styles.formSection}>
          {accounts.length > 1 ? (
            <Select
              id="google-calendar-account"
              label={t('googleCalendar.account')}
              value={status.id}
              disabled={busy}
              onChange={event => { clearFeedback(); setSelectedId(event.target.value); }}
              options={accounts.map(account => ({
                value: account.id ?? '',
                label: (account.email ?? t('googleCalendar.original')) +
                  (account.needsReconnect ? t('googleCalendar.reconnectSuffix')
                    : account.exportTasks ? t('googleCalendar.destinationSuffix') : ''),
              }))}
            />
          ) : (
            <div className={styles.connectedRow}>
              {connected && <ConnectionChip />}
              <p className={`${styles.connectedPhone} ${styles.connectedAccount}`}>
                {status.email ?? t('googleCalendar.original')}
              </p>
            </div>
          )}
          {status.configured && status.id && (
            <div className={styles.actionsRow}>
              <Button variant="secondary" size="small" disabled={busy} onClick={() => void handleConnect()}>
                {t('googleCalendar.addAccount')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Feedback */}
      {statusLoading && <p className={styles.pageSubtitle}>{t('common:status.loading')}</p>}
      {error && <p className={styles.feedbackError}>{error}</p>}
      {!statusLoading && settingsUnconfirmed && (
        <Button variant="secondary" onClick={() => {
          clearFeedback();
          setStatusLoading(true);
          setStatusRevision(revision => revision + 1);
        }}>
          {t('common:actions.retry')}
        </Button>
      )}
      {syncWait && (
        <p className={styles.helperText}>
          {syncWait.reason === 'quota'
            ? t('googleCalendar.syncQuota', { wait: waitTime })
            : syncWait.reason === 'retry'
              ? t('googleCalendar.syncRetry', { wait: waitTime })
              : t('googleCalendar.syncCooldown', { wait: waitTime })}
        </p>
      )}
      {successMsg && <p className={styles.feedbackSuccess}>{successMsg}</p>}

      {/* ── NOT AVAILABLE ON THIS SERVER ──────────────────────────── */}
      {!statusLoading && !status.configured && !status.connected && (
        <p className={styles.helperText}>{t('googleCalendar.notAvailable')}</p>
      )}

      {!statusLoading && status.connected && confirmDisconnect && (
        <div className={styles.formSection}>
          <p className={styles.note}>
            {t('googleCalendar.confirmDisconnect', { email: status.email ?? t('googleCalendar.original') })}
          </p>
          <div className={styles.actionsRow}>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirmDisconnect(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="destructive" disabled={busy} loading={disconnectLoading} onClick={handleDisconnect}>
              {t('common:actions.disconnect')}
            </Button>
          </div>
        </div>
      )}

      {/* ── NOT CONNECTED ─────────────────────────────────────────── */}
      {!statusLoading && status.configured && !status.connected && (
        <div className={styles.formSection}>
          <Button variant="primary" loading={connectLoading} disabled={connectLoading} onClick={() => void handleConnect()}>
            {t('googleCalendar.connectWithGoogle')}
          </Button>
          <p className={styles.helperText}>{t('googleCalendar.redirectHelper')}</p>
        </div>
      )}

      {/* ── GOOGLE NO LONGER ACCEPTS THE CONNECTION ───────────────── */}
      {!statusLoading && status.connected && status.needsReconnect && !confirmDisconnect && (
        <div className={styles.formSection}>
          <p className={styles.note}>{t('googleCalendar.needsReconnect')}</p>
          <div className={styles.actionsRow}>
            <Button variant="primary" loading={connectLoading} disabled={busy} onClick={() => void handleConnect(true)}>
              {t('googleCalendar.reconnect')}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
              {t('common:actions.disconnect')}
            </Button>
          </div>
        </div>
      )}

      {/* ── CONNECTED ─────────────────────────────────────────────── */}
      {!statusLoading && !settingsUnconfirmed && connected && !confirmDisconnect && (
        <div className={styles.formSection}>
          <ListCardGroup>
            <ListCard
              as="li"
              icon={<CalendarCheck size={20} weight="regular" />}
              title={t('googleCalendar.importTitle')}
              description={t('googleCalendar.importDescription', { count: status.importDays })}
              action={
                <Switch
                  checked={status.importEvents}
                  disabled={savingSetting !== null || busy}
                  onChange={(value) => void handleToggle('importEvents', value)}
                  aria-label={t('googleCalendar.importTitle')}
                />
              }
            />
            <ListCard
              as="li"
              icon={<CalendarPlus size={20} weight="regular" />}
              title={t('googleCalendar.exportTitle')}
              description={accounts.length > 1
                ? t('googleCalendar.destinationDescription')
                : t('googleCalendar.exportDescription')}
              action={
                <Switch
                  checked={status.exportTasks}
                  disabled={savingSetting !== null || busy}
                  onChange={(value) => void handleToggle('exportTasks', value)}
                  aria-label={t('googleCalendar.exportTitle')}
                />
              }
            />
          </ListCardGroup>

          <div className={styles.actionsRow}>
            <Button variant="secondary" loading={syncLoading} disabled={busy} onClick={handleSyncNow}>
              {t('googleCalendar.syncNow')}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
              {t('common:actions.disconnect')}
            </Button>
          </div>

          <p className={styles.helperText}>{t('googleCalendar.syncHelper')}</p>
        </div>
      )}
    </div>
  );
}
