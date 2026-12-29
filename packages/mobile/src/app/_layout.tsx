// First import: initialises i18n synchronously before any screen module runs.
import '@/i18n';

import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  useFonts,
} from '@expo-google-fonts/plus-jakarta-sans';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavigationThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, StyleSheet } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';

import { AuthProvider, useAuth } from '@/auth/auth-provider';
import { offerGate } from '@/features/subscription/offer';
import { TrialExpiredScreen } from '@/features/subscription/trial-expired-screen';
import { useSubscription } from '@/features/subscription/use-subscription';
import { ThemeProvider, useTheme } from '@/theme/theme-provider';
import { fontFamily } from '@/theme/tokens';
import { Screen } from '@/ui/screen';
import { ErrorState, LoadingState } from '@/ui/states';
import { ToastProvider } from '@/ui/toast';

void SplashScreen.preventAutoHideAsync();

// React Query refetches stale data when the app returns to the foreground.
focusManager.setEventListener((handleFocus) => {
  const subscription = AppState.addEventListener('change', (state) => handleFocus(state === 'active'));
  return () => subscription.remove();
});

/** setTimeout can't wait longer than about 24 days. */
const DAY_MS = 86_400_000;

function RootNavigator() {
  const { status, user, retry } = useAuth();
  const enrolled = !!user?.hasOffer;
  const { data, dataUpdatedAt, isPending, isError, refetch } = useSubscription(enrolled);
  useEffect(() => {
    if (!enrolled || data?.offerState !== 'current' || data.status !== 'trialing' || !data.trialEndsAt) return;
    const remaining = Date.parse(data.trialEndsAt) - Date.now();
    // Ended for this clock but not for the server's: ask again (dataUpdatedAt re-arms it).
    const timer = setTimeout(() => void refetch(), remaining > 0 ? Math.min(remaining + 250, DAY_MS) : 5000);
    return () => clearTimeout(timer);
  }, [enrolled, data, dataUpdatedAt, refetch]);
  const { scheme, colors } = useTheme();
  const { t } = useTranslation();

  useEffect(() => {
    if (status !== 'loading') void SplashScreen.hideAsync();
  }, [status]);

  if (status === 'loading') return null;
  if (status === 'offline') {
    return (
      <Screen contentStyle={styles.centered}>
        <ErrorState message={t('errors.offline')} onRetry={retry} />
      </Screen>
    );
  }

  const signedIn = status === 'signedIn';
  // Also guard onboarding, before realtime, queues and product screens mount.
  if (signedIn && enrolled) {
    if (isPending) return <LoadingState />;
    const gate = isError ? 'unavailable' : offerGate(enrolled, data);
    if (gate) return <TrialExpiredScreen gate={gate} />;
  }
  const onboarded = !!user?.onboardingCompletedAt;
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;

  return (
    <NavigationThemeProvider
      value={{
        ...base,
        colors: {
          ...base.colors,
          primary: colors.contentInfo,
          background: colors.surfacePrimary,
          card: colors.surfacePrimary,
          text: colors.contentPrimary,
          border: colors.borderPrimary,
        },
        fonts: {
          regular: { fontFamily: fontFamily.regular, fontWeight: '400' },
          medium: { fontFamily: fontFamily.medium, fontWeight: '500' },
          bold: { fontFamily: fontFamily.semibold, fontWeight: '600' },
          heavy: { fontFamily: fontFamily.bold, fontWeight: '700' },
        },
      }}
    >
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && !onboarded}>
          <Stack.Screen name="onboarding" options={{ gestureEnabled: false }} />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && onboarded}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
      </Stack>
    </NavigationThemeProvider>
  );
}

export default function RootLayout() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, retry: 1 },
        },
      }),
  );
  const [fontsLoaded, fontError] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
  });

  // Fall back to the system font rather than hang on the splash screen.
  if (!fontsLoaded && !fontError) return null;

  return (
    <QueryClientProvider client={queryClient}>
      <KeyboardProvider>
        <ThemeProvider>
          <ToastProvider>
            <AuthProvider>
              <RootNavigator />
            </AuthProvider>
          </ToastProvider>
        </ThemeProvider>
      </KeyboardProvider>
    </QueryClientProvider>
  );
}

const styles = StyleSheet.create({
  centered: {
    justifyContent: 'center',
  },
});
