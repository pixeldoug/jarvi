import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChat } from '@/features/chat/chat-provider';
import { controlBar, radius, spacing, typography } from '@/theme/tokens';
import { PaperPlaneTiltIcon } from '@/ui/icons';

const SEND_SIZE = 48;
const BAR_HEIGHT = SEND_SIZE + spacing.sm * 2 + 2;
const SIDE_MARGIN = 10;

/** How far the bar floats above the bottom of the screen. */
function useBarBottom(): number {
  const insets = useSafeAreaInsets();
  return Math.max(insets.bottom - spacing.sm, spacing.md);
}

/** Bottom padding a scrolling screen needs so its last rows clear the prompt bar. */
export function usePromptBarSpace(): number {
  return useBarBottom() + BAR_HEIGHT + spacing.xl;
}

/**
 * The prompt bar floating over the main screens (web `ControlBar`): dark with
 * a purple glow in both themes. Sending starts a new conversation with Jarvi
 * and opens the chat; earlier ones stay in the side menu.
 */
export function PromptBar() {
  const { t } = useTranslation(['chat', 'common']);
  const chat = useChat();
  const bottom = useBarBottom();
  const [text, setText] = useState('');
  const message = text.trim();

  const send = () => {
    if (!message) return;
    Keyboard.dismiss();
    setText('');
    chat.reset();
    void chat.send(message);
    router.push('/jarvi');
  };

  return (
    <KeyboardStickyView
      pointerEvents="box-none"
      offset={{ closed: 0, opened: bottom - spacing.sm }}
      style={[styles.slot, { bottom }]}
    >
      <View style={styles.bar}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t('promptBar.placeholder')}
          placeholderTextColor={controlBar.contentSecondary}
          accessibilityLabel={t('composer.inputLabel')}
          selectionColor={controlBar.contentPrimary}
          keyboardAppearance="dark"
          returnKeyType="send"
          submitBehavior="blurAndSubmit"
          onSubmitEditing={send}
          maxFontSizeMultiplier={1.3}
          style={styles.input}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common:actions.send')}
          accessibilityState={{ disabled: !message }}
          disabled={!message}
          onPress={send}
          style={({ pressed }) => [styles.send, { opacity: pressed ? 0.8 : 1 }]}
        >
          <PaperPlaneTiltIcon size={20} color={controlBar.contentPrimary} weight="fill" />
        </Pressable>
      </View>
    </KeyboardStickyView>
  );
}

const styles = StyleSheet.create({
  slot: {
    position: 'absolute',
    left: SIDE_MARGIN,
    right: SIDE_MARGIN,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: controlBar.border,
    backgroundColor: controlBar.background,
    boxShadow: controlBar.shadow,
  },
  input: {
    ...typography['label-md'],
    flex: 1,
    height: SEND_SIZE,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    paddingVertical: 0,
    color: controlBar.contentPrimary,
  },
  send: {
    width: SEND_SIZE,
    height: SEND_SIZE,
    borderRadius: radius.md,
    borderCurve: 'continuous',
    borderBottomWidth: 2,
    borderBottomColor: controlBar.sendEdge,
    backgroundColor: controlBar.sendBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
