'use client';

import { useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { usePostHog } from 'posthog-js/react';
import styles from './ManifestoPage.module.css';
import { Button } from '../components/Button/Button';
import { CurveDivider } from '../components/CurveDivider/CurveDivider';
import { SiteFooter } from '../components/SiteFooter/SiteFooter';
import { SiteNav } from '../components/SiteNav/SiteNav';
import { APP_LOGIN_PATH, APP_SIGNUP_PATH, APP_URL, withAttribution } from '../lib/appLinks';
import { persistAttribution } from '../lib/attribution';
import { trackLead } from '../lib/metaPixelBootstrap';
import { LocaleToggle } from '../[locale]/(site)/SiteChrome';
import type { Locale } from '../../i18n/locale';
import { getPathname } from '../../i18n/navigation';

const assets = {
  closingBg: '/assets/images/cta-bg.avif',
};

type ManifestoPageProps = {
  /** The essay body for the current locale (content/manifesto/<locale>.tsx). */
  children: ReactNode;
  initialLoginHref?: string;
  initialSignupHref?: string;
};

export default function ManifestoPage({
  children,
  initialLoginHref = `${APP_URL}${APP_LOGIN_PATH}`,
  initialSignupHref = `${APP_URL}${APP_SIGNUP_PATH}`,
}: ManifestoPageProps) {
  const tCta = useTranslations('cta');
  // The same words as the home page (v3).
  const tHome = useTranslations('v3');
  const locale = useLocale() as Locale;
  const posthog = usePostHog();
  const [loginHref, setLoginHref] = useState(initialLoginHref);
  const [signupHref, setSignupHref] = useState(initialSignupHref);

  useEffect(() => {
    persistAttribution();
    setLoginHref(withAttribution(`${APP_URL}${APP_LOGIN_PATH}`, locale));
    setSignupHref(withAttribution(`${APP_URL}${APP_SIGNUP_PATH}`, locale));
  }, [locale]);

  const goAttributed = (
    event: ReactMouseEvent<HTMLAnchorElement>,
    location: 'manifesto_navbar' | 'manifesto_cta' | 'login',
  ) => {
    if (location !== 'login') {
      posthog?.capture('cta_clicked', { location }, { send_instantly: true });
      trackLead(location);
    }

    const url = withAttribution(event.currentTarget.href, locale);
    event.currentTarget.href = url;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    window.location.assign(url);
  };

  return (
    <main className={styles.page}>
      {/* Navbar */}
      <div className={`${styles.navWrapper} ${styles.reveal} ${styles.revealDelay1}`}>
        <SiteNav
          classes={{
            navBar: styles.navBar,
            brandRow: styles.brandRow,
            navActions: styles.navActions,
            wide: styles.navWide,
            menu: styles.navMenu,
            login: styles.navLogin,
            menuLogin: styles.navMenuLogin,
          }}
          labels={{ login: tHome('nav.login'), signup: tHome('cta') }}
          pricingHref={getPathname({ locale, href: '/precos' })}
          language={<LocaleToggle className={styles.navLocale} />}
          loginHref={loginHref}
          signupHref={signupHref}
          onLoginClick={(event) => goAttributed(event, 'login')}
          onSignupClick={(event) => goAttributed(event, 'manifesto_navbar')}
          brandLinksHome
        />
      </div>

      {/* Manifesto */}
      <article className={`${styles.article} ${styles.reveal} ${styles.revealDelay2}`}>
        {children}
      </article>

      {/* Closing */}
      <section className={styles.closingSection}>
        <img src={assets.closingBg} alt="" aria-hidden="true" className={styles.closingBgImage} loading="lazy" />
        <div className={styles.closingBgBlur} />
        <div className={styles.closingBgDetailTop} aria-hidden="true">
          <CurveDivider className={styles.closingBgDetailImg} />
        </div>

        <div className={styles.closingContent}>
          <h2 className={styles.closingTitle}>{tCta('title')}</h2>
          <p className={styles.closingDescription}>{tHome('hero.guarantee')}</p>
          <Button
            href={signupHref}
            variant="primary"
            size="lg"
            onClick={(event) => goAttributed(event, 'manifesto_cta')}
          >
            {tHome('cta')}
          </Button>
        </div>

        <SiteFooter
          classes={{
            footer: styles.footer,
            brand: styles.footerBrand,
            logoBox: styles.footerLogoBox,
            links: styles.footerLinks,
            legal: styles.footerLegal,
            link: styles.footerLink,
          }}
          current="manifesto"
        />
      </section>
    </main>
  );
}
