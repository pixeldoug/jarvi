import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../../src/components/ui/Button';
import { MailConnectPage as MailPage, type ArrivalProps } from '../../../src/components/features/apps/MailConnectPage';
import type { MailProvider } from '../../../src/components/features/apps/mailApi';
import styles from '../../../src/components/features/apps/AppConnectPages.module.css';
import { request } from './mailApi';

// This module is aliased into AppDialog only for the offline arrivals bundle.
type Phase = 'off' | 'waiting' | 'event' | 'recovered' | 'closed';
type Update = { phase: Phase };

function Arrivals({ provider, id, busy }: ArrivalProps) {
  const { t } = useTranslation('apps');
  const path = 'mail/' + provider + '/accounts/' + id + '/arrivals';
  const [phase, setPhase] = useState<Phase>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const stream = new EventSource('/api/' + path);
    stream.onmessage = event => {
      const { phase } = JSON.parse(event.data) as Update;
      setFailed(false);
      setPhase(phase);
      if (phase === 'closed') stream.close();
    };
    stream.onerror = () => setFailed(true);
    return () => stream.close();
  }, [path]);

  const toggle = async () => {
    setSaving(true);
    try {
      await request(path, phase === 'off' ? { enabled: true, consent: true } : { enabled: false });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={styles.formSection}>
      <p className={styles.note} role="status">
        {failed || phase === 'closed' ? t('arrivalLab.closed') : phase ? t(`arrivalLab.${phase}` as const) : null}
      </p>
      {phase && phase !== 'off' && phase !== 'closed' &&
        <p className={styles.note}>{t('arrivalLab.taskList')}</p>}
      {phase && phase !== 'closed' && (
        <div className={styles.actionsRow}>
          <Button variant={phase === 'off' ? 'primary' : 'secondary'} loading={saving}
            disabled={busy || (failed && phase === 'off')} onClick={toggle}>
            {phase === 'off' ? t('arrivalLab.enable') : t('arrivalLab.disable')}
          </Button>
        </div>
      )}
    </div>
  );
}

export function MailConnectPage({ provider }: { provider: MailProvider }) {
  return <MailPage provider={provider} Arrivals={Arrivals} />;
}
