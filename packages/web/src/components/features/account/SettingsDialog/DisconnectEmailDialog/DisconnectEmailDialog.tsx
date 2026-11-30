/**
 * DisconnectEmailDialog
 *
 * Removes email/Google login while WhatsApp stays connected.
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EnvelopeSimple } from '@phosphor-icons/react';
import { Button, Dialog, toast } from '../../../../ui';
import { useAuth } from '../../../../../contexts/AuthContext';
import styles from '../ChangePasswordDialog/ChangePasswordDialog.module.css';

export interface DisconnectEmailDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DisconnectEmailDialog({ isOpen, onClose }: DisconnectEmailDialogProps) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const { user, disconnectEmailLogin } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    setError('');
    try {
      setIsSubmitting(true);
      await disconnectEmailLogin();
      toast.success(t('disconnectEmail.success'));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('disconnectEmail.error'));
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
      <div className={styles.body}>
        <div className={styles.iconBadge}>
          <EnvelopeSimple size={24} weight="regular" />
        </div>

        <div className={styles.textBlock}>
          <h2 className={styles.title}>{t('disconnectEmail.title')}</h2>
          <p className={styles.description}>
            {user?.email
              ? t('disconnectEmail.description', { email: user.email })
              : t('disconnectEmail.descriptionNoEmail')}
          </p>
        </div>

        {error && <p className={styles.errorMessage}>{error}</p>}

        <div className={styles.actions}>
          <Button type="button" variant="secondary" onClick={onClose} disabled={isSubmitting}>
            {tc('actions.cancel')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            loading={isSubmitting}
            disabled={isSubmitting}
            onClick={handleConfirm}
          >
            {tc('actions.disconnect')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
