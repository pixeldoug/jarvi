/**
 * DisconnectGoogleDialog
 *
 * Fluxo seguro para desvincular o login do Google:
 * 1. Aviso: explica que o usuário precisa criar uma senha local antes.
 * 2. Criar senha (com medidor de força + confirmação).
 * 3. Confirmação final: desvincula o Google mantendo todos os dados.
 *
 * NÃO deleta dados e NÃO faz logout — o usuário continua logado,
 * apenas passa a usar email+senha para futuros logins.
 */

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Warning, ShieldCheck, CheckCircle } from '@phosphor-icons/react';
import { Button, Dialog, PasswordInput, toast } from '../../../../ui';
import { useAuth } from '../../../../../contexts/AuthContext';
import styles from './DisconnectGoogleDialog.module.css';

type Step = 'intro' | 'create-password' | 'confirm' | 'confirm-whatsapp' | 'success';

export interface DisconnectGoogleDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DisconnectGoogleDialog({ isOpen, onClose }: DisconnectGoogleDialogProps) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const { user, addPasswordToGoogleAccount, disconnectGoogle } = useAuth();
  const canFallBackToWhatsapp = Boolean(user?.whatsappVerified && user?.whatsappPhone);

  const resolveStep = (): Step => {
    if (user?.hasPassword) return 'confirm';
    if (canFallBackToWhatsapp) return 'confirm-whatsapp';
    return 'intro';
  };

  const [step, setStep] = useState<Step>(resolveStep);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStrength, setPasswordStrength] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setStep(resolveStep());
      setPassword('');
      setConfirmPassword('');
      setPasswordStrength(0);
      setError('');
      setIsSubmitting(false);
    }
  }, [isOpen, user?.hasPassword, canFallBackToWhatsapp]);

  const closeIfIdle = () => {
    if (isSubmitting) return;
    onClose();
  };

  const handleCreatePassword = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (password.length < 8) {
      setError(t('password.minLength'));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('password.mismatch'));
      return;
    }
    if (passwordStrength < 2) {
      setError(t('password.tooWeak'));
      return;
    }

    try {
      setIsSubmitting(true);
      await addPasswordToGoogleAccount(password);
      setPassword('');
      setConfirmPassword('');
      toast.success(t('disconnectGoogle.toast.passwordCreated'));
      setStep('confirm');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('disconnectGoogle.errors.createPasswordFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDisconnect = async () => {
    setError('');
    try {
      setIsSubmitting(true);
      await disconnectGoogle();
      toast.success(
        canFallBackToWhatsapp && !user?.hasPassword
          ? t('disconnectGoogle.toast.disconnectedWhatsapp')
          : t('disconnectGoogle.toast.disconnectedEmail'),
      );
      setStep('success');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'PASSWORD_REQUIRED') {
        setStep('create-password');
        setError(t('disconnectGoogle.errors.passwordRequired'));
      } else {
        setError(err instanceof Error ? err.message : t('disconnectGoogle.errors.disconnectFailed'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFinish = () => {
    onClose();
  };

  const confirmWhatsappDescription = () => {
    const email = user?.email;
    const phone = user?.whatsappPhone;
    if (email && phone) {
      return t('disconnectGoogle.confirmWhatsapp.descriptionWithEmailAndPhone', { email, phone });
    }
    if (email) return t('disconnectGoogle.confirmWhatsapp.descriptionWithEmail', { email });
    if (phone) return t('disconnectGoogle.confirmWhatsapp.descriptionWithPhone', { phone });
    return t('disconnectGoogle.confirmWhatsapp.description');
  };

  const renderIntro = () => (
    <div className={styles.stepBody}>
      <div className={styles.iconBadge} data-variant="warning">
        <Warning size={24} weight="regular" />
      </div>
      <div className={styles.textBlock}>
        <h2 className={styles.title}>{t('disconnectGoogle.intro.title')}</h2>
        <p className={styles.description}>
          {user?.email
            ? t('disconnectGoogle.intro.descriptionWithEmail', { email: user.email })
            : t('disconnectGoogle.intro.description')}
        </p>
        <p className={styles.descriptionMuted}>{t('disconnectGoogle.intro.dataKept')}</p>
      </div>
      <div className={styles.actions}>
        <Button variant="secondary" onClick={onClose}>{tc('actions.cancel')}</Button>
        <Button variant="primary" onClick={() => setStep('create-password')}>
          {t('disconnectGoogle.intro.createPassword')}
        </Button>
      </div>
    </div>
  );

  const renderCreatePassword = () => (
    <form className={styles.stepBody} onSubmit={handleCreatePassword}>
      <div className={styles.iconBadge} data-variant="info">
        <ShieldCheck size={24} weight="regular" />
      </div>
      <div className={styles.textBlock}>
        <h2 className={styles.title}>{t('disconnectGoogle.createPassword.title')}</h2>
        <p className={styles.description}>{t('disconnectGoogle.createPassword.description')}</p>
      </div>

      <div className={styles.form}>
        <PasswordInput
          id="disconnect-google-password"
          name="password"
          label={t('disconnectGoogle.createPassword.newLabel')}
          autoComplete="new-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('disconnectGoogle.createPassword.newPlaceholder')}
          showStrengthMeter
          minStrength={2}
          onStrengthChange={setPasswordStrength}
          helperText={t('password.helper')}
          userInputs={user ? [user.email, user.name] : []}
        />
        <PasswordInput
          id="disconnect-google-password-confirm"
          name="confirmPassword"
          label={t('disconnectGoogle.createPassword.confirmLabel')}
          autoComplete="new-password"
          required
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder={t('disconnectGoogle.createPassword.confirmPlaceholder')}
        />
      </div>

      {error && <p className={styles.errorMessage}>{error}</p>}

      <div className={styles.actions}>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setStep('intro')}
          disabled={isSubmitting}
        >
          {tc('actions.back')}
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={isSubmitting}
          disabled={isSubmitting}
        >
          {tc('actions.continue')}
        </Button>
      </div>
    </form>
  );

  const renderConfirm = () => (
    <div className={styles.stepBody}>
      <div className={styles.iconBadge} data-variant="warning">
        <Warning size={24} weight="regular" />
      </div>
      <div className={styles.textBlock}>
        <h2 className={styles.title}>{t('disconnectGoogle.confirm.title')}</h2>
        <p className={styles.description}>
          <Trans
            t={t}
            i18nKey="disconnectGoogle.confirm.description"
            values={{ email: user?.email ?? '' }}
            components={{ strong: <strong /> }}
          />
        </p>
        <p className={styles.descriptionMuted}>{t('disconnectGoogle.noDataLost')}</p>
      </div>

      {error && <p className={styles.errorMessage}>{error}</p>}

      <div className={styles.actions}>
        <Button
          type="button"
          variant="secondary"
          onClick={onClose}
          disabled={isSubmitting}
        >
          {t('disconnectGoogle.confirm.keepLinked')}
        </Button>
        <Button
          type="button"
          variant="destructive"
          onClick={handleConfirmDisconnect}
          loading={isSubmitting}
          disabled={isSubmitting}
        >
          {t('disconnectGoogle.confirm.submit')}
        </Button>
      </div>
    </div>
  );

  const renderConfirmWhatsapp = () => (
    <div className={styles.stepBody}>
      <div className={styles.iconBadge} data-variant="warning">
        <Warning size={24} weight="regular" />
      </div>
      <div className={styles.textBlock}>
        <h2 className={styles.title}>{t('disconnectGoogle.confirmWhatsapp.title')}</h2>
        <p className={styles.description}>{confirmWhatsappDescription()}</p>
        <p className={styles.descriptionMuted}>{t('disconnectGoogle.noDataLost')}</p>
      </div>

      {error && <p className={styles.errorMessage}>{error}</p>}

      <div className={styles.actions}>
        <Button
          type="button"
          variant="secondary"
          onClick={onClose}
          disabled={isSubmitting}
        >
          {t('disconnectGoogle.confirm.keepLinked')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={handleConfirmDisconnect}
          loading={isSubmitting}
          disabled={isSubmitting}
        >
          {tc('actions.disconnect')}
        </Button>
      </div>
    </div>
  );

  const renderSuccess = () => (
    <div className={styles.stepBody}>
      <div className={styles.iconBadge} data-variant="success">
        <CheckCircle size={24} weight="regular" />
      </div>
      <div className={styles.textBlock}>
        <h2 className={styles.title}>{t('disconnectGoogle.success.title')}</h2>
        <p className={styles.description}>
          {user?.authProvider === 'whatsapp' || !user?.email ? (
            t('disconnectGoogle.success.descriptionWhatsapp')
          ) : (
            <Trans
              t={t}
              i18nKey="disconnectGoogle.success.descriptionEmail"
              values={{ email: user.email }}
              components={{ strong: <strong /> }}
            />
          )}
        </p>
      </div>
      <div className={styles.actions}>
        <Button variant="primary" onClick={handleFinish}>
          {t('disconnectGoogle.success.gotIt')}
        </Button>
      </div>
    </div>
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={closeIfIdle}
      width="md"
      showCloseButton={!isSubmitting && step !== 'success'}
      contentClassName={styles.dialogContent}
    >
      {step === 'intro' && renderIntro()}
      {step === 'create-password' && renderCreatePassword()}
      {step === 'confirm' && renderConfirm()}
      {step === 'confirm-whatsapp' && renderConfirmWhatsapp()}
      {step === 'success' && renderSuccess()}
    </Dialog>
  );
}
