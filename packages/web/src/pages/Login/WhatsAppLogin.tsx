import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SiteLogo, TermsAcceptance } from '../../components/features/auth/AccountPageLinks';
import { WhatsAppPhoneAuth } from '../../components/features/auth/WhatsAppPhoneAuth';
import { useForceTheme } from '../../hooks/useForceTheme';
import { readOAuthNext } from '../../lib/oauthNext';
import { LanguageSelect } from '../../components/features/account/LanguageSelect';
import { NewAccountTerms } from './NewAccountTerms';
import { useNewAccountTerms } from './useNewAccountTerms';
import styles from './Login.module.css';

export const WhatsAppLogin: React.FC = () => {
  useForceTheme('light');
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation('auth');
  const terms = useNewAccountTerms();

  return (
    <div className={styles.container}>
      <div className={styles.loginWrapper}>
        <SiteLogo className={styles.logo} />
        <LanguageSelect variant="menu" dropdownTheme="light" className={styles.language} />

        <div className={styles.loginContent}>
          <NewAccountTerms {...terms} />
          <WhatsAppPhoneAuth
            source="login"
            termsHeld={terms.held}
            onTermsNeeded={terms.showTerms}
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
              <TermsAcceptance />
            </div>
          </WhatsAppPhoneAuth>
        </div>
      </div>
    </div>
  );
};
