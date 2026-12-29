import type { AnchorHTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { getPathname, Link } from '../../../i18n/navigation';
import { Button } from '../Button/Button';
import { linkClicks } from '../../lib/linkClicks';

/** Class names from the host page's CSS module (landing / manifesto). */
export type SiteNavClasses = {
  navBar: string;
  brandRow: string;
  navActions: string;
  /** Optional wrapper around the ghost buttons (landing hides them on mobile). */
  ghostGroup?: string;
  /** The page's own look for the links and for the sign-up button, instead of the shared Button. */
  link?: string;
  pricing?: string;
  signup?: string;
};

type AnchorClick = (event: ReactMouseEvent<HTMLAnchorElement>) => void;

type SiteNavProps = {
  classes: SiteNavClasses;
  loginHref: string;
  signupHref: string;
  onLoginClick: AnchorClick;
  onSignupClick: AnchorClick;
  /** Prices on this same page, in place of Manifesto (home v3). */
  pricingHref?: string;
  /** The page's own words, when they differ from the `nav` messages. */
  labels?: { login?: string; signup?: string };
  /** Brand links back home (manifesto); on the landing it is plain text. */
  brandLinksHome?: boolean;
  current?: 'manifesto';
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

export function SiteNav({
  classes,
  loginHref,
  signupHref,
  onLoginClick,
  onSignupClick,
  pricingHref,
  labels,
  brandLinksHome = false,
  current,
}: SiteNavProps) {
  const t = useTranslations('nav');
  const locale = useLocale();

  const brand = (
    <>
      <img src={LOGO_SRC} alt="" aria-hidden="true" width={22} height={25} />
      <span>Jarvi</span>
    </>
  );

  const ghostButtons = (
    <>
      {pricingHref ? (
        <NavItem href={pricingHref} variant="ghost" className={[classes.link, classes.pricing].filter(Boolean).join(' ')}>
          {t('pricing')}
        </NavItem>
      ) : (
        <NavItem
          href={getPathname({ locale, href: '/manifesto' })}
          variant="ghost"
          className={classes.link}
          aria-current={current === 'manifesto' ? 'page' : undefined}
        >
          {t('manifesto')}
        </NavItem>
      )}
      <NavItem href={loginHref} variant="ghost" className={classes.link} onClick={onLoginClick}>
        {labels?.login ?? t('login')}
      </NavItem>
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
      </div>
    </nav>
  );
}
