'use client';

import { useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Poppins } from 'next/font/google';
import { useLocale, useTranslations } from 'next-intl';
import { usePostHog } from 'posthog-js/react';
import styles from './HomeV2.module.css';
import { LOCALE_NAMES, LOCALE_QUERY_PARAM, SUPPORTED_LOCALES, type Locale } from '../../../i18n/locale';
import { Link, getPathname, usePathname } from '../../../i18n/navigation';
import { Button } from '../../components/Button/Button';
import { APP_LOGIN_PATH, APP_SIGNUP_PATH, APP_URL, withAttribution, withSignupTasks } from '../../lib/appLinks';
import { OFFER_COOKIE } from '../../lib/chatgptOffer';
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

export type GoAttributed = (
  event: ReactMouseEvent<HTMLAnchorElement>,
  location: CtaLocation,
  /** Written on the page, to start the account with. */
  tasks?: string[],
) => void;

/** Login and sign-up links that carry the visit's UTMs, plus click tracking. */
export function useAttributedLinks(
  page: string,
  initialLoginHref = `${APP_URL}/`,
  initialSignupHref = `${APP_URL}/criar-conta`,
) {
  const posthog = usePostHog();
  const locale = useLocale() as Locale;
  const [loginHref, setLoginHref] = useState(initialLoginHref);
  const [signupHref, setSignupHref] = useState(initialSignupHref);

  useEffect(() => {
    persistAttribution();
    setLoginHref(withAttribution(`${APP_URL}${APP_LOGIN_PATH}`, locale));
    setSignupHref(withAttribution(`${APP_URL}${APP_SIGNUP_PATH}`, locale));
  }, [locale]);

  const goAttributed: GoAttributed = (event, location, tasks = []) => {
    if (location !== 'login') {
      const cookie = document.cookie.split('; ').find((part) => part.startsWith(OFFER_COOKIE + '='));
      const arm = cookie?.match(/^[^=]+=[0-9a-f-]{36}\.([ABC])\./)?.[1];
      posthog?.capture('cta_clicked', {
        location, page, ...(arm ? { chatgpt_pro_v2: arm } : {}),
      }, { send_instantly: true });
      trackLead(location);
    }
    const link = event.currentTarget;
    const url = withAttribution(link.href, locale);
    const target = withSignupTasks(url, tasks);
    link.href = url;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      if (target === url) return;
      // The browser opens the new tab right after this. The link then goes back,
      // because analytics read the address of the links that are clicked.
      link.href = target;
      window.setTimeout(() => {
        link.href = url;
      });
      return;
    }
    event.preventDefault();
    window.location.assign(target);
  };

  return { posthog, loginHref, signupHref, goAttributed };
}

type LinksProps = {
  signupHref: string;
  goAttributed: GoAttributed;
};

const LOCALE_SHORT: Record<Locale, string> = { 'pt-BR': 'PT', 'en-US': 'EN' };

/**
 * PT | EN: the current language, and a link to this same page in the other.
 * Plain anchors with `?lang=` (full load), like the site's LanguageSwitcher:
 * proxy.ts saves the choice in the `jarvi_locale` cookie (shared with the
 * app) and redirects to the clean URL.
 */
export function LocaleToggle({ className = '' }: { className?: string }) {
  const locale = useLocale() as Locale;
  const pathname = usePathname();
  const t = useTranslations('footer');
  return (
    <span className={`${styles.localeToggle} ${className}`} role="group" aria-label={t('languageLabel')}>
      {SUPPORTED_LOCALES.map((option) =>
        option === locale ? (
          <span key={option} className={`${styles.localeOption} ${styles.localeActive}`} aria-current="true" lang={option} title={LOCALE_NAMES[option]}>
            {LOCALE_SHORT[option]}
          </span>
        ) : (
          <a
            key={option}
            href={`${getPathname({ locale: option, href: pathname })}?${LOCALE_QUERY_PARAM}=${option}`}
            hrefLang={option}
            lang={option}
            className={styles.localeOption}
            title={LOCALE_NAMES[option]}
            aria-label={LOCALE_NAMES[option]}
          >
            {LOCALE_SHORT[option]}
          </a>
        ),
      )}
    </span>
  );
}

