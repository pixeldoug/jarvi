import type { AnchorHTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { getPathname, Link } from '../../../i18n/navigation';
import { Button } from '../Button/Button';
import { linkClicks } from '../../lib/linkClicks';
import { NavMenu, navMenuLanguage, navMenuLink } from './NavMenu';

/** Class names from the host page's CSS module (landing / manifesto). */
export type SiteNavClasses = {
  navBar: string;
  brandRow: string;
  navActions: string;
  /** Optional wrapper around the ghost buttons (landing hides them on mobile). */
  ghostGroup?: string;
  /** The page's own look for the links and for the sign-up button, instead of the shared Button. */
  link?: string;
  signup?: string;
  /** With `language`: what the bar shows on computers, and the menu that takes its place on phones. */
  wide?: string;
  menu?: string;
  /** Log in, in the bar and in the menu: only one shows, by width. */
  login?: string;
  menuLogin?: string;
};

type AnchorClick = (event: ReactMouseEvent<HTMLAnchorElement>) => void;

type SiteNavProps = {
  classes: SiteNavClasses;
  loginHref: string;
  signupHref: string;
  onLoginClick: AnchorClick;
  onSignupClick: AnchorClick;
  /** Prices in place of Manifesto: on this same page (home v3) or at their own address. */
  pricingHref?: string;
  /** The page's own words, when they differ from the `nav` messages. */
  labels?: { login?: string; signup?: string };
  /** PT | EN: at the end of the bar, or inside the menu on phones. */
  language?: ReactNode;
  /** Brand links back home (manifesto); on the landing it is plain text. */
  brandLinksHome?: boolean;
};

const LOGO_SRC = '/assets/icons/logo-icon.svg';

type NavItemProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  variant: 'ghost' | 'primary';
  children: ReactNode;
};

/** The shared Button, or a plain link when the page brings its own class. */
function NavItem({ variant, className, onClick, ...props }: NavItemProps) {
  const link = { ...props, ...linkClicks(onClick) };
  return className ? <a className={className} {...link} /> : <Button variant={variant} size="default" {...link} />;
}

/** By width: on computers, on phones or not at all. Without the class, always there. */
function Shown({ by, children }: { by: string | undefined; children: ReactNode }) {
  return by ? <span className={by}>{children}</span> : children;
}

export function SiteNav({
  classes,
  loginHref,
  signupHref,
  onLoginClick,
  onSignupClick,
  pricingHref,
  labels,
  language,
  brandLinksHome = false,
}: SiteNavProps) {
  const t = useTranslations('nav');
  const tFooter = useTranslations('footer');
  const locale = useLocale();

  const brand = (
    <>
      <img src={LOGO_SRC} alt="" aria-hidden="true" width={22} height={25} />
      <span>Jarvi</span>
    </>
  );

  const login = labels?.login ?? t('login');
  const pricing = pricingHref ? (
    <NavItem href={pricingHref} variant="ghost" className={classes.link}>
      {t('pricing')}
    </NavItem>
  ) : null;

  const ghostButtons = (
    <>
      {pricing ? (
        <Shown by={classes.wide}>{pricing}</Shown>
      ) : (
        <NavItem
          href={getPathname({ locale, href: '/manifesto' })}
          variant="ghost"
          className={classes.link}
        >
          {t('manifesto')}
        </NavItem>
      )}
      <Shown by={classes.login}>
        <NavItem href={loginHref} variant="ghost" className={classes.link} onClick={onLoginClick}>
          {login}
        </NavItem>
      </Shown>
    </>
  );

  return (
    <nav className={classes.navBar} aria-label={t('ariaLabel')}>
      {brandLinksHome ? (
        <Link href="/" className={classes.brandRow} aria-label={t('homeAriaLabel')}>
          {brand}
        </Link>
      ) : (
        <div className={classes.brandRow}>{brand}</div>
      )}
      <div className={classes.navActions}>
        {classes.ghostGroup ? (
          <span className={classes.ghostGroup}>{ghostButtons}</span>
        ) : (
          ghostButtons
        )}
        <NavItem href={signupHref} variant="primary" className={classes.signup} onClick={onSignupClick}>
          {labels?.signup ?? t('signup')}
        </NavItem>
        {language ? <Shown by={classes.wide}>{language}</Shown> : null}
        {classes.menu ? (
          <NavMenu className={classes.menu}>
            {pricingHref ? <a href={pricingHref} className={navMenuLink}>{t('pricing')}</a> : null}
            <Shown by={classes.menuLogin}>
              <a href={loginHref} className={navMenuLink} {...linkClicks(onLoginClick)}>{login}</a>
            </Shown>
            <div className={navMenuLanguage}>
              <span>{tFooter('languageLabel')}</span>
              {language}
            </div>
          </NavMenu>
        ) : null}
      </div>
    </nav>
  );
}
