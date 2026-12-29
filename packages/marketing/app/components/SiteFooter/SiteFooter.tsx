import { useTranslations } from 'next-intl';

import { Link } from '../../../i18n/navigation';
import { ConsentPreferencesButton } from '../ConsentBanner/ConsentPreferencesButton';
import { LanguageSwitcher } from '../LanguageSwitcher/LanguageSwitcher';

/**
 * Class names from the host page's CSS module, so each page keeps its own look
 * while the copy and links live in one place.
 *
 * - With `container`: the legal layout (legal line + links inside a container).
 * - Without it: landing / manifesto (brand block + links row).
 */
export type SiteFooterClasses = {
  footer: string;
  links: string;
  container?: string;
  brand?: string;
  logoBox?: string;
  legal?: string;
  link?: string;
};

type SiteFooterProps = {
  classes: SiteFooterClasses;
  className?: string;
  current?: 'manifesto';
};

const STRIDES_URL = 'https://strides.digital';

export function SiteFooter({ classes, className, current }: SiteFooterProps) {
  const t = useTranslations('footer');
  const footerClassName = [classes.footer, className].filter(Boolean).join(' ');

  const legalLine = (
    <p className={classes.legal}>
      {t.rich('madeBy', {
        year: String(new Date().getFullYear()),
        link: (chunks) => (
          <a href={STRIDES_URL} target="_blank" rel="noreferrer">
            {chunks}
          </a>
        ),
      })}
    </p>
  );

  const links = (
    <>
      <Link
        href="/manifesto"
        className={classes.link}
        aria-current={current === 'manifesto' ? 'page' : undefined}
      >
        {t('manifesto')}
      </Link>
      <Link href="/termos-de-uso" className={classes.link}>
        {t('terms')}
      </Link>
      <Link href="/politica-de-privacidade" className={classes.link}>
        {t('privacy')}
      </Link>
      <ConsentPreferencesButton className={classes.link} />
      <LanguageSwitcher linkClassName={classes.link} />
    </>
  );

  if (classes.container) {
    return (
      <footer className={footerClassName}>
        <div className={classes.container}>
          {legalLine}
          <div className={classes.links}>{links}</div>
        </div>
      </footer>
    );
  }

  return (
    <footer className={footerClassName}>
      <div className={classes.brand}>
        <div className={classes.logoBox}>
          <img src="/assets/icons/logo-icon.svg" alt="" aria-hidden="true" width={22} height={25} />
        </div>
        <span>Jarvi</span>
      </div>
      <div className={classes.links}>
        {legalLine}
        {links}
      </div>
    </footer>
  );
}
