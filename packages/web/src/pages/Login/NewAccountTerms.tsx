import { useTranslation } from 'react-i18next';
import { OfferTerms } from '../../components/features/subscription/OfferTerms';
import type { NewAccountTermsState } from './useNewAccountTerms';
import styles from './Login.module.css';

export function NewAccountTerms({ offer, noAccount }: NewAccountTermsState) {
  const { t } = useTranslation('subscription');
  if (!offer) return null;
  return (
    <p className={styles.offer} role={noAccount ? 'alert' : undefined}>
      <strong>{t(noAccount ? 'recovery.noAccount' : 'recovery.newAccounts')}</strong><br />
      <OfferTerms offer={offer} />
    </p>
  );
}
