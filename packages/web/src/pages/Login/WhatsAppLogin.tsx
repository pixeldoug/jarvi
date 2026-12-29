import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Logo } from '../../components/ui';
import { WhatsAppPhoneAuth } from '../../components/features/auth/WhatsAppPhoneAuth';
import { useForceTheme } from '../../hooks/useForceTheme';
import { readOAuthNext } from '../../lib/oauthNext';
import { LanguageSelect } from '../../components/features/account/LanguageSelect';
import { NewAccountTerms } from './NewAccountTerms';
import styles from './Login.module.css';

export const WhatsAppLogin: React.FC = () => {
  useForceTheme('light');
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation('auth');

  return (
    <div className={styles.container}>
      <div className={styles.loginWrapper}>
        <Logo className={styles.logo} />

        <div className={styles.loginContent}>
          <NewAccountTerms />
          <WhatsAppPhoneAuth
            source="login"
            onSuccess={(user) => {
              const next = readOAuthNext(location.search);
              if (next) {
                navigate(next, { replace: true });
                return;
              }
              navigate(user.onboardingCompletedAt ? '/' : '/criar-conta', { replace: true });
            }}
          >
            <div className={styles.footerGroup}>
              <div className={styles.footer}>
                <span>{t('login.noAccount')}</span>
                <button
                  type="button"
                  className={styles.footerLink}
                  onClick={() => navigate('/criar-conta')}
                >
                  {t('login.createAccount')}
                </button>
              </div>
              <div className={styles.footer}>
                <button
                  type="button"
                  className={styles.footerLink}
                  onClick={() => {
                    const next = readOAuthNext(location.search);
                    navigate(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
                  }}
                >
                  {t('login.withEmail')}
                </button>
              </div>
              <div className={styles.footer}>
                <LanguageSelect variant="menu" dropdownTheme="light" />
              </div>
            </div>
          </WhatsAppPhoneAuth>
        </div>
      </div>
    </div>
  );
};
