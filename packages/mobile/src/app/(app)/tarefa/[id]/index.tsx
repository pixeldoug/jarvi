import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { SafeAreaView } from 'react-native-safe-area-context';

import { errorMessage } from '@/api/client';
import { useTaskEditor } from '@/features/tasks/use-task-editor';
import { TaskForm } from '@/features/tasks/task-form';
import { displayTitle } from '@/features/tasks/task-row';
import {
  useDeleteTask,
  useOpeningTaskSave,
  useTaskReminders,
  useTasks,
} from '@/features/tasks/use-tasks';
import { useConfirmDiscard } from '@/features/tasks/use-confirm-discard';
import { useToggleWithFeedback } from '@/features/tasks/use-toggle-with-feedback';
import type { ConfiguredReminder } from '@/lib/reminders';
import { useTheme } from '@/theme/theme-provider';
import { spacing } from '@/theme/tokens';
import { Button } from '@/ui/button';
import { TrashIcon } from '@/ui/icons';
import { ModalHeader } from '@/ui/modal-header';
import { EmptyState, ErrorState, LoadingState } from '@/ui/states';
import { TaskCheckbox } from '@/ui/task-checkbox';
import { Text } from '@/ui/text';
import type { Task } from '@/types/models';

/** What the task list's ⋮ menu asked to edit: `?campo=date` (Reagendar) or `?campo=title` (Editar título). */
type Focus = 'date' | 'title' | undefined;

export default function TaskDetailScreen() {
  const { id, campo } = useLocalSearchParams<{ id: string; campo?: string }>();
  const focus: Focus = campo === 'date' || campo === 'title' ? campo : undefined;
  const { colors } = useTheme();
  const { t } = useTranslation('tasks');
  const waitingForSave = useOpeningTaskSave(id);
  const tasks = useTasks();
  const live = tasks.data?.find((t) => t.id === id);
  // Keep showing the task while the modal closes after a delete.
  const [lastSeen, setLastSeen] = useState(live);
  if (live && live !== lastSeen) setLastSeen(live);
  const task = live ?? lastSeen;
  const reminders = useTaskReminders(id);
  const [editing, setEditing] = useState(false);

  if (waitingForSave || (!task && tasks.isPending)) return <LoadingState />;

  if (!task) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: colors.surfaceGrouped }]}>
        <ModalHeader title={t('detail.title')} onCancel={() => router.back()} />
        <EmptyState title={t('detail.notFoundTitle')} description={t('detail.notFoundDescription')} />
      </SafeAreaView>
    );
  }

  if (reminders.isPending) return <LoadingState />;

  // Do not initialize a new draft from a failed reconciliation. Once a
  // draft is open, background refresh failures must not discard the edits.
  const failed = tasks.isError ? tasks : reminders.isError ? reminders : null;
  if ((!editing && failed) || reminders.data === undefined) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: colors.surfaceGrouped }]}>
        <ModalHeader title={t('detail.title')} onCancel={() => router.back()} />
        <ErrorState message={errorMessage(failed?.error)} onRetry={() => void (failed ?? reminders).refetch()} />
      </SafeAreaView>
    );
  }

  if (!editing) setEditing(true);
  return <TaskEditor key={task.id} task={task} reminders={reminders.data} focus={focus} />;
}

/**
 * Owns the draft from its first render. Later refetches (realtime, focus)
 * update `task` but never overwrite what the person is typing.
 */
function TaskEditor({ task, reminders, focus }: { task: Task; reminders: ConfiguredReminder[]; focus: Focus }) {
  const { colors } = useTheme();
  const { t } = useTranslation(['tasks', 'common']);
  const { remove } = useDeleteTask();
  const toggle = useToggleWithFeedback();
  const { draft, setDraft, dirty, saving, save, dismiss } = useTaskEditor(task, reminders);
  const leave = useConfirmDiscard(dirty && !saving);

  const confirmDelete = () =>
    Alert.alert(t('tasks:detail.deleteConfirmTitle'), displayTitle(task.title), [
      { text: t('common:actions.cancel'), style: 'cancel' },
      {
        text: t('common:actions.delete'),
        style: 'destructive',
        onPress: () => {
          // Failures are reported by the mutation itself: this screen is gone by then.
          dismiss();
          remove.mutate(task);
          leave();
        },
      },
    ]);

  return (
    <SafeAreaView edges={['bottom']} style={[styles.root, { backgroundColor: colors.surfaceGrouped }]}>
      <ModalHeader
        title={t('tasks:detail.title')}
        onCancel={() => {
          if (saving) dismiss();
          router.back();
        }}
        onConfirm={() => void save(leave)}
        confirmDisabled={!dirty}
        busy={saving}
      />
      <KeyboardAwareScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        bottomOffset={spacing.xl}
      >
        <TaskForm
          draft={draft}
          saving={saving}
          onChange={setDraft}
          autoFocusTitle={focus === 'title'}
          initialField={focus === 'date' ? 'date' : undefined}
          leading={
            <View style={styles.checkbox}>
              <TaskCheckbox checked={task.completed} onToggle={() => toggle(task)} label={displayTitle(task.title)} />
            </View>
          }
        />
        {task.original_whatsapp_content ? (
          <View style={styles.origin}>
            <Text variant="label-sm" color="contentSecondary">
              {t('tasks:detail.whatsappOrigin')}
            </Text>
            <Text variant="body-sm" color="contentSecondary">
              {task.original_whatsapp_content}
            </Text>
          </View>
        ) : null}
        <Button
          label={t('tasks:detail.delete')}
          variant="ghost"
          icon={<TrashIcon size={18} color={colors.contentNegative} />}
          onPress={confirmDelete}
          style={styles.delete}
        />
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    padding: spacing.xl,
    paddingBottom: spacing.xxl * 2,
    gap: spacing.xl,
  },
  checkbox: {
    paddingTop: 2,
  },
  origin: {
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
  },
  delete: {
    alignSelf: 'center',
  },
});
