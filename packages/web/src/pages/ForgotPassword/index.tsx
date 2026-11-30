import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Input, Logo } from '../../components/ui';
import { useForceTheme } from '../../hooks/useForceTheme';
import styles from './ForgotPassword.module.css';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export const ForgotPassword: React.FC = () => {
  useForceTheme('light');

  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const navigate = useNavigate();
  const { t } = useTranslation(['auth', 'common']);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setIsLoading(true);

    try {
      const response = await fetch(`${API_URL}/api/auth/forgot-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || t('common:errors.requestFailed'));
      }

      setMessage(data.message);
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common:errors.requestFailed'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleBackToLogin = () => {
    navigate('/login/email');
  };

  const handleResend = async () => {
    if (!email) return;
    setError('');
    setIsLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t('common:errors.requestFailed'));
      setMessage(data.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('forgotPassword.resendError'));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.wrapper}>
        <Logo className={styles.logo} />
        
        <div className={styles.content}>
          <h1 className={styles.title}>{t('forgotPassword.title')}</h1>
          
          <p className={styles.description}>
            {t('forgotPassword.description')}
          </p>

          {message && <div className={styles.success}>{message}</div>}
          {error && <div className={styles.error}>{error}</div>}

          {!submitted ? (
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

              <Button
                type="submit"
                variant="primary"
                size="medium"
                fullWidth
                disabled={isLoading}
                loading={isLoading}
              >
                {t('forgotPassword.submit')}
              </Button>
            </form>
          ) : (
            <Button
              variant="primary"
              size="medium"
              fullWidth
              onClick={handleResend}
              disabled={isLoading}
              loading={isLoading}
            >
              {t('forgotPassword.resend')}
            </Button>
          )}

          <div className={styles.footer}>
            <button 
              type="button"
              className={styles.footerLink}
              onClick={handleBackToLogin}
            >
              {t('actions.backToLogin')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ForgotPassword;
