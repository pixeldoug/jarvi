'use client';

import { useTranslations } from 'next-intl';

import { openConsentPreferences } from '../../lib/consent';
import styles from './ConsentPreferencesButton.module.css';

/** Footer link that opens the consent banner again to change the choice. */
export function ConsentPreferencesButton({ className }: { className?: string }) {
  const t = useTranslations('consent');
  return (
    <button
      type="button"
      className={[styles.button, className].filter(Boolean).join(' ')}
      onClick={openConsentPreferences}
    >
      {t('preferences')}
    </button>
  );
}
