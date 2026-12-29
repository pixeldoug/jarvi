import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import styles from './Login.module.css';

export function NewAccountTerms() {
  const { signupVisit, user } = useAuth();
  const { t } = useTranslation('subscription');
  if (user || !signupVisit || signupVisit.variant === 'A') return null;
  return (
    <p className={styles.offer}>
      <strong>{t('recovery.newAccounts')}</strong><br />
      {t(signupVisit.variant === 'B' ? 'noCard.intro' : 'card.intro')}
    </p>
  );
}
