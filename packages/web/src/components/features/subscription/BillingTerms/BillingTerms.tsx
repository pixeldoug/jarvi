/**
 * BillingTerms - what a subscriber agrees to, shown under the plan cards
 * (UpgradeDialog, Pagamentos) before the Subscribe button is clicked.
 *
 * States only how the subscription works (auto-renewal until canceled, and
 * where to cancel), plus the Terms and Privacy links. Refund rules are not
 * stated here: they need a decision and a section in the Terms first.
 */

import { Trans, useTranslation } from 'react-i18next';
import { useFormat } from '../../../../i18n';
import { legalUrl } from '../../../../lib/legalLinks';
import styles from './BillingTerms.module.css';

export function BillingTerms() {
  const { t } = useTranslation('subscription');
  const { locale } = useFormat();

  const link = (href: string) => <a href={href} target="_blank" rel="noopener noreferrer" className={styles.link} />;

  return (
    <div className={styles.root}>
      <p className={styles.text}>{t('billingTerms.renewal')}</p>
      <p className={styles.text}>
        <Trans
          t={t}
          i18nKey="billingTerms.legal"
          components={{ terms: link(legalUrl('terms', locale)), privacy: link(legalUrl('privacy', locale)) }}
        />
      </p>
    </div>
  );
}
