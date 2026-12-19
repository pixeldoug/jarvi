/**
 * App connection pages — the body of the app dialog opened from the Apps page.
 * Availability of mail and Calendar also depends on server configuration.
 *
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Nodes: 40001302-3829 / 40001305-4219 / 40001305-4296 (WA flow)
 */

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConnectionChip, Input } from '../../ui';
import { useAuth } from '../../../contexts/AuthContext';
import { formatWhatsAppPhone } from '../../../lib/whatsappPhone';
import { i18n } from '../../../i18n';
import googleCalendarIcon from '../../../assets/icons/google-calendar.png';
import styles from './AppConnectPages.module.css';

// ============================================================================
// CONSTANTS
// ============================================================================

export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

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
  { id: 'gmail', icon: '/icons/apps/gmail.svg', available: true },
  { id: 'outlook-mail', icon: '/icons/apps/outlook.svg', available: true },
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
