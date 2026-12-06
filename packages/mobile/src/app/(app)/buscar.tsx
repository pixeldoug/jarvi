import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, SectionList, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useChats, useOpenChat } from '@/features/chat/use-chats';
import { useNotes } from '@/features/notes/use-notes';
import { displayTitle } from '@/features/tasks/task-row';
import { useTasks } from '@/features/tasks/use-tasks';
import { useTheme } from '@/theme/theme-provider';
import { radius, spacing, typography } from '@/theme/tokens';
import { ChatCircleIcon, ChecksIcon, MagnifyingGlassIcon, NoteIcon } from '@/ui/icons';
import { ModalHeader } from '@/ui/modal-header';
import { EmptyState } from '@/ui/states';
import { Text } from '@/ui/text';

/** Results shown per group. */
const LIMIT = 8;
const ICON_SIZE = 22;

/** Lowercase, without accents: "reuniao" finds "Reunião". */
const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

interface Result {
  id: string;
  title: string;
  detail?: string;
  open: () => void;
}

/** "Buscar" from the side menu: tasks, notes and chats already on the phone, filtered by text. */
export default function SearchScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation(['ui', 'notes', 'chat', 'common']);
  const tasks = useTasks();
  const notes = useNotes();
  const chats = useChats();
  const { open: openChat, openingId } = useOpenChat();
  const [query, setQuery] = useState('');
  const needle = fold(query.trim());
  const matches = (...texts: (string | null | undefined)[]) => texts.some((text) => !!text && fold(text).includes(needle));

  const groups: { key: 'tasks' | 'notes' | 'chats'; icon: ReactNode; data: Result[] }[] = needle
    ? [
        {
          key: 'tasks' as const,
          icon: <ChecksIcon size={ICON_SIZE} color={colors.contentSecondary} />,
          data: (tasks.data ?? [])
            .filter((task) => matches(task.title, task.category))
            .slice(0, LIMIT)
            .map((task) => ({
              id: task.id,
              title: displayTitle(task.title),
              open: () => router.replace({ pathname: '/tarefa/[id]', params: { id: task.id } }),
            })),
        },
        {
          key: 'notes' as const,
          icon: <NoteIcon size={ICON_SIZE} color={colors.contentSecondary} />,
          data: (notes.data ?? [])
            .filter((note) => matches(note.title, note.preview))
            .slice(0, LIMIT)
            .map((note) => ({
              id: note.id,
              title: note.title.trim() || t('notes:untitled'),
              detail: note.preview || undefined,
              open: () => router.replace({ pathname: '/nota/[id]', params: { id: note.id } }),
            })),
        },
        {
          key: 'chats' as const,
          icon: <ChatCircleIcon size={ICON_SIZE} color={colors.contentSecondary} />,
          data: (chats.data ?? [])
            .filter((conversation) => conversation.mode === 'general' && matches(conversation.title))
            .slice(0, LIMIT)
            .map((conversation) => ({
              id: conversation.id,
              title: conversation.title || t('chat:screen.newConversation'),
              open: () => void openChat(conversation.id),
            })),
        },
      ].filter((group) => group.data.length > 0)
    : [];

  return (
    <SafeAreaView edges={['top']} style={[styles.root, { backgroundColor: colors.surfacePrimary }]}>
      <ModalHeader title={t('search.title')} onCancel={() => router.back()} cancelLabel={t('common:actions.close')} />
      <View style={[styles.field, { backgroundColor: colors.surfaceSecondary }]}>
        <MagnifyingGlassIcon size={20} color={colors.contentTertiary} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('search.placeholder')}
          placeholderTextColor={colors.contentTertiary}
          accessibilityLabel={t('search.inputLabel')}
          autoFocus
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          clearButtonMode="while-editing"
          maxFontSizeMultiplier={1.6}
          style={[styles.input, { color: colors.contentPrimary }]}
        />
      </View>
      <SectionList
        sections={groups}
        keyExtractor={(result) => result.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        stickySectionHeadersEnabled={false}
        contentContainerStyle={styles.content}
        renderSectionHeader={({ section }) => (
          <Text variant="label-sm" color="contentTertiary" accessibilityRole="header" style={styles.groupLabel}>
            {t(`search.groups.${section.key}`).toLocaleUpperCase()}
          </Text>
        )}
        renderItem={({ item, section }) => (
          <Pressable
            accessibilityRole="button"
            onPress={item.open}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceSecondary }]}
          >
            {openingId === item.id ? <ActivityIndicator color={colors.contentSecondary} style={styles.spinner} /> : section.icon}
            <View style={styles.rowText}>
              <Text variant="label-md" numberOfLines={1}>
                {item.title}
              </Text>
              {item.detail ? (
                <Text variant="body-sm" color="contentSecondary" numberOfLines={1}>
                  {item.detail}
                </Text>
              ) : null}
            </View>
          </Pressable>
        )}
        ListEmptyComponent={
          needle ? (
            <EmptyState title={t('search.emptyTitle')} description={t('search.emptyDescription')} />
          ) : (
            <EmptyState
              icon={<MagnifyingGlassIcon size={32} color={colors.contentInfo} />}
              title={t('search.hintTitle')}
              description={t('search.hintDescription')}
            />
          )
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.lg,
    height: 44,
    borderRadius: radius.round,
  },
  input: {
    ...typography['body-md'],
    flex: 1,
    paddingVertical: 0,
  },
  content: {
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxl,
  },
  groupLabel: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  rowText: {
    flex: 1,
    gap: spacing.xxs,
  },
  spinner: {
    width: ICON_SIZE,
    height: ICON_SIZE,
  },
});
