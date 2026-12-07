import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, View } from 'react-native';

import { useCurrentUser } from '@/auth/auth-provider';
import { displayName } from '@/features/onboarding/display-name';
import { useLocale } from '@/i18n';
import { useTheme } from '@/theme/theme-provider';
import { elevation, radius, spacing } from '@/theme/tokens';
import { ListIcon } from '@/ui/icons';
import { NavButton } from '@/ui/nav-button';
import { Text } from '@/ui/text';
import { useDrawer } from './app-drawer';

const AVATAR_SIZE = 64;
/** The name pill sits over the bottom of the photo. */
const PILL_OVERLAP = 12;
const BUTTON_SIZE = 44;

interface ScreenHeaderProps {
  title: string;
  /** A `NavButton` for the top-right corner (more options, new note). */
  action?: ReactNode;
}

/**
 * Top of the main screens: the ☰ menu button, the person's photo and name in
 * the middle, one action on the right and the screen title below.
 */
export function ScreenHeader({ title, action }: ScreenHeaderProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const locale = useLocale();
  const user = useCurrentUser();
  const drawer = useDrawer();
  const name = displayName(user, { locale });
  const [photoFailed, setPhotoFailed] = useState(false);
  const photo = user.avatar && !photoFailed ? user.avatar : null;

  return (
    <View style={styles.header}>
      <View style={styles.actions}>
        <NavButton
          icon={<ListIcon size={22} color={colors.contentPrimary} />}
          accessibilityLabel={t('menu.open')}
          expanded={drawer.isOpen}
          onPress={drawer.open}
        />
        {action ?? <View style={styles.placeholder} />}
        <View style={styles.profileSlot} pointerEvents="box-none">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('header.profile', { name })}
            onPress={() => router.push('/ajustes')}
            style={({ pressed }) => [styles.profile, { opacity: pressed ? 0.7 : 1 }]}
          >
            <View
              style={[
                styles.avatar,
                { backgroundColor: colors.surfaceAccentSubtle, borderColor: colors.surfacePrimary, boxShadow: elevation.button },
              ]}
            >
              {photo ? (
                <Image source={{ uri: photo }} style={styles.photo} onError={() => setPhotoFailed(true)} />
              ) : (
                <Text variant="heading-md" color="contentInfo">
                  {name.trim().charAt(0).toLocaleUpperCase(locale)}
                </Text>
              )}
            </View>
            <View style={[styles.pill, { backgroundColor: colors.surfaceCard, boxShadow: elevation.button }]}>
              <Text variant="label-md" numberOfLines={1}>
                {name}
              </Text>
            </View>
          </Pressable>
        </View>
      </View>
      <Text variant="heading-lg" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm,
    gap: spacing.md,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    // The buttons line up with the middle of the photo.
    paddingTop: (AVATAR_SIZE - BUTTON_SIZE) / 2,
    paddingHorizontal: spacing.lg,
    height: AVATAR_SIZE + 30 - PILL_OVERLAP,
  },
  placeholder: {
    width: BUTTON_SIZE,
  },
  profileSlot: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
  },
  profile: {
    alignItems: 'center',
    maxWidth: '60%',
  },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photo: {
    width: AVATAR_SIZE - 4,
    height: AVATAR_SIZE - 4,
    borderRadius: (AVATAR_SIZE - 4) / 2,
  },
  pill: {
    marginTop: -PILL_OVERLAP,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.round,
  },
  title: {
    paddingHorizontal: spacing.xl,
  },
});
