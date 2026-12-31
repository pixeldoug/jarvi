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
import { NavMenu, navMenuLanguage, navMenuLink } from '../../components/SiteNav/NavMenu';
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
      if (target === url || event.altKey) return;
      // Not through the link: session replays record its address.
      event.preventDefault();
      window.open(target, '_blank', 'noopener');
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
  current,
  likeHome = false,
}: LinksProps & {
  loginHref: string;
  current?: 'pricing';
  /** The same menu as the home page of the official offer (v3). */
  likeHome?: boolean;
}) {
  const t = useTranslations('v2.nav');
  const tNav = useTranslations('nav');
  const tHome = useTranslations('v3');
  const login = likeHome ? tHome('nav.login') : t('login');
  // On the pricing page, Preço stays only where it keeps the menu like the home's.
  const pages = [
    ...(likeHome ? [] : [{ href: '/manifesto' as const, label: t('manifesto') }]),
    ...(current === 'pricing' && !likeHome ? [] : [{ href: '/precos' as const, label: t('pricing') }]),
  ];
  const pageLinks = (className: string) =>
    pages.map(({ href, label }) => (
      <Link
        key={href}
        href={href}
        className={className}
        aria-current={current === 'pricing' && href === '/precos' ? 'page' : undefined}
      >
        {label}
      </Link>
    ));

  return (
    <nav className={`${styles.nav} ${likeHome ? styles.navLongCta : ''}`} aria-label={t('ariaLabel')}>
      <Link href="/" className={styles.brand} aria-label={tNav('homeAriaLabel')}>
        <img src="/assets/v2/jarvi-mark.svg" alt="" width={22} height={25} />
        <span>Jarvi</span>
      </Link>
      <div className={styles.navActions}>
        {pageLinks(`${styles.navLink} ${styles.hideOnMobile}`)}
        <a href={loginHref} className={`${styles.navLink} ${styles.navLogin}`} onClick={(e) => goAttributed(e, 'login')}>
          {login}
        </a>
        <Button
          className={styles.poppinsButton}
          href={signupHref}
          onClick={(e) => goAttributed(e, 'navbar')}
        >
          {likeHome ? tHome('cta') : t('signup')}
        </Button>
        <LocaleToggle className={`${styles.hideOnMobile} ${styles.localeToggleEnd}`} />
        <NavMenu className={styles.navMenuSlot}>
          {pageLinks(navMenuLink)}
          {/* Very narrow screens: Login leaves the bar and lives here. */}
          <a
            href={loginHref}
            className={`${navMenuLink} ${styles.navMenuLogin}`}
            onClick={(e) => goAttributed(e, 'login')}
          >
            {login}
          </a>
          <div className={navMenuLanguage}>
            <span>{t('language')}</span>
            <LocaleToggle className={styles.localeToggleMenu} />
          </div>
        </NavMenu>
      </div>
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
