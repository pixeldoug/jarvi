import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { clearUrlSecret, readUrlSecret } from '../../lib/urlSecrets';
import { Button, PasswordInput, Logo } from '../../components/ui';
import { useForceTheme } from '../../hooks/useForceTheme';
import styles from './ResetPassword.module.css';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export const ResetPassword: React.FC = () => {
  useForceTheme('light');

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStrength, setPasswordStrength] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  
  const navigate = useNavigate();
  const { t } = useTranslation('auth');
  // main.tsx moved the token out of the URL before analytics loaded.
  const token = readUrlSecret('token');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!token) {
      setError(t('resetPassword.errors.tokenMissing'));
      return;
    }

    if (password !== confirmPassword) {
      setError(t('resetPassword.errors.mismatch'));
      return;
    }

    if (password.length < 8) {
      setError(t('resetPassword.errors.tooShort'));
      return;
    }

    if (passwordStrength < 2) {
      setError(t('resetPassword.errors.tooWeak'));
      return;
    }

    setIsLoading(true);

    try {
      const response = await fetch(`${API_URL}/api/auth/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token, password }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || t('resetPassword.errors.failed'));
      }

      clearUrlSecret('token');
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resetPassword.errors.failed'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoToLogin = () => {
    navigate('/login/email');
  };

  if (success) {
    return (
      <div className={styles.container}>
        <div className={styles.wrapper}>
          <Logo className={styles.logo} />
          
          <div className={styles.content}>
            <div className={`${styles.icon} ${styles.iconSuccess}`}>
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            
            <h1 className={`${styles.title} ${styles.titleCenter}`}>{t('resetPassword.successTitle')}</h1>
            
            <p className={`${styles.description} ${styles.descriptionCenter}`}>
              {t('resetPassword.successBody')}
            </p>

            <div className={styles.actions}>
              <Button
                variant="primary"
                size="medium"
                fullWidth
                onClick={handleGoToLogin}
              >
                {t('actions.goToLogin')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <div className={styles.wrapper}>
        <Logo className={styles.logo} />
        
        <div className={styles.content}>
          <h1 className={styles.title}>{t('resetPassword.title')}</h1>
          
          <p className={styles.description}>
            {t('resetPassword.description')}
          </p>

          {error && <div className={styles.error}>{error}</div>}

          <form className={styles.form} onSubmit={handleSubmit}>
            <PasswordInput
              id="password"
              name="password"
              label={t('resetPassword.newPasswordLabel')}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('resetPassword.newPasswordPlaceholder')}
              showStrengthMeter={true}
              minStrength={2}
              onStrengthChange={setPasswordStrength}
              helperText={t('resetPassword.minLengthHelper')}
            />

            <PasswordInput
              id="confirmPassword"
              name="confirmPassword"
              label={t('resetPassword.confirmLabel')}
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t('resetPassword.confirmPlaceholder')}
            />

            <Button
              type="submit"
              variant="primary"
              size="medium"
              fullWidth
              disabled={isLoading}
              loading={isLoading}
            >
              {t('resetPassword.submit')}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
};

export default ResetPassword;
