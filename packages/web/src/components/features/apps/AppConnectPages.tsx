/**
 * App connection pages — the body of the app dialog opened from the Apps page.
 * WhatsApp, the AI assistants and Google Calendar (GoogleCalendarConnectPage)
 * are available; the other apps stay disabled.
 *
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Nodes: 40001302-3829 / 40001305-4219 / 40001305-4296 (WA flow)
 */

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConnectionChip, Input } from '../../ui';
import { useAuth } from '../../../contexts/AuthContext';
import { formatWhatsAppPhone } from '../../../lib/whatsappPhone';
import { consumeUrlSecret } from '../../../lib/urlSecrets';
import { API_BASE_URL } from '../../../lib/apiBaseUrl';
import { i18n } from '../../../i18n';
import googleCalendarIcon from '../../../assets/icons/google-calendar.png';
import styles from './AppConnectPages.module.css';

// ============================================================================
// CONSTANTS
// ============================================================================

export const API_URL = API_BASE_URL;

// Returning from Google, the callback hands back a sealed handoff (main.tsx
// moved it out of the URL before analytics loaded). Redeem it with this user's
// token; the backend rejects one issued to a different account. Shared
// promise: StrictMode runs effects twice.
let gmailConfirmation: Promise<void> | null = null;

const completeGmailConnectFromUrl = (token: string): Promise<void> => {
  const params = new URLSearchParams(window.location.search);
  if (params.get('gmail') !== 'confirm') return gmailConfirmation ?? Promise.resolve();

  const url = new URL(window.location.href);
  url.searchParams.delete('gmail');
  window.history.replaceState({}, '', url.toString());
  const handoff = consumeUrlSecret('handoff');

  gmailConfirmation = (async () => {
    try {
      if (!handoff) throw new Error('missing_handoff');
      const res = await fetch(`${API_URL}/api/gmail/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ handoff }),
      });
      const data = await parseApiPayload(res);
      url.searchParams.set('gmail', res.ok ? 'connected' : 'error');
      if (!res.ok) url.searchParams.set('reason', String(data.error || 'unknown'));
    } catch (err) {
      url.searchParams.set('gmail', 'error');
      url.searchParams.set('reason', err instanceof Error && err.message === 'missing_handoff' ? 'missing_handoff' : 'network');
    }
    window.history.replaceState({}, '', url.toString());
  })();
  return gmailConfirmation;
};

export type AppId =
  | 'whatsapp'
  | 'ai'
  | 'gmail'
  | 'outlook-mail'
  | 'google-calendar'
  | 'alexa'
  | 'siri';

/**
 * An app of the Apps page. Its name and description are not stored here:
 * they live in the `apps` catalog (`catalog.<id>.name` / `.description`),
 * resolved at render time with `appName` / `appDescription`.
 */
export interface AppDefinition {
  id: AppId;
  icon: string;
  available: boolean;
}

export const APPS: AppDefinition[] = [
  { id: 'whatsapp', icon: '/icons/apps/whatsapp.svg', available: true },
  { id: 'ai', icon: '', available: true },
  { id: 'gmail', icon: '/icons/apps/gmail.svg', available: false },
  { id: 'outlook-mail', icon: '/icons/apps/outlook.svg', available: false },
  // Available once the backend has its Google OAuth settings (see AppsListView)
  { id: 'google-calendar', icon: googleCalendarIcon, available: true },
  { id: 'alexa', icon: '/icons/apps/alexa.svg', available: false },
  { id: 'siri', icon: '/icons/apps/siri.png', available: false },
];

/** The app's display name in the current language (call it in render). */
export function appName(appId: AppId): string {
  return i18n.t(`apps:catalog.${appId}.name`);
}

/** The app's one-line description in the current language (call it in render). */
export function appDescription(appId: AppId): string {
  return i18n.t(`apps:catalog.${appId}.description`);
}

// ============================================================================
// HELPERS
// ============================================================================

export const parseApiPayload = async (response: Response): Promise<Record<string, unknown>> => {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return response.json() as Promise<Record<string, unknown>>;
  }
  const rawText = await response.text();
  if (!rawText) return {};
  try {
    return JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return { error: rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
  }
};

// ============================================================================
// WHATSAPP CONNECTION SUB-PAGE
// ============================================================================

type WhatsAppState = 'initial' | 'awaitingCode' | 'connected';

export function WhatsAppConnectPage() {
  const { t } = useTranslation(['apps', 'common']);
  const { token, user, unlinkWhatsApp } = useAuth();
  const canUnlinkWhatsapp = Boolean(user?.email && user?.emailVerified);

  const [whatsappState, setWhatsappState] = useState<WhatsAppState>('initial');
  const [phone, setPhone] = useState('');
  const [linkedPhone, setLinkedPhone] = useState<string | null>(null);
  const [verificationCode, setVerificationCode] = useState('');

  const [statusLoading, setStatusLoading] = useState(false);
  const [requestLoading, setRequestLoading] = useState(false);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [unlinkLoading, setUnlinkLoading] = useState(false);

  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const clearFeedback = () => {
    setError('');
    setSuccessMsg('');
  };

  // Load current WhatsApp link status on mount
  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const load = async () => {
      setStatusLoading(true);
      try {
        const res = await fetch(`${API_URL}/api/users/whatsapp-link`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await parseApiPayload(res);
        if (!res.ok) return;
        if (cancelled) return;

        const fetchedPhone = typeof data.phone === 'string' ? data.phone : '';
        setLinkedPhone(fetchedPhone || null);
        setPhone(fetchedPhone);

        if (data.linked) {
          setWhatsappState('connected');
        } else if (data.awaitingCode) {
          setWhatsappState('awaitingCode');
        } else {
          setWhatsappState('initial');
        }
      } finally {
        if (!cancelled) setStatusLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Send verification code
  const handleRequestCode = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setRequestLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/users/whatsapp-link/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ phone }),
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('whatsapp.errors.sendCode')));

      setSuccessMsg(String(data.message || t('whatsapp.success.codeSent')));
      setLinkedPhone(typeof data.phone === 'string' ? data.phone : phone);
      setWhatsappState('awaitingCode');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('whatsapp.errors.sendCodeShort'));
    } finally {
      setRequestLoading(false);
    }
  };

  // Resend verification code
  const handleResendCode = async () => {
    clearFeedback();
    setRequestLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/users/whatsapp-link/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ phone }),
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('whatsapp.errors.resendCode')));
      setSuccessMsg(String(data.message || t('whatsapp.success.codeResent')));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('whatsapp.errors.resendCode'));
    } finally {
      setRequestLoading(false);
    }
  };

  // Confirm verification code
  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setVerifyLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/users/whatsapp-link/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ code: verificationCode }),
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('whatsapp.errors.verifyCode')));

      setSuccessMsg(String(data.message || t('whatsapp.success.linked')));
      setLinkedPhone(typeof data.phone === 'string' ? data.phone : linkedPhone);
      setVerificationCode('');
      setWhatsappState('connected');
      window.dispatchEvent(
        new CustomEvent('jarvi:whatsapp-link-changed', { detail: { linked: true } })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('whatsapp.errors.verifyCode'));
    } finally {
      setVerifyLoading(false);
    }
  };

  // Unlink WhatsApp
  const handleUnlink = async () => {
    clearFeedback();
    setUnlinkLoading(true);
    try {
      await unlinkWhatsApp();
      setSuccessMsg(t('whatsapp.success.unlinked'));
      setLinkedPhone(null);
      setPhone('');
      setVerificationCode('');
      setWhatsappState('initial');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('whatsapp.errors.unlink'));
    } finally {
      setUnlinkLoading(false);
    }
  };

  return (
    <div className={styles.subPageWrapper}>
      {/* App identity header */}
      <div className={styles.subPageAppHeader}>
        <div className={styles.iconContainer}>
          <img
            src="/icons/apps/whatsapp.svg"
            alt={t('whatsapp.iconAlt')}
            className={styles.appIcon}
            draggable={false}
          />
        </div>
        <h1 className={styles.subPageAppName}>{t('whatsapp.title')}</h1>
      </div>

      <p className={styles.pageSubtitle}>{t('whatsapp.subtitle')}</p>

      {/* Feedback */}
      {statusLoading && <p className={styles.pageSubtitle}>{t('common:status.loading')}</p>}
      {error && <p className={styles.feedbackError}>{error}</p>}
      {successMsg && <p className={styles.feedbackSuccess}>{successMsg}</p>}

      {/* ── INITIAL STATE ─────────────────────────────────────────── */}
      {whatsappState === 'initial' && (
        <form className={styles.formSection} onSubmit={handleRequestCode}>
          <div>
            <label className={styles.fieldLabel} htmlFor="wa-phone-initial">
              {t('whatsapp.phoneLabel')}
            </label>
            <div className={styles.inputRow}>
              <Input
                id="wa-phone-initial"
                name="phone"
                type="tel"
                placeholder={t('whatsapp.phonePlaceholder')}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                showLabel={false}
                required
              />
              <Button
                type="submit"
                variant="primary"
                loading={requestLoading}
                disabled={requestLoading}
              >
                {t('whatsapp.sendCode')}
              </Button>
            </div>
            <p className={styles.helperText}>{t('whatsapp.phoneHelper')}</p>
          </div>
        </form>
      )}

      {/* ── AWAITING CODE STATE ────────────────────────────────────── */}
      {whatsappState === 'awaitingCode' && (
        <form className={styles.formSection} onSubmit={handleVerifyCode}>
          <div>
            <label className={styles.fieldLabel} htmlFor="wa-phone-await">
              {t('whatsapp.phoneLabel')}
            </label>
            <div className={styles.inputRow}>
              <Input
                id="wa-phone-await"
                name="phone"
                type="tel"
                placeholder={t('whatsapp.phonePlaceholder')}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                showLabel={false}
              />
              <Button
                type="button"
                variant="secondary"
                loading={requestLoading}
                disabled={requestLoading}
                onClick={handleResendCode}
              >
                {t('whatsapp.resendCode')}
              </Button>
            </div>
          </div>

          <div>
            <label className={styles.fieldLabel} htmlFor="wa-code">
              {t('whatsapp.codeLabel')}
            </label>
            <div className={styles.inputRow}>
              <Input
                id="wa-code"
                name="code"
                type="text"
                placeholder={t('whatsapp.codePlaceholder')}
                value={verificationCode}
                onChange={(e) => setVerificationCode(e.target.value)}
                showLabel={false}
                required
              />
              <Button
                type="submit"
                variant="primary"
                loading={verifyLoading}
                disabled={verifyLoading}
              >
                {t('common:actions.confirm')}
              </Button>
            </div>
            <p className={styles.helperText}>{t('whatsapp.phoneHelper')}</p>
          </div>
        </form>
      )}

      {/* ── CONNECTED STATE ────────────────────────────────────────── */}
      {whatsappState === 'connected' && (
        <div className={styles.formSection}>
          <div className={styles.connectedRow}>
            <ConnectionChip />
            <p className={styles.connectedPhone}>
              {linkedPhone ? formatWhatsAppPhone(linkedPhone) : linkedPhone}
            </p>
            {canUnlinkWhatsapp && (
              <div className={styles.connectedActions}>
                <Button
                  variant="secondary"
                  loading={unlinkLoading}
                  disabled={unlinkLoading}
                  onClick={handleUnlink}
                >
                  {t('common:actions.disconnect')}
                </Button>
              </div>
            )}
          </div>
          {!canUnlinkWhatsapp && (
            <p className={styles.helperText}>
              {t('whatsapp.addEmailToUnlink')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// GMAIL CONNECTION SUB-PAGE
// ============================================================================

export function GmailConnectPage() {
  const { t } = useTranslation(['apps', 'common']);
  const { token } = useAuth();

  const [connected, setConnected] = useState(false);
  const [statusLoading, setStatusLoading] = useState(true);
  const [connectLoading, setConnectLoading] = useState(false);
  const [disconnectLoading, setDisconnectLoading] = useState(false);
  const [syncLoading, setSyncLoading] = useState(false);
  const [resyncLoading, setResyncLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const clearFeedback = () => {
    setError('');
    setSuccessMsg('');
  };

  // Check connection status on mount and when returning from OAuth redirect
  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const checkStatus = async () => {
      setStatusLoading(true);
      try {
        await completeGmailConnectFromUrl(token);

        const res = await fetch(`${API_URL}/api/gmail/status`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await parseApiPayload(res);
        if (cancelled) return;
        setConnected(Boolean(data.connected));

        // Handle query params set by the OAuth callback redirect
        const params = new URLSearchParams(window.location.search);
        const gmailParam = params.get('gmail');
        if (gmailParam === 'connected') {
          setSuccessMsg(t('gmail.success.connected'));
          setConnected(true);
          // Clean up URL
          const url = new URL(window.location.href);
          url.searchParams.delete('gmail');
          window.history.replaceState({}, '', url.toString());
        } else if (gmailParam === 'error') {
          const reason = params.get('reason') ?? 'unknown';
          setError(t('gmail.errors.connectFailed', { reason }));
          const errorUrl = new URL(window.location.href);
          errorUrl.searchParams.delete('gmail');
          errorUrl.searchParams.delete('reason');
          window.history.replaceState({}, '', errorUrl.toString());
        }
      } catch (err) {
        if (!cancelled) setError(t('gmail.errors.status'));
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
  }, [token]);

  const handleConnect = async () => {
    clearFeedback();
    setConnectLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/gmail/connect`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('gmail.errors.startConnect')));
      const url = typeof data.url === 'string' ? data.url : '';
      if (url) window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('gmail.errors.connect'));
    } finally {
      setConnectLoading(false);
    }
  };

  const handleDisconnect = async () => {
    clearFeedback();
    setDisconnectLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/gmail/disconnect`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('gmail.errors.disconnect')));
      setConnected(false);
      setSuccessMsg(t('gmail.success.disconnected'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('gmail.errors.disconnect'));
    } finally {
      setDisconnectLoading(false);
    }
  };

  /** "N tarefa(s) sugerida(s)…" from a sync response */
  const syncResultMessage = (data: Record<string, unknown>): string => {
    const created = typeof data.created === 'number' ? data.created : 0;
    const analyzed = typeof data.analyzed === 'number' ? data.analyzed : 0;
    return created > 0
      ? t('gmail.syncResultCreated', { created, analyzed })
      : t('gmail.syncResultNone', { analyzed });
  };

  const handleSyncNow = async () => {
    clearFeedback();
    setSyncLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/gmail/sync`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('gmail.errors.sync')));
      setSuccessMsg(syncResultMessage(data));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('gmail.errors.sync'));
    } finally {
      setSyncLoading(false);
    }
  };

  const handleResync = async () => {
    clearFeedback();
    setResyncLoading(true);
    try {
      // Clear processed history first so all emails are re-analyzed
      await fetch(`${API_URL}/api/gmail/processed`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      // Then run a fresh sync
      const res = await fetch(`${API_URL}/api/gmail/sync`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('gmail.errors.resync')));
      setSuccessMsg(syncResultMessage(data));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('gmail.errors.resync'));
    } finally {
      setResyncLoading(false);
    }
  };

  return (
    <div className={styles.subPageWrapper}>
      {/* App identity header */}
      <div className={styles.subPageAppHeader}>
        <div className={styles.iconContainer}>
          <img
            src="/icons/apps/gmail.svg"
            alt={t('gmail.title')}
            className={styles.appIcon}
            draggable={false}
          />
        </div>
        <h1 className={styles.subPageAppName}>{t('gmail.title')}</h1>
      </div>

      <p className={styles.pageSubtitle}>{t('gmail.subtitle')}</p>

      {/* Feedback */}
      {statusLoading && <p className={styles.pageSubtitle}>{t('common:status.loading')}</p>}
      {error && <p className={styles.feedbackError}>{error}</p>}
      {successMsg && <p className={styles.feedbackSuccess}>{successMsg}</p>}

      {/* ── NOT CONNECTED ─────────────────────────────────────────── */}
      {!statusLoading && !connected && (
        <div className={styles.formSection}>
          <Button
            variant="primary"
            loading={connectLoading}
            disabled={connectLoading}
            onClick={handleConnect}
          >
            {t('gmail.connectWithGoogle')}
          </Button>
          <p className={styles.helperText}>{t('gmail.redirectHelper')}</p>
        </div>
      )}

      {/* ── CONNECTED ─────────────────────────────────────────────── */}
      {!statusLoading && connected && (
        <div className={styles.formSection}>
          <div className={styles.connectedRow}>
            <ConnectionChip />
            <div className={styles.connectedActions}>
              <Button
                variant="secondary"
                loading={syncLoading}
                disabled={syncLoading || resyncLoading || disconnectLoading}
                onClick={handleSyncNow}
              >
                {t('gmail.syncNew')}
              </Button>
              <Button
                variant="secondary"
                loading={resyncLoading}
                disabled={resyncLoading || syncLoading || disconnectLoading}
                onClick={handleResync}
              >
                {t('gmail.reanalyzeAll')}
              </Button>
              <Button
                variant="secondary"
                loading={disconnectLoading}
                disabled={disconnectLoading || syncLoading || resyncLoading}
                onClick={handleDisconnect}
              >
                {t('common:actions.disconnect')}
              </Button>
            </div>
          </div>
          <p className={styles.helperText}>{t('gmail.syncHelper')}</p>
        </div>
      )}
    </div>
  );
}
