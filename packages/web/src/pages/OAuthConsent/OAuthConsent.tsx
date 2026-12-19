import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { Button, Loading } from '../../components/ui';
import { NotesPermission } from '../../components/features/apps/NotesPermission';
import { useAuth } from '../../contexts/AuthContext';
import { API_BASE_URL as API_URL } from '../../lib/apiBaseUrl';
import styles from './OAuthConsent.module.css';

export function OAuthConsentPage() {
  const [params] = useSearchParams();
  const { user } = useAuth();
  // A different request or account must never inherit a previous choice.
  return <ConsentRequest key={`${user?.id}:${params.toString()}`} params={params} />;
}

function ConsentRequest({ params }: { params: URLSearchParams }) {
  const navigate = useNavigate();
  const { t } = useTranslation('auth');
  const { token, user, isLoading } = useAuth();
  const [pending, setPending] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState('');
  const [notesApproved, setNotesApproved] = useState(false);

  const clientId = params.get('client_id') || '';
  const redirectUri = params.get('redirect_uri') || '';
  // Name and destination come from the client's registration, never from this
  // URL, which anyone can craft (e.g. client_name=Jarvi with their own redirect).
  const [client, setClient] = useState<{ name: string; redirectHost: string } | null>(null);
  const [clientError, setClientError] = useState(false);
  const payload = {
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: params.get('code_challenge') || '',
    code_challenge_method: params.get('code_challenge_method') || 'S256',
    state: params.get('state') || '',
    scope: params.get('scope') || 'tasks',
    resource: params.get('resource') || '',
  };
  const notesRequested = payload.scope.split(' ').includes('notes');

  useEffect(() => {
    if (!clientId || !redirectUri) return;
    let cancelled = false;
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri });
    fetch(`${API_URL}/api/oauth/client?${query.toString()}`)
      .then(async (response) => {
        const data = (await response.json()) as { name?: string; redirect_host?: string };
        if (cancelled) return;
        if (!response.ok || !data.name || !data.redirect_host) {
          setClientError(true);
          return;
        }
        setClient({ name: data.name, redirectHost: data.redirect_host });
      })
      .catch(() => {
        if (!cancelled) setClientError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, redirectUri]);

  useEffect(() => {
    if (isLoading || token) return;
    const next = `/oauth/consent?${params.toString()}`;
    navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true });
  }, [isLoading, token, navigate, params]);

  const missing = !clientId || !redirectUri || !payload.code_challenge || clientError;
  if (isLoading || !token || !user || (!missing && !client)) return <Loading centered size="lg" />;
  const clientName = client?.name ?? t('oauthConsent.unknownClient');

  const finish = async (decision: 'allow' | 'deny') => {
    setError('');
    setPending(decision);
    try {
      const response = await fetch(`${API_URL}/api/oauth/${decision === 'allow' ? 'approve' : 'deny'}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(decision === 'allow' ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(decision === 'allow'
          ? { ...payload, notesApproved: notesRequested && notesApproved }
          : payload),
      });
      const data = (await response.json()) as { redirectTo?: string; error_description?: string };
      if (!response.ok || !data.redirectTo) {
        setError(data.error_description || t('oauthConsent.failed'));
        return;
      }
      window.location.assign(data.redirectTo);
    } catch {
      setError(t('oauthConsent.failed'));
    } finally {
      setPending(null);
    }
  };

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <h1 className={styles.title}>{t('oauthConsent.title', { clientName })}</h1>
        {missing ? (
          <p className={styles.body}>{t('oauthConsent.incomplete')}</p>
        ) : (
          <>
            <p className={styles.body}>
              {t('oauthConsent.access', { clientName, account: user.name || user.email })}
            </p>
            <p className={styles.body}>
              <Trans
                t={t}
                i18nKey="oauthConsent.destination"
                values={{ host: client?.redirectHost ?? '' }}
                components={{ strong: <strong /> }}
              />
            </p>
            <p className={styles.body}>
              {t('oauthConsent.limits')}
            </p>
            {notesRequested && (
              <NotesPermission
                checked={notesApproved}
                disabled={pending !== null}
                onChange={setNotesApproved}
                hint={t('oauthConsent.previousAccess')}
              />
            )}
            <div className={styles.actions}>
              <Button
                variant="secondary"
                onClick={() => void finish('deny')}
                disabled={pending !== null}
              >
                {t('oauthConsent.deny')}
              </Button>
              <Button
                variant="primary"
                onClick={() => void finish('allow')}
                disabled={pending !== null}
              >
                {pending === 'allow' ? t('oauthConsent.connecting') : t('oauthConsent.allow')}
              </Button>
            </div>
          </>
        )}
        {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      </section>
    </main>
  );
}
