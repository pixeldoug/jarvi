import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';

import { getPathname } from '../i18n/navigation';
import { SiteDocument } from './components/SiteDocument/SiteDocument';
import { buildSiteMetadata } from './lib/seo';
import styles from './error.module.css';
import './styles/globals.css';

/**
 * The site's only 404 (Next 16 `global-not-found`, enabled by
 * `experimental.globalNotFound` in next.config.mjs). Every unknown URL lands
 * here because it matches no route (app/[locale]/layout.tsx sets
 * `dynamicParams = false` and there is no catch-all), so the page is
 * server-rendered with its content instead of an empty error shell.
 *
 * The language comes from the URL: proxy.ts (next-intl) tags `/en/…` requests
 * as en-US; anything it skips (e.g. a missing file) falls back to pt-BR.
 */
export async function generateMetadata(): Promise<Metadata> {
  return buildSiteMetadata(await getLocale());
}

export default async function GlobalNotFound() {
  const locale = await getLocale();
  const t = await getTranslations({ locale, namespace: 'notFound' });

  return (
    <SiteDocument locale={locale}>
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
          <Link href={getPathname({ locale, href: '/' })} className={styles.primaryButton}>
            {t('backHome')}
          </Link>
        </div>
      </div>
    </SiteDocument>
  );
}
