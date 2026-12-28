import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { subscriptionApi } from '@/api/endpoints';
import { useConfirmDeleteAccount } from '@/auth/use-confirm-delete-account';
import { useConfirmSignOut } from '@/auth/use-confirm-sign-out';
import { spacing } from '@/theme/tokens';
import { Button } from '@/ui/button';
import { Logo } from '@/ui/logo';
import { Screen } from '@/ui/screen';
import { Text } from '@/ui/text';
import type { offerGate } from './offer';
import { useSubscription } from './use-subscription';

/**
 * Shown instead of the app when the trial is over and there is no plan.
 * No purchase flow yet: how to sell inside the app (in-app purchase vs other
 * options) is decided before the public store release.
 */
export function TrialExpiredScreen({ gate }: { gate?: ReturnType<typeof offerGate> }) {
  const { t } = useTranslation(['subscription', 'common', 'settings']);
  const { deleting, confirmDelete } = useConfirmDeleteAccount();
  const confirmSignOut = useConfirmSignOut();
  const { data, refresh } = useSubscription();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The backend allows one extension per account (web TrialExpiredGate).
  const canExtend = !gate && !data?.trialExtended;

  const disconnect = async (service: 'gmail' | 'calendar') => {
    setBusy(true);
    setError(null);
    try {
      await subscriptionApi.disconnect(service);
      await refresh();
    } catch (err) {
      setError(errorMessage(err, t('recovery.failed')));
    } finally {
      setBusy(false);
    }
  };

  const confirmDisconnect = (service: 'gmail' | 'calendar') => Alert.alert(
    t(`recovery.${service}`),
    t(service === 'gmail' ? 'recovery.gmailConfirm' : 'recovery.calendarConfirm'),
    [
      { text: t('common:actions.cancel'), style: 'cancel' },
      { text: t(`recovery.${service}`), style: 'destructive', onPress: () => void disconnect(service) },
    ],
  );

  const extend = async () => {
    setBusy(true);
    setError(null);
    try {
      await subscriptionApi.extendTrial();
    } catch (err) {
      setError(errorMessage(err, t('trialExpired.extendError')));
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  // On success the gate lifts and this screen goes away; otherwise say so.
  const checkAgain = async () => {
    setChecking(true);
    setError(null);
    try {
      const info = await refresh();
      if (!info?.isActive) setError(t('trialExpired.notActiveYet'));
    } catch (err) {
      setError(errorMessage(err, t('trialExpired.checkError')));
    } finally {
      setChecking(false);
    }
  };

  return (
    <Screen
      scroll={!!gate}
      contentStyle={styles.content}
      footer={
        <>
          {canExtend ? <Button label={t('trialExpired.extend')} onPress={() => void extend()} loading={busy} /> : null}
          <Button label={gate ? t('offer.refresh') : t('trialExpired.checkAgain')} variant="secondary" loading={checking} onPress={() => void checkAgain()} />
          <Button label={t('common:actions.signOut')} variant="ghost" onPress={confirmSignOut} />
          {gate && <Button label={t('settings:rows.deleteAccount')} variant="ghost" onPress={confirmDelete} loading={deleting} />}
        </>
      }
    >
      <Logo size={44} />
      <View style={styles.text}>
        <Text variant="heading-lg" align="center">
          {gate ? t(`offer.${gate}.title`) : data?.trialExtended ? t('trialExpired.titleExtended') : t('trialExpired.title')}
        </Text>
        <Text variant="body-md" color="contentSecondary" align="center">
          {data?.checkoutRejected && gate === 'beforeTrial' ? t('recovery.credit') : data?.checkoutRejected && gate === 'afterTrial' ? t('recovery.rejected') : gate ? t(`offer.${gate}.body`) : t('trialExpired.body')}
        </Text>
        {gate && (['gmail', 'calendar'] as const).map((service) => data?.integrations?.[service] ? (
          <Button key={service} label={t(`recovery.${service}`)} variant="secondary"
            loading={busy} onPress={() => confirmDisconnect(service)} />
        ) : null)}
        {error ? (
          <Text variant="body-sm" color="contentNegative" align="center">
            {error}
          </Text>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xl,
    padding: spacing.xl,
  },
  text: {
    gap: spacing.sm,
  },
});