export function SiteNav({
  loginHref,
  signupHref,
  goAttributed,
  showPricing = true,
}: LinksProps & { loginHref: string; showPricing?: boolean }) {
  const t = useTranslations('v2.nav');
  // Phones: Manifesto, Preço and PT | EN move into a menu under the bar.
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    const onResize = () => {
      if (window.innerWidth > 720) setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [menuOpen]);

  return (
    <nav className={styles.nav} aria-label={t('ariaLabel')}>
      <Link href="/" className={styles.brand}>
        <img src="/assets/v2/jarvi-mark.svg" alt="" width={22} height={25} />
        <span>Jarvi</span>
      </Link>
      <div className={styles.navActions}>
        <Link href="/manifesto" className={`${styles.navLink} ${styles.hideOnMobile}`}>
          {t('manifesto')}
        </Link>
        {showPricing ? (
          <Link href="/precos" className={`${styles.navLink} ${styles.hideOnMobile}`}>
            {t('pricing')}
          </Link>
        ) : null}
        <a href={loginHref} className={`${styles.navLink} ${styles.navLogin}`} onClick={(e) => goAttributed(e, 'login')}>
          {t('login')}
        </a>
        <Button
          className={styles.poppinsButton}
          href={signupHref}
          onClick={(e) => goAttributed(e, 'navbar')}
        >
          {t('signup')}
        </Button>
        <LocaleToggle className={`${styles.hideOnMobile} ${styles.localeToggleEnd}`} />
        <button
          type="button"
          className={styles.menuButton}
          aria-expanded={menuOpen}
          aria-controls="v2-nav-menu"
          aria-label={menuOpen ? t('closeMenu') : t('openMenu')}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            {menuOpen ? (
              <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            ) : (
              <path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            )}
          </svg>
        </button>
      </div>
      {menuOpen ? (
        <div id="v2-nav-menu" className={styles.navMenu}>
          <Link href="/manifesto" className={styles.navMenuLink} onClick={() => setMenuOpen(false)}>
            {t('manifesto')}
          </Link>
          {showPricing ? (
            <Link href="/precos" className={styles.navMenuLink} onClick={() => setMenuOpen(false)}>
              {t('pricing')}
            </Link>
          ) : null}
          {/* Very narrow screens: Login leaves the bar and lives here. */}
          <a
            href={loginHref}
            className={`${styles.navMenuLink} ${styles.navMenuLogin}`}
            onClick={(e) => goAttributed(e, 'login')}
          >
            {t('login')}
          </a>
          <div className={styles.navMenuLanguage}>
            <span>{t('language')}</span>
            <LocaleToggle className={styles.localeToggleMenu} />
          </div>
        </div>
      ) : null}
    </nav>
  );
}

export function CtaFooter({ signupHref, goAttributed, variant }: LinksProps & { variant?: 'B' | 'C' }) {
  const t = useTranslations('v2');
  return (
    <section className={styles.cta} aria-labelledby="cta-title">
      <img src="/assets/v2/cta-bg.jpg" alt="" className={styles.ctaImage} loading="lazy" aria-hidden="true" />
      <div className={styles.ctaOverlay} aria-hidden="true" />
      <img src="/assets/v2/cta-curve.svg" alt="" className={styles.ctaCurve} loading="lazy" aria-hidden="true" />
      <div className={styles.ctaContent}>
        <h2 id="cta-title" className={styles.ctaTitle}>
          {t('cta.title')}
        </h2>
        <p className={styles.ctaLead}>{t(variant === 'B' ? 'plans.noCardIntro' : variant ? 'plans.cardIntro' : 'cta.lead')}</p>
        <Button
          className={styles.poppinsButton}
          href={signupHref}
          size="lg"
          onClick={(e) => goAttributed(e, 'cta_section')}
        >
          {t(variant ? 'plans.tryPro' : 'cta.button')}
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
          <LocaleToggle className={styles.localeToggleFooter} />
        </div>
      </footer>
    </section>
  );
}
