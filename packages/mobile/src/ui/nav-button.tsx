import type { ComponentRef, ReactNode, Ref } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, type View } from 'react-native';

import { useTheme } from '@/theme/theme-provider';
import { elevation, radius } from '@/theme/tokens';

interface NavButtonProps {
  /** A 22pt icon. */
  icon: ReactNode;
  accessibilityLabel: string;
  onPress: () => void;
  /** Shows a spinner and ignores taps. */
  busy?: boolean;
  /** For menus that open from the button. */
  expanded?: boolean;
  ref?: Ref<ComponentRef<typeof View>>;
}

/** Round 44pt button floating at the top of a screen (menu, more options, new note). */
export function NavButton({ icon, accessibilityLabel, onPress, busy = false, expanded, ref }: NavButtonProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ busy, ...(expanded === undefined ? {} : { expanded }) }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: colors.surfaceCard, boxShadow: elevation.button, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      {busy ? <ActivityIndicator color={colors.contentPrimary} /> : icon}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    borderRadius: radius.round,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
