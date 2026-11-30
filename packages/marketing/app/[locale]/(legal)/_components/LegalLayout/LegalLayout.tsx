import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { Link } from '../../../../../i18n/navigation';
import { SiteFooter } from '../../../../components/SiteFooter/SiteFooter';
import styles from './LegalLayout.module.css';

interface LegalLayoutProps {
  children: ReactNode;
}

export function LegalLayout({ children }: LegalLayoutProps) {
  const t = useTranslations('legal');

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.container}>
          <Link href="/" className={styles.brand}>
            <div className={styles.logoBox}>
              <img
                src="/assets/icons/logo-icon.svg"
                alt=""
                aria-hidden="true"
                width={22}
                height={25}
              />
            </div>
            <span>Jarvi</span>
          </Link>

          <Link href="/" className={styles.backLink}>
            {t('backToSite')}
          </Link>
        </div>
      </header>

      <main className={styles.main}>
        <div className={styles.container}>
          <article className={styles.prose}>{children}</article>
        </div>
      </main>

      <SiteFooter
        classes={{
          footer: styles.footer,
          container: styles.container,
          links: styles.footerLinks,
        }}
      />
    </div>
  );
}
