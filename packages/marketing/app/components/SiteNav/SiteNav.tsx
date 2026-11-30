import type { MouseEvent as ReactMouseEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { getPathname, Link } from '../../../i18n/navigation';
import { Button } from '../Button/Button';

/** Class names from the host page's CSS module (landing / manifesto). */
export type SiteNavClasses = {
  navBar: string;
  brandRow: string;
  navActions: string;
  /** Optional wrapper around the ghost buttons (landing hides them on mobile). */
  ghostGroup?: string;
};

type AnchorClick = (event: ReactMouseEvent<HTMLAnchorElement>) => void;

type SiteNavProps = {
  classes: SiteNavClasses;
  loginHref: string;
  signupHref: string;
  onLoginClick: AnchorClick;
  onSignupClick: AnchorClick;
  /** Brand links back home (manifesto); on the landing it is plain text. */
  brandLinksHome?: boolean;
  current?: 'manifesto';
};

const LOGO_SRC = '/assets/icons/logo-icon.svg';

export function SiteNav({
  classes,
  loginHref,
  signupHref,
  onLoginClick,
  onSignupClick,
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
      <Button
        href={getPathname({ locale, href: '/manifesto' })}
        variant="ghost"
        size="default"
        aria-current={current === 'manifesto' ? 'page' : undefined}
      >
        {t('manifesto')}
      </Button>
      <Button href={loginHref} variant="ghost" size="default" onClick={onLoginClick}>
        {t('login')}
      </Button>
    </>
  );

  return (
    <nav className={classes.navBar}>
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
        <Button href={signupHref} variant="primary" size="default" onClick={onSignupClick}>
          {t('signup')}
        </Button>
      </div>
    </nav>
  );
}
