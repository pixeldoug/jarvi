import * as Haptics from 'expo-haptics';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet } from 'react-native';

import { useTheme } from '@/theme/theme-provider';
import { CheckIcon } from './icons';

interface TaskCheckboxProps {
  checked: boolean;
  onToggle: () => void;
  label: string;
  /** `square` in the task list (rounded square, like the web); round elsewhere. */
  shape?: 'round' | 'square';
}

export function TaskCheckbox({ checked, onToggle, label, shape = 'round' }: TaskCheckboxProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={checked ? t('taskCheckbox.reopen', { label }) : t('taskCheckbox.complete', { label })}
      hitSlop={10}
      onPress={() => {
        if (!checked) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        onToggle();
      }}
      style={[
        styles.box,
        shape === 'square' && styles.square,
        checked
          ? { backgroundColor: colors.contentInfo, borderColor: colors.contentInfo }
          : { borderColor: colors.contentTertiary },
      ]}
    >
      {checked ? <CheckIcon size={14} color={colors.contentOnAccent} weight="bold" /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  square: {
    borderRadius: 7,
    borderCurve: 'continuous',
  },
});
