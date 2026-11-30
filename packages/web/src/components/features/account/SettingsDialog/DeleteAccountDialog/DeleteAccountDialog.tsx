/**
 * DeleteAccountDialog
 *
 * Fluxo de confirmação de deleção de conta:
 *  1. Aviso: explica o que será removido.
 *  2. Confirmação: usuário digita a palavra do idioma ("DELETAR" / "DELETE",
 *     chave account:deleteAccount.confirmWord) para liberar o botão.
 *
 * Após o sucesso, chama onDeleted() — o pai é responsável por fazer logout
 * e redirecionar para a landing/login.
 */

import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Trash } from '@phosphor-icons/react';
import { Button, Dialog, TextInput, toast } from '../../../../ui';
import { useAuth } from '../../../../../contexts/AuthContext';
import { toLocaleUpper, useLocale } from '../../../../../i18n';
import styles from './DeleteAccountDialog.module.css';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export interface DeleteAccountDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onDeleted: () => void;
}

export function DeleteAccountDialog({ isOpen, onClose, onDeleted }: DeleteAccountDialogProps) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const locale = useLocale();
  const { token, user } = useAuth();
  const [confirmText, setConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setConfirmText('');
      setError('');
      setIsDeleting(false);
    }
  }, [isOpen]);

  const confirmWord = t('deleteAccount.confirmWord');
  const canConfirm = confirmText === confirmWord;

  const handleDelete = async () => {
    if (!canConfirm) return;
    setError('');
    try {
      setIsDeleting(true);
      const response = await fetch(`${API_URL}/api/users/me`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || t('deleteAccount.error'));
      }
      toast.success(t('deleteAccount.success'));
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('deleteAccount.error'));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={isDeleting ? () => {} : onClose}
      width="md"
      showCloseButton={!isDeleting}
      contentClassName={styles.dialogContent}
    >
      <div className={styles.body}>
        <div className={styles.iconBadge}>
          <Trash size={24} weight="regular" />
        </div>

        <div className={styles.textBlock}>
          <h2 className={styles.title}>{t('deleteAccount.title')}</h2>
          <p className={styles.description}>
            <Trans t={t} i18nKey="deleteAccount.intro" components={{ strong: <strong /> }} />
          </p>
          <ul className={styles.list}>
            <li>{t('deleteAccount.consequences.data')}</li>
            <li>{t('deleteAccount.consequences.subscription')}</li>
            <li>{t('deleteAccount.consequences.connections')}</li>
            <li>
              {user?.authProvider === 'whatsapp'
                ? t('deleteAccount.consequences.accessWhatsapp')
                : t('deleteAccount.consequences.accessEmail')}
            </li>
          </ul>
          <p className={styles.descriptionMuted}>{t('deleteAccount.billingNote')}</p>
        </div>

        <div className={styles.confirmField}>
          <TextInput
            id="delete-account-confirm"
            label={t('deleteAccount.confirmLabel', { word: confirmWord })}
            value={confirmText}
            onChange={(e) => setConfirmText(toLocaleUpper(e.target.value, locale))}
            placeholder={confirmWord}
            disabled={isDeleting}
            autoComplete="off"
          />
        </div>

        {error && <p className={styles.errorMessage}>{error}</p>}

        <div className={styles.actions}>
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={isDeleting}
          >
            {tc('actions.cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={handleDelete}
            loading={isDeleting}
            disabled={!canConfirm || isDeleting}
          >
            {isDeleting ? t('deleteAccount.deleting') : t('deleteAccount.submit')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
