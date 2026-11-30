'use client';

import { useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { getPathname } from '../../i18n/navigation';
import { posthog } from '../lib/posthog';
import styles from '../error.module.css';

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalError({ error, reset }: ErrorPageProps) {
  const t = useTranslations('error');
  const locale = useLocale();

  useEffect(() => {
    posthog?.capture('app_error', {
      error_message: error.message,
      error_digest: error.digest,
      error_stack: error.stack,
    });
  }, [error]);

  return (
    <div className={styles.container}>
      <img
        src="/assets/icons/logo-icon.svg"
        alt="Jarvi"
        className={styles.logo}
        aria-hidden="true"
      />
      <h1 className={styles.title}>{t('title')}</h1>
      <p className={styles.description}>{t('description')}</p>
      <div className={styles.actions}>
        <button type="button" className={styles.primaryButton} onClick={reset}>
          {t('retry')}
        </button>
        {/* Full page load on purpose: it resets whatever state broke. */}
        <a href={getPathname({ locale, href: '/' })} className={styles.secondaryLink}>
          {t('backHome')}
        </a>
      </div>
    </div>
  );
}
