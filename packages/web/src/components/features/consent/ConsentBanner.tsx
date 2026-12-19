/**
 * ConsentBanner - Jarvi Web
 *
 * Asks before PostHog, the Meta Pixel and the OpenAI Pixel run (lib/consent).
 * Shown until the person chooses here or on the site (shared cookie); the
 * choice can be changed later in Settings → Minha Conta. Not a modal: the app
 * stays usable, and nothing is tracked while it is open.
 */

import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '../../ui';
import { useLocale } from '../../../i18n';
import { CONSENT_CHANGE_EVENT, chooseTracking, readConsent } from '../../../lib/consent';
import { privacyPolicyUrl } from './privacyPolicyUrl';
import styles from './ConsentBanner.module.css';

export function ConsentBanner() {
  const { t } = useTranslation('common');
  const locale = useLocale();
  const [open, setOpen] = useState(() => readConsent() === null);

  useEffect(() => {
    const onChange = () => setOpen(readConsent() === null);
    window.addEventListener(CONSENT_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CONSENT_CHANGE_EVENT, onChange);
  }, []);

  if (!open) return null;

  return (
    <section className={styles.banner} aria-label={t('consent.label')}>
      <p className={styles.text}>
        <Trans
          t={t}
          i18nKey="consent.text"
          components={{
            privacy: (
              <a href={privacyPolicyUrl(locale)} target="_blank" rel="noreferrer" className={styles.link} />
            ),
          }}
        />
      </p>
      <div className={styles.actions}>
        <Button variant="secondary" size="small" onClick={() => chooseTracking('denied')}>
          {t('consent.decline')}
        </Button>
        <Button variant="primary" size="small" onClick={() => chooseTracking('granted')}>
          {t('consent.accept')}
        </Button>
      </div>
    </section>
  );
}
