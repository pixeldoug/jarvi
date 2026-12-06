import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, RefreshControl, SectionList, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { errorMessage } from '@/api/client';
import { usePromptBarSpace } from '@/features/navigation/prompt-bar';
import { ScreenHeader } from '@/features/navigation/screen-header';
import { noteSections, noteTimeLabel } from '@/features/notes/note-text';
import { useCreateNote, useDeleteNote, useNotes, useSetNotePinned } from '@/features/notes/use-notes';
import { useLocale } from '@/i18n';
import { useToday } from '@/lib/use-today';
import { useTheme } from '@/theme/theme-provider';
import { spacing } from '@/theme/tokens';
import { NewNoteIcon, NoteIcon, WaveformIcon } from '@/ui/icons';
import { ListCard, ListCardIcon, ListCardText } from '@/ui/list-card';
import { NavButton } from '@/ui/nav-button';
import { EmptyState, ErrorState, LoadingState } from '@/ui/states';
import { Text } from '@/ui/text';
import { useToast } from '@/ui/toast';
import type { NoteListItem } from '@/types/notes';

export default function NotesScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation(['notes', 'common']);
  const locale = useLocale();
  const notes = useNotes();
  const createNote = useCreateNote();
  const deleteNote = useDeleteNote();
  const setPinned = useSetNotePinned();
  const toast = useToast();
  const today = useToday();
  const bottomSpace = usePromptBarSpace();
  const [refreshing, setRefreshing] = useState(false);

  // useToday() changes at midnight, which regroups the list.
  const sections = useMemo(() => noteSections(notes.data ?? [], today), [notes.data, today]);

  const create = () => {
    createNote.mutate(undefined, {
      onSuccess: (note) => router.push({ pathname: '/nota/[id]', params: { id: note.id } }),
      onError: (error) => toast({ message: errorMessage(error, t('toast.createFailed')) }),
    });
  };

  const confirmDelete = (note: NoteListItem) => {
    Alert.alert(t('deleteDialog.title'), t('deleteDialog.description'), [
      { text: t('common:actions.cancel'), style: 'cancel' },
      {
        text: t('common:actions.delete'),
        style: 'destructive',
        onPress: () =>
          deleteNote.mutate(note.id, {
            onError: (error) => toast({ message: errorMessage(error, t('toast.deleteFailed')) }),
          }),
      },
    ]);
  };

  const showActions = (note: NoteListItem) => {
    Alert.alert(note.title || t('untitled'), undefined, [
      {
        text: note.pinned_at ? t('menu.unpin') : t('menu.pin'),
        onPress: () =>
          setPinned.mutate(
            { id: note.id, pinned: !note.pinned_at },
            { onError: () => toast({ message: note.pinned_at ? t('toast.unpinFailed') : t('toast.pinFailed') }) },
          ),
      },
      ...(note.is_owner
        ? [{ text: t('common:actions.delete'), style: 'destructive' as const, onPress: () => confirmDelete(note) }]
        : []),
      { text: t('common:actions.cancel'), style: 'cancel' },
    ]);
  };

  const refresh = async () => {
    setRefreshing(true);
    await notes.refetch();
    setRefreshing(false);
  };

  const header = (
    <ScreenHeader
      title={t('list.title')}
      action={
        <NavButton
          icon={<NewNoteIcon size={22} color={colors.contentPrimary} />}
          accessibilityLabel={t('list.newNote')}
          busy={createNote.isPending}
          onPress={create}
        />
      }
    />
  );

  let body;
  if (notes.isPending) {
    body = (
      <>
        {header}
        <LoadingState />
      </>
    );
  } else if (notes.isError && !notes.data) {
    body = (
      <>
        {header}
        <ErrorState message={errorMessage(notes.error)} onRetry={() => void notes.refetch()} />
      </>
    );
  } else {
    body = (
      <SectionList
        sections={sections}
        keyExtractor={(note) => note.id}
        renderItem={({ item }) => {
          const title = item.title.trim() || t('untitled');
          const description = item.preview || t('noContent');
          const time = noteTimeLabel(item, today, { locale });
          const Icon = item.has_transcript ? WaveformIcon : NoteIcon;
          return (
            <View style={styles.card}>
              <ListCard
                icon={
                  <ListCardIcon>
                    <Icon size={20} color={colors.contentPrimary} />
                  </ListCardIcon>
                }
                title={title}
                titleMuted={!item.title.trim()}
                description={description}
                action={time ? <ListCardText>{time}</ListCardText> : undefined}
                accessibilityLabel={[title, item.preview, time].filter(Boolean).join(', ')}
                accessibilityHint={t('list.rowHint')}
                onPress={() => router.push({ pathname: '/nota/[id]', params: { id: item.id } })}
                onLongPress={() => showActions(item)}
              />
            </View>
          );
        }}
        renderSectionHeader={({ section }) => (
          <Text variant="label-md" color="contentSecondary" accessibilityRole="header" style={styles.groupLabel}>
            {t(`list.groups.${section.key}`)}
          </Text>
        )}
        renderSectionFooter={() => <GroupGap />}
        ItemSeparatorComponent={CardGap}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <EmptyState
            icon={<NoteIcon size={32} color={colors.contentInfo} />}
            title={t('list.empty.title')}
            description={t('list.empty.description')}
            actionLabel={t('list.newNote')}
            onAction={create}
          />
        }
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: bottomSpace }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.contentInfo} />}
      />
    );
  }

  return (
    <SafeAreaView edges={['top']} style={[styles.root, { backgroundColor: colors.surfacePrimary }]}>
      {body}
    </SafeAreaView>
  );
}

function CardGap() {
  return <View style={styles.gap} />;
}

function GroupGap() {
  return <View style={styles.groupGap} />;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  groupLabel: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  groupGap: {
    height: spacing.lg,
  },
  card: {
    paddingHorizontal: spacing.lg,
  },
  gap: {
    height: spacing.sm,
  },
});
