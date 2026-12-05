import * as AppleAuthentication from 'expo-apple-authentication';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet } from 'react-native';

import { errorMessage } from '@/api/client';
import { authApi } from '@/api/endpoints';
import { useTheme } from '@/theme/theme-provider';
import { radius } from '@/theme/tokens';
import { getAppleCredential, useAppleSignInAvailable } from './apple';
import { useAuth } from './auth-provider';

/**
 * "Continuar com a Apple": Apple's own button (its review asks for it), sized
 * and rounded like the other sign-in buttons. Its text follows the iPhone's
 * language. Renders nothing where Sign in with Apple is not available.
 */
export function AppleButton() {
  const { scheme } = useTheme();
  const { acceptSession } = useAuth();
  const { t } = useTranslation('auth');
  const available = useAppleSignInAvailable();
  const [busy, setBusy] = useState(false);

  if (!available) return null;

  const signIn = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const credential = await getAppleCredential();
      if (!credential) return;
      await acceptSession(await authApi.apple(credential.identityToken, credential.fullName));
    } catch (error) {
      Alert.alert(t('apple.errors.failed'), errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppleAuthentication.AppleAuthenticationButton
      buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
      buttonStyle={
        scheme === 'dark'
          ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
          : AppleAuthentication.AppleAuthenticationButtonStyle.WHITE_OUTLINE
      }
      cornerRadius={radius.md}
      style={[styles.button, busy && styles.busy]}
      onPress={() => void signIn()}
    />
  );
}

const styles = StyleSheet.create({
  // Same height as Button size "md".
  button: { height: 52, width: '100%' },
  busy: { opacity: 0.5 },
});
