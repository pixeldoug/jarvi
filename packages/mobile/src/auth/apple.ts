import * as AppleAuthentication from 'expo-apple-authentication';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

/**
 * Sign in with Apple (iPhone only). The App Store requires it because the app
 * also offers Google. Hidden in Expo Go: there Apple signs the token for Expo
 * Go's bundle id, which the backend refuses.
 */
const canOfferApple = Platform.OS === 'ios' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;

export function useAppleSignInAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!canOfferApple) return;
    let alive = true;
    AppleAuthentication.isAvailableAsync()
      .then((ok) => {
        if (alive) setAvailable(ok);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return available;
}

export interface AppleCredential {
  identityToken: string;
  /** Apple sends the name only the first time someone signs in to the app. */
  fullName: string | null;
}

/** Asks Apple for the person's identity; null when they cancel. */
export async function getAppleCredential(): Promise<AppleCredential | null> {
  try {
    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
    });
    if (!credential.identityToken) return null;
    const name = [credential.fullName?.givenName, credential.fullName?.familyName].filter(Boolean).join(' ').trim();
    return { identityToken: credential.identityToken, fullName: name || null };
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_REQUEST_CANCELED') return null;
    throw error;
  }
}
