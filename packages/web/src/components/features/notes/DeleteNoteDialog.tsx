/**
 * DeleteNoteDialog — confirm before deleting a note (DeleteAccountDialog pattern).
 */

import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '../../ui';
import styles from './DeleteNoteDialog.module.css';

export interface DeleteNoteDialogProps {
  isOpen: boolean;
  isDeleting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteNoteDialog({ isOpen, isDeleting, onClose, onConfirm }: DeleteNoteDialogProps) {
  const { t } = useTranslation(['notes', 'common']);
  return (
    <Dialog
      isOpen={isOpen}
      onClose={isDeleting ? () => {} : onClose}
      width="md"
      showCloseButton={!isDeleting}
      contentClassName={styles.dialogContent}
    >
      <div className={styles.body}>
        <div className={styles.textBlock}>
          <h2 className={styles.title}>{t('deleteDialog.title')}</h2>
          <p className={styles.description}>
            {t('deleteDialog.description')}
          </p>
        </div>

        <div className={styles.actions}>
          <Button variant="secondary" onClick={onClose} disabled={isDeleting}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="destructive" onClick={onConfirm} loading={isDeleting}>
            {t('common:actions.delete')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
