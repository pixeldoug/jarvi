/**
 * AddEmailDialog
 *
 * WhatsApp-only accounts add email + password, then confirm the email OTP
 * before the address becomes a login method.
 */

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { EnvelopeSimple } from '@phosphor-icons/react';
import { Button, Dialog, OtpInput, PasswordInput, TextInput, toast } from '../../../../ui';
import { useAuth } from '../../../../../contexts/AuthContext';
import styles from '../ChangePasswordDialog/ChangePasswordDialog.module.css';

export interface AddEmailDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AddEmailDialog({ isOpen, onClose }: AddEmailDialogProps) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const { user, addEmailToWhatsappAccount, verifyAddedEmail } = useAuth();

  const [step, setStep] = useState<'form' | 'otp'>('form');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStrength, setPasswordStrength] = useState(0);
  const [code, setCode] = useState('');
  const [localCode, setLocalCode] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const pendingEmail = user?.email && !user.emailVerified ? user.email : '';
    setStep(pendingEmail ? 'otp' : 'form');
    setEmail(pendingEmail);
    setPassword('');
    setConfirmPassword('');
    setPasswordStrength(0);
    setCode('');
    setLocalCode(null);
    setError('');
    setIsSubmitting(false);
    setIsResending(false);
  }, [isOpen, user?.email, user?.emailVerified]);

  const handleSubmitForm = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail.includes('@')) {
      setError(t('addEmail.errors.invalidEmail'));
      return;
    }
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
      const result = await addEmailToWhatsappAccount(trimmedEmail, password);
      setEmail(trimmedEmail);
      setLocalCode(result.devCode || null);
      setStep('otp');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('addEmail.errors.addFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || isResending || isSubmitting) return;
    setError('');
    try {
      setIsResending(true);
      // The email is still pending on this account, so re-requesting it issues
      // a fresh code (the public resend only knows confirmed addresses).
      const result = await addEmailToWhatsappAccount(trimmedEmail, password);
      setLocalCode(result.devCode || null);
      toast.success(t('addEmail.toast.resent'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('addEmail.errors.resendFailed'));
    } finally {
      setIsResending(false);
    }
  };

  const handleVerifyCode = async (overrideCode?: string) => {
    const normalized = (overrideCode ?? code).replace(/\D/g, '').slice(0, 6);
    if (normalized.length !== 6 || isSubmitting) return;
    setError('');
    try {
      setIsSubmitting(true);
      await verifyAddedEmail(email, normalized);
      toast.success(t('addEmail.toast.confirmed'));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('addEmail.errors.invalidCode'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={isSubmitting ? () => {} : onClose}
      width="md"
      showCloseButton={!isSubmitting}
      contentClassName={styles.dialogContent}
    >
      {step === 'form' ? (
        <form className={styles.body} onSubmit={handleSubmitForm}>
          <div className={styles.iconBadge}>
            <EnvelopeSimple size={24} weight="regular" />
          </div>

          <div className={styles.textBlock}>
            <h2 className={styles.title}>{t('addEmail.form.title')}</h2>
            <p className={styles.description}>{t('addEmail.form.description')}</p>
          </div>

          <div className={styles.form}>
            <TextInput
              id="add-email-address"
              name="email"
              type="email"
              label={t('addEmail.form.emailLabel')}
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('addEmail.form.emailPlaceholder')}
            />
            <PasswordInput
              id="add-email-password"
              name="password"
              label={t('addEmail.form.passwordLabel')}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('addEmail.form.passwordPlaceholder')}
              showStrengthMeter
              minStrength={2}
              onStrengthChange={setPasswordStrength}
              helperText={t('password.helper')}
              userInputs={user ? [email, user.name] : [email]}
            />
            <PasswordInput
              id="add-email-password-confirm"
              name="confirmPassword"
              label={t('addEmail.form.confirmLabel')}
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t('addEmail.form.confirmPlaceholder')}
            />
          </div>

          {error && <p className={styles.errorMessage}>{error}</p>}

          <div className={styles.actions}>
            <Button type="button" variant="secondary" onClick={onClose} disabled={isSubmitting}>
              {tc('actions.cancel')}
            </Button>
            <Button type="submit" variant="primary" loading={isSubmitting} disabled={isSubmitting}>
              {t('addEmail.form.submit')}
            </Button>
          </div>
        </form>
      ) : (
        <div className={styles.body}>
          <div className={styles.iconBadge}>
            <EnvelopeSimple size={24} weight="regular" />
          </div>

          <div className={styles.textBlock}>
            <h2 className={styles.title}>{t('addEmail.otp.title')}</h2>
            <p className={styles.description}>
              {localCode
                ? t('addEmail.otp.descriptionWithLocalCode', { email, code: localCode })
                : t('addEmail.otp.description', { email })}
            </p>
          </div>

          <OtpInput
            value={code}
            onChange={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))}
            length={6}
            disabled={isSubmitting}
            error={!!error}
            onComplete={(value) => {
              void handleVerifyCode(value);
            }}
          />

          {error && <p className={styles.errorMessage}>{error}</p>}

          <div className={styles.actions}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleResendCode()}
              disabled={isSubmitting || isResending}
              loading={isResending}
            >
              {t('addEmail.otp.resend')}
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={isSubmitting}
              disabled={isSubmitting || code.replace(/\D/g, '').length !== 6}
              onClick={() => {
                void handleVerifyCode();
              }}
            >
              {tc('actions.confirm')}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
