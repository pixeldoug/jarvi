import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { errorMessage } from '@/api/client';
import { usersApi } from '@/api/endpoints';
import { useAuth } from './auth-provider';

export function useConfirmDeleteAccount() {
  const { t } = useTranslation(['settings', 'common']);
  const { signOut } = useAuth();
  const [deleting, setDeleting] = useState(false);

  const deleteAccount = async () => {
    setDeleting(true);
    try {
      await usersApi.deleteAccount();
      await signOut();
    } catch (error) {
      Alert.alert(t('deleteAccount.error'), errorMessage(error));
      setDeleting(false);
    }
  };

  const confirmDelete = () =>
    Alert.alert(
      t('deleteAccount.confirmTitle'),
      t('deleteAccount.confirmMessage'),
      [
        { text: t('common:actions.cancel'), style: 'cancel' },
        { text: t('deleteAccount.confirm'), style: 'destructive', onPress: () => void deleteAccount() },
      ],
    );

  return { deleting, confirmDelete };
}
