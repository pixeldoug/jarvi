import { useState } from 'react';
import { useAuth, type LoginError } from '../../contexts/AuthContext';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Input, PasswordInput, Divider } from '../../components/ui';
import { GoogleLogin } from '../../components/features/auth';
import { SiteLogo, TermsAcceptance } from '../../components/features/auth/AccountPageLinks';
import { useForceTheme } from '../../hooks/useForceTheme';
import { readOAuthNext } from '../../lib/oauthNext';
import { LanguageSelect } from '../../components/features/account/LanguageSelect';
import { NewAccountTerms } from './NewAccountTerms';
import { useNewAccountTerms } from './useNewAccountTerms';
import styles from './Login.module.css';

export const Login: React.FC = () => {
  useForceTheme('light');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const { t } = useTranslation(['auth', 'common']);
  const { login, loginWithGoogle } = useAuth();
  const terms = useNewAccountTerms();
  const navigate = useNavigate();
  const location = useLocation();
  const nextPath = readOAuthNext(location.search);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);

    try {
      await login(email, password);
      navigate(nextPath || '/');
    } catch (error: unknown) {
      if (error && typeof error === 'object' && 'pendingVerification' in error) {
        const loginError = error as { pendingVerification?: boolean; email?: string; message?: string };
        if (loginError.pendingVerification) {
          navigate('/verify-pending', { state: { email: loginError.email } });
          return;
        }
      }
      setError(error instanceof Error ? error.message : t('common:errors.unexpected'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogle = async (idToken: string) => {
    setError('');
    try {
      await loginWithGoogle(idToken, undefined, { termsHeld: terms.held });
    } catch (error) {
      if (!(error as LoginError).termsNeeded) throw error;
      terms.showTerms();
      // Held terms say why they came up. Otherwise the API's message does.
      if (terms.held) return;
      throw error;
    }
    navigate(nextPath || '/');
  };

  return (
    <div className={styles.container}>
      <div className={styles.loginWrapper}>
        <SiteLogo className={styles.logo} />
        <LanguageSelect variant="menu" dropdownTheme="light" className={styles.language} />

        <div className={styles.loginContent}>
          <h1 className={styles.title}>{t('emailLogin.title')}</h1>

          <div className={styles.formContainer}>
            <NewAccountTerms {...terms} />
            <GoogleLogin
              onCredential={handleGoogle}
              onError={(error) => setError(error)}
            />

            <div className={styles.dividerContainer}>
              <Divider />
              <span>{t('emailLogin.orContinueWith')}</span>
              <Divider />
            </div>

            <form className={styles.form} onSubmit={handleSubmit}>
              <Input
                id="email"
                name="email"
                type="email"
                label={t('fields.email.label')}
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('fields.email.placeholder')}
              />

              <PasswordInput
                id="password"
                name="password"
                label={t('emailLogin.passwordLabel')}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('emailLogin.passwordPlaceholder')}
              />

              <div className={styles.forgotPassword}>
                <button
                  type="button"
                  className={styles.footerLink}
                  onClick={() => navigate('/forgot-password')}
                >
                  {t('emailLogin.forgotPassword')}
                </button>
              </div>

              {error && <div className={styles.error}>{error}</div>}

              <Button
                type="submit"
                variant="primary"
                size="medium"
                fullWidth
                disabled={isLoading}
                loading={isLoading}
              >
                {t('emailLogin.submit')}
              </Button>
            </form>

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
                  onClick={() =>
                    navigate(
                      nextPath
                        ? `/login/whatsapp?next=${encodeURIComponent(nextPath)}`
                        : '/login/whatsapp',
                    )
                  }
                >
                  {t('login.withWhatsapp')}
                </button>
              </div>
              <TermsAcceptance />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
