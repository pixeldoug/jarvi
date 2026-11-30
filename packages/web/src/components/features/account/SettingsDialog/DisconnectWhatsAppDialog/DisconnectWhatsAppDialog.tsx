/**
 * DisconnectWhatsAppDialog
 *
 * Confirms unlinking WhatsApp. Requires a real email on the account.
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WhatsappLogo } from '@phosphor-icons/react';
import { Button, Dialog, toast } from '../../../../ui';
import { useAuth } from '../../../../../contexts/AuthContext';
import styles from '../ChangePasswordDialog/ChangePasswordDialog.module.css';

export interface DisconnectWhatsAppDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DisconnectWhatsAppDialog({ isOpen, onClose }: DisconnectWhatsAppDialogProps) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const { unlinkWhatsApp } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    setError('');
    try {
      setIsSubmitting(true);
      await unlinkWhatsApp();
      toast.success(t('disconnectWhatsApp.success'));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('disconnectWhatsApp.error'));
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
          <WhatsappLogo size={24} weight="regular" />
        </div>

        <div className={styles.textBlock}>
          <h2 className={styles.title}>{t('disconnectWhatsApp.title')}</h2>
          <p className={styles.description}>{t('disconnectWhatsApp.description')}</p>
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
