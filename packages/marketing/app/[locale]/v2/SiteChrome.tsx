'use client';

import { useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Poppins } from 'next/font/google';
import { useTranslations } from 'next-intl';
import { usePostHog } from 'posthog-js/react';
import styles from './HomeV2.module.css';
import { Link } from '../../../i18n/navigation';
import { Button } from '../../components/Button/Button';
import { APP_URL, withAttribution } from '../../lib/appLinks';
import { persistAttribution } from '../../lib/attribution';
import { trackLead } from '../../lib/metaPixelBootstrap';

/* Pieces shared by the v2 pages: fonts, attributed app links, navbar, final
   call to action and footer. */

const poppins = Poppins({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-poppins' });

/** Class names for <main> on every v2 page. */
export const pageClassName = `${styles.page} ${poppins.variable}`;

export type CtaLocation =
  | 'navbar'
  | 'hero'
  | 'plan_free'
  | 'plan_pro'
  | 'plan_table_free'
  | 'plan_table_pro'
  | 'cta_section'
  | 'login';

export type GoAttributed = (event: ReactMouseEvent<HTMLAnchorElement>, location: CtaLocation) => void;

/** Login and sign-up links that carry the visit's UTMs, plus click tracking. */
export function useAttributedLinks(
  page: string,
  initialLoginHref = `${APP_URL}/`,
  initialSignupHref = `${APP_URL}/criar-conta`,
) {
  const posthog = usePostHog();
  const [loginHref, setLoginHref] = useState(initialLoginHref);
  const [signupHref, setSignupHref] = useState(initialSignupHref);

  useEffect(() => {
    persistAttribution();
    setLoginHref(withAttribution(`${APP_URL}/`));
    setSignupHref(withAttribution(`${APP_URL}/criar-conta`));
  }, []);

  const goAttributed: GoAttributed = (event, location) => {
    if (location !== 'login') {
      posthog?.capture('cta_clicked', { location, page }, { send_instantly: true });
      trackLead(location);
    }
    const url = withAttribution(event.currentTarget.href);
    event.currentTarget.href = url;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    window.location.assign(url);
  };

  return { posthog, loginHref, signupHref, goAttributed };
}

type LinksProps = {
  signupHref: string;
  goAttributed: GoAttributed;
};

export function SiteNav({
  loginHref,
  signupHref,
  goAttributed,
  showPricing = true,
}: LinksProps & { loginHref: string; showPricing?: boolean }) {
  const t = useTranslations('v2.nav');
  return (
    <nav className={styles.nav} aria-label={t('ariaLabel')}>
      <Link href="/v2" className={styles.brand}>
        <img src="/assets/v2/jarvi-mark.svg" alt="" width={22} height={25} />
        <span>Jarvi</span>
      </Link>
      <div className={styles.navActions}>
        <Link href="/manifesto" className={`${styles.navLink} ${styles.hideOnMobile}`}>
          {t('manifesto')}
        </Link>
        {showPricing ? (
          <Link href="/v2/precos" className={`${styles.navLink} ${styles.hideOnMobile}`}>
            {t('pricing')}
          </Link>
        ) : null}
        <a href={loginHref} className={styles.navLink} onClick={(e) => goAttributed(e, 'login')}>
          {t('login')}
        </a>
        <Button
          className={styles.poppinsButton}
          href={signupHref}
          onClick={(e) => goAttributed(e, 'navbar')}
        >
          {t('signup')}
        </Button>
      </div>
    </nav>
  );
}

export function CtaFooter({ signupHref, goAttributed }: LinksProps) {
  const t = useTranslations('v2');
  return (
    <section className={styles.cta} aria-labelledby="cta-title">
      <img src="/assets/v2/cta-bg.jpg" alt="" className={styles.ctaImage} aria-hidden="true" />
      <div className={styles.ctaOverlay} aria-hidden="true" />
      <img src="/assets/v2/cta-curve.svg" alt="" className={styles.ctaCurve} aria-hidden="true" />
      <div className={styles.ctaContent}>
        <h2 id="cta-title" className={styles.ctaTitle}>
          {t('cta.title')}
        </h2>
        <p className={styles.ctaLead}>{t('cta.lead')}</p>
        <Button
          className={styles.poppinsButton}
          href={signupHref}
          size="lg"
          onClick={(e) => goAttributed(e, 'cta_section')}
        >
          {t('cta.button')}
        </Button>
      </div>
      <footer className={styles.footer}>
        <div className={styles.footerBrand}>
          <span className={styles.footerLogo}>
            <img src="/assets/v2/jarvi-mark.svg" alt="" width={22} height={25} />
          </span>
          <span>Jarvi</span>
        </div>
        <div className={styles.footerLinks}>
          <p>
            {t.rich('footer.madeBy', {
              link: (chunks) => (
                <a href="https://strides.digital" target="_blank" rel="noreferrer">
                  {chunks}
                </a>
              ),
            })}
          </p>
          <Link href="/manifesto">{t('footer.manifesto')}</Link>
          <Link href="/termos-de-uso">{t('footer.terms')}</Link>
          <Link href="/politica-de-privacidade">{t('footer.privacy')}</Link>
        </div>
      </footer>
    </section>
  );
}
