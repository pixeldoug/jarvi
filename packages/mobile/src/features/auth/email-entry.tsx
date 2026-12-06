import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View, type TextInputInstance } from 'react-native';

import { ApiError, errorMessage } from '@/api/client';
import { authApi } from '@/api/endpoints';
import { useAppleSignInAvailable } from '@/auth/apple';
import { AppleButton } from '@/auth/apple-button';
import { useAuth } from '@/auth/auth-provider';
import { isGoogleSignInAvailable } from '@/auth/google';
import { GoogleButton } from '@/auth/google-button';
import { PLACEHOLDER_NAME } from '@/features/onboarding/onboarding';
import { useLocale } from '@/i18n';
import { WEB_APP_URL } from '@/lib/links';
import { useTheme } from '@/theme/theme-provider';
import { spacing } from '@/theme/tokens';
import { Button } from '@/ui/button';
import { WarningIcon } from '@/ui/icons';
import { LogoTile } from '@/ui/logo';
import { PillField } from '@/ui/pill-field';
import { Text } from '@/ui/text';
import { TextLink } from '@/ui/text-link';
import { AuthBackdrop, OrDivider } from './auth-backdrop';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The server scores the password too (zxcvbn); this only catches the obvious case early. */
const MIN_PASSWORD_LENGTH = 8;

interface EmailEntryProps {
  /** The first screen of the app (`signIn`) or "Criar conta" (`signUp`). */
  mode: 'signIn' | 'signUp';
}

/**
 * E-mail and password, the main way in. WhatsApp is the extra link at the
 * bottom of both modes, like on the web.
 */
export function EmailEntry({ mode }: EmailEntryProps) {
  const { acceptSession } = useAuth();
  const { colors } = useTheme();
  const { t } = useTranslation('auth');
  const locale = useLocale();
  const appleAvailable = useAppleSignInAvailable();
  const passwordRef = useRef<TextInputInstance>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signIn = mode === 'signIn';

  const confirmEmail = (address: string) =>
    router.push({ pathname: '/verificar-email', params: { email: address } });

  const submitSignIn = async (address: string) => {
    if (!address || !password) {
      setError(t('email.errors.missingFields'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await acceptSession(await authApi.login(address, password));
    } catch (err) {
      if (err instanceof ApiError && err.data.pendingVerification) {
        confirmEmail(address);
        return;
      }
      setError(errorMessage(err, t('email.errors.wrongCredentials')));
    } finally {
      setBusy(false);
    }
  };

  const submitSignUp = async (address: string) => {
    if (!EMAIL_PATTERN.test(address)) {
      setError(t('signUp.errors.invalidEmail'));
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(t('signUp.errors.shortPassword'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // The name is the first question of the onboarding, after the e-mail is
      // confirmed. Until then the account carries the placeholder, like a
      // WhatsApp sign-up (a backend from before this change requires a name).
      await authApi.register(address, password, PLACEHOLDER_NAME);
      confirmEmail(address);
    } catch (err) {
      setError(errorMessage(err, t('signUp.errors.failed')));
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (busy) return;
    const address = email.trim().toLowerCase();
    void (signIn ? submitSignIn(address) : submitSignUp(address));
  };

  const clearError = () => {
    if (error) setError(null);
  };

  const switchMode = () => {
    if (signIn) router.push('/criar-conta');
    else if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <AuthBackdrop>
      <View style={styles.header}>
        <LogoTile />
        <Text variant="heading-lg">{signIn ? t('email.title') : t('signUp.title')}</Text>
      </View>

      <View style={styles.form}>
        <PillField
          value={email}
          onChangeText={(text) => {
            setEmail(text);
            clearError();
          }}
          error={!!error}
          placeholder={t('email.emailPlaceholder')}
          accessibilityLabel={t('email.emailLabel')}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="username"
          autoComplete="email"
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <PillField
          ref={passwordRef}
          value={password}
          onChangeText={(text) => {
            setPassword(text);
            clearError();
          }}
          error={!!error}
          placeholder={signIn ? t('email.passwordPlaceholder') : t('signUp.passwordPlaceholder')}
          accessibilityLabel={t('email.passwordLabel')}
          secureTextEntry={!showPassword}
          textContentType={signIn ? 'password' : 'newPassword'}
          autoComplete={signIn ? 'current-password' : 'new-password'}
          returnKeyType="go"
          onSubmitEditing={submit}
          accessory={
            <TextLink
              label={showPassword ? t('email.hidePassword') : t('email.showPassword')}
              color="contentSecondary"
              underline={false}
              onPress={() => setShowPassword((shown) => !shown)}
            />
          }
        />
        {signIn ? (
          <TextLink
            label={t('email.forgotPassword')}
            role="link"
            color="contentSecondary"
            style={styles.forgot}
            // `?lang=` opens the web page in the app's language (web ignores it when unknown).
            onPress={() => void WebBrowser.openBrowserAsync(`${WEB_APP_URL}/forgot-password?lang=${locale}`)}
          />
        ) : null}
        {error ? (
          <View style={styles.error} accessibilityLiveRegion="polite">
            <WarningIcon size={16} color={colors.contentNegative} />
            <Text variant="body-sm" color="contentNegative" style={styles.errorText}>
              {error}
            </Text>
          </View>
        ) : null}
        <Button label={signIn ? t('email.submit') : t('signUp.submit')} onPress={submit} loading={busy} />
      </View>

      {/* Expo Go has neither Apple nor Google sign-in: no divider over an empty block. */}
      {appleAvailable || isGoogleSignInAvailable ? (
        <>
          <OrDivider label={t('divider.or')} />
          <View style={styles.others}>
            <AppleButton />
            <GoogleButton />
          </View>
        </>
      ) : null}

      <View style={styles.footer}>
        <View style={styles.switchRow}>
          <Text variant="body-md" color="contentSecondary">
            {signIn ? t('signUp.prompt') : t('signIn.prompt')}
          </Text>
          <TextLink label={signIn ? t('signUp.link') : t('signIn.link')} onPress={switchMode} />
        </View>
        <TextLink
          label={signIn ? t('whatsapp.signInLink') : t('whatsapp.signUpLink')}
          onPress={() => router.push({ pathname: '/whatsapp', params: { mode } })}
        />
      </View>
    </AuthBackdrop>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: spacing.xl,
  },
  form: {
    gap: spacing.md,
  },
  forgot: {
    alignSelf: 'flex-end',
  },
  error: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  errorText: {
    flex: 1,
  },
  others: {
    gap: spacing.md,
  },
  footer: {
    alignItems: 'center',
    gap: spacing.lg,
  },
  switchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.sm,
  },
});
