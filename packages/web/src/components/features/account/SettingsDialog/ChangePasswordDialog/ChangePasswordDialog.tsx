/**
 * ChangePasswordDialog
 *
 * Permite que usuários com login manual (email+senha) alterem sua senha.
 * Requer a senha atual para confirmar a identidade antes de aceitar a nova.
 */

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { LockKey } from '@phosphor-icons/react';
import { useNavigate } from 'react-router-dom';
import { Button, Dialog, PasswordInput, toast } from '../../../../ui';
import { useAuth } from '../../../../../contexts/AuthContext';
import styles from './ChangePasswordDialog.module.css';

const FORGOT_PASSWORD_PATH = '/forgot-password';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export interface ChangePasswordDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ChangePasswordDialog({ isOpen, onClose }: ChangePasswordDialogProps) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const { token, user } = useAuth();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStrength, setPasswordStrength] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordStrength(0);
      setError('');
      setIsSubmitting(false);
    }
  }, [isOpen]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (newPassword.length < 8) {
      setError(t('password.newMinLength'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('password.mismatch'));
      return;
    }
    if (passwordStrength < 2) {
      setError(t('password.tooWeak'));
      return;
    }

    try {
      setIsSubmitting(true);
      const response = await fetch(`${API_URL}/api/users/password`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t('changePassword.error'));
      toast.success(t('changePassword.success'));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('changePassword.error'));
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
      <form className={styles.body} onSubmit={handleSubmit}>
        <div className={styles.iconBadge}>
          <LockKey size={24} weight="regular" />
        </div>

        <div className={styles.textBlock}>
          <h2 className={styles.title}>{t('changePassword.title')}</h2>
          <p className={styles.description}>
            {t('changePassword.description', { email: user?.email ?? '' })}
          </p>
        </div>

        <div className={styles.form}>
          <div className={styles.currentPasswordBlock}>
            <PasswordInput
              id="change-password-current"
              name="currentPassword"
              label={t('changePassword.currentLabel')}
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t('changePassword.currentPlaceholder')}
            />
            <button
              type="button"
              className={styles.forgotLink}
              onClick={() => {
                onClose();
                navigate(FORGOT_PASSWORD_PATH);
              }}
            >
              {t('changePassword.forgot')}
            </button>
          </div>
          <PasswordInput
            id="change-password-new"
            name="newPassword"
            label={t('changePassword.newLabel')}
            autoComplete="new-password"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t('changePassword.newPlaceholder')}
            showStrengthMeter
            minStrength={2}
            onStrengthChange={setPasswordStrength}
            helperText={t('password.helper')}
            userInputs={user ? [user.email, user.name] : []}
          />
          <PasswordInput
            id="change-password-confirm"
            name="confirmPassword"
            label={t('changePassword.confirmLabel')}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t('changePassword.confirmPlaceholder')}
          />
        </div>

        {error && <p className={styles.errorMessage}>{error}</p>}

        <div className={styles.actions}>
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={isSubmitting}
          >
            {tc('actions.cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={isSubmitting}
            disabled={isSubmitting}
          >
            {t('changePassword.submit')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
