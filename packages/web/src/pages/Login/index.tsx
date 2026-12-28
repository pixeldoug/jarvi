import { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Input, PasswordInput, Divider, Logo } from '../../components/ui';
import { GoogleLogin } from '../../components/features/auth';
import { useForceTheme } from '../../hooks/useForceTheme';
import { readOAuthNext } from '../../lib/oauthNext';
import { LanguageSelect } from '../../components/features/account/LanguageSelect';
import { NewAccountTerms } from './NewAccountTerms';
import styles from './Login.module.css';

export const Login: React.FC = () => {
  useForceTheme('light');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const { t } = useTranslation(['auth', 'common']);
  const { login } = useAuth();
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

  return (
    <div className={styles.container}>
      <div className={styles.loginWrapper}>
        <Logo className={styles.logo} />

        <div className={styles.loginContent}>
          <h1 className={styles.title}>{t('emailLogin.title')}</h1>

          <div className={styles.formContainer}>
            <NewAccountTerms />
            <GoogleLogin
              onSuccess={() => navigate(nextPath || '/')}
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
              <div className={styles.footer}>
                <LanguageSelect variant="menu" dropdownTheme="light" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
