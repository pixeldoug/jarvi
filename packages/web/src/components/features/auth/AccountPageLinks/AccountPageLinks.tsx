import { Trans, useTranslation } from 'react-i18next';
import { useLocale } from '../../../../i18n';
import { siteLink } from '../../../../lib/siteLinks';
import { Logo } from '../../../ui';
import styles from './AccountPageLinks.module.css';

/** The logo of the sign-in and sign-up screens: the way back to the site. */
export function SiteLogo({ className }: { className?: string }) {
  const { t } = useTranslation('auth');
  return (
    <a href={siteLink('home', useLocale())} className={className} aria-label={t('siteLinks.home')}>
      <Logo />
    </a>
  );
}

/**
 * Going on accepts the Terms (Google and WhatsApp can open an account from the
 * sign-in screens too). In another tab, so what was typed in the form stays.
 */
export function TermsAcceptance() {
  const { t } = useTranslation('auth');
  const locale = useLocale();
  return (
    <p className={styles.terms}>
      <Trans
        t={t}
        i18nKey="siteLinks.accept"
        components={{
          terms: <a href={siteLink('terms', locale)} target="_blank" rel="noreferrer" />,
          privacy: <a href={siteLink('privacy', locale)} target="_blank" rel="noreferrer" />,
        }}
      />
    </p>
  );
}
