'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Link } from '../../../i18n/navigation';
import {
  CONSENT_OPEN_EVENT,
  clearTrackerStorage,
  hasTrackingConsent,
  readConsent,
  writeConsent,
} from '../../lib/consent';
import { startPostHog, stopPostHog } from '../../lib/posthog';
import { Button } from '../Button/Button';
import styles from './ConsentBanner.module.css';

type ConsentBannerProps = {
  /** The pixels' inline bootstraps, run when the visitor accepts. */
  bootstraps: string[];
};

/**
 * Asks before any tracker runs (lib/consent). Shown until the visitor chooses;
 * the footer's "Preferências de cookies" opens it again. Not a modal: the page
 * stays usable, and nothing is tracked while it is open.
 */
export function ConsentBanner({ bootstraps }: ConsentBannerProps) {
  const t = useTranslations('consent');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const choice = readConsent();
    // After a refusal, drop what is left (PostHog's opt-out marker from the
    // reload, cookies from before the choice).
    if (choice === 'denied') clearTrackerStorage();
    setOpen(choice === null);
    const reopen = () => setOpen(true);
    window.addEventListener(CONSENT_OPEN_EVENT, reopen);
    return () => window.removeEventListener(CONSENT_OPEN_EVENT, reopen);
  }, []);

  const accept = () => {
    const alreadyRunning = hasTrackingConsent();
    if (!alreadyRunning) clearTrackerStorage();
    writeConsent('granted');
    setOpen(false);
    if (alreadyRunning) return;
    for (const code of bootstraps) {
      const script = document.createElement('script');
      script.text = code;
      document.body.appendChild(script);
    }
    startPostHog();
  };

  const decline = () => {
    const wasRunning = hasTrackingConsent();
    // Clear first, then stop: PostHog's opt-out marker must survive until the
    // reload below, or it would still send $pageleave.
    clearTrackerStorage();
    if (wasRunning) {
      stopPostHog();
      window.fbq?.('consent', 'revoke');
    }
    writeConsent('denied');
    setOpen(false);
    // Trackers that already run cannot be unloaded: start the page over.
    if (wasRunning) window.location.reload();
  };

  if (!open) return null;

  return (
    <section className={styles.banner} aria-label={t('label')}>
      <p className={styles.text}>
        {t.rich('text', {
          privacy: (chunks) => (
            <Link href="/politica-de-privacidade" className={styles.link}>
              {chunks}
            </Link>
          ),
        })}
      </p>
      <div className={styles.actions}>
        <Button variant="secondary" className={styles.button} onClick={decline}>
          {t('decline')}
        </Button>
        <Button variant="primary" className={styles.button} onClick={accept}>
          {t('accept')}
        </Button>
      </div>
    </section>
  );
}
