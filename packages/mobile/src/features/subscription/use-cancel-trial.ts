import { useState } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';

import { errorMessage } from '@/api/client';
import { subscriptionApi } from '@/api/endpoints';
import { canCancelTrial } from './offer';
import type { useSubscription } from './use-subscription';

export function useCancelTrial(subscription: ReturnType<typeof useSubscription>) {
  const { t: billing } = useTranslation('subscription');
  const { t } = useTranslation('common');
  const [canceling, setCanceling] = useState(false);
  const trial = subscription.data?.status === 'trialing' && subscription.data.offerState === 'current'
    ? subscription.data.trialEndsAt : null;
  const canCancel = canCancelTrial(subscription.data);
  const cancelTrial = async () => {
    setCanceling(true);
    try {
      await subscriptionApi.cancelTrial();
    } catch (error) {
      Alert.alert(billing('offer.cancelError'), errorMessage(error));
    } finally {
      await subscription.refresh();
      setCanceling(false);
    }
  };
  const confirmCancel = () => Alert.alert(billing('offer.cancel'), billing('offer.confirm'), [
    { text: t('actions.cancel'), style: 'cancel' },
    { text: billing('offer.cancel'), style: 'destructive', onPress: () => void cancelTrial() },
  ]);
  return { canCancel, canceling, confirmCancel, trial };
}
