import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/theme-provider';
import { radius, spacing } from '@/theme/tokens';
import { Text } from './text';

interface ListCardProps {
  /** Goes in the 48pt tile; use `ListCardLogo` for an app's logo. */
  icon: ReactNode;
  title: string;
  /** Greyed title (a note with no title yet). */
  titleMuted?: boolean;
  description?: string;
  /** Lines the description may take; the title always takes one. Defaults to 1. */
  descriptionLines?: number;
  /** What ends the card: a short text, a button or a menu button. */
  action?: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

/** A stacked list card, like the web `ListCard` (Notas, Apps): icon, title, description and one action. */
export function ListCard({
  icon,
  title,
  titleMuted = false,
  description,
  descriptionLines = 1,
  action,
  onPress,
  onLongPress,
  accessibilityLabel,
  accessibilityHint,
}: ListCardProps) {
  const { colors } = useTheme();
  const content = (
    <>
      {icon}
      <View style={styles.details}>
        <Text variant="label-md" color={titleMuted ? 'contentSecondary' : 'contentPrimary'} numberOfLines={1}>
          {title}
        </Text>
        {description ? (
          <Text variant="body-md" color="contentSecondary" numberOfLines={descriptionLines}>
            {description}
          </Text>
        ) : null}
      </View>
      {action}
    </>
  );

  if (!onPress) {
    return <View style={[styles.card, { backgroundColor: colors.surfaceTertiary }]}>{content}</View>;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.card, { backgroundColor: pressed ? colors.surfaceSecondary : colors.surfaceTertiary }]}
    >
      {content}
    </Pressable>
  );
}

/** The grey tile around a card's glyph. */
export function ListCardIcon({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return <View style={[styles.tile, { backgroundColor: colors.surfaceSecondary }]}>{children}</View>;
}

/** An app's logo on a tile with a hairline border, like the web Apps page. */
export function ListCardLogo({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tile, styles.logo, { backgroundColor: colors.surfacePrimary, borderColor: colors.borderPrimary }]}>
      {children}
    </View>
  );
}

/** A short text ending a card (a time, "Em breve"). */
export function ListCardText({ children }: { children: string }) {
  return (
    <Text variant="label-md" color="contentSecondary">
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
  },
  details: {
    flex: 1,
    gap: spacing.xxs,
  },
  tile: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logo: {
    borderWidth: 1,
  },
});
