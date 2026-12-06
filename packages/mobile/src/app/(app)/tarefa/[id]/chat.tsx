import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ChatView } from '@/features/chat/chat-view';
import { useChatSession } from '@/features/chat/use-chat-session';
import { displayTitle } from '@/features/tasks/task-row';
import { useTasks } from '@/features/tasks/use-tasks';
import { useTheme } from '@/theme/theme-provider';
import { ModalHeader } from '@/ui/modal-header';

/** Same suggestions as the web task chat (AIChatPanel/SkillChips, task mode): `chat:skills.task.*`. */
const SUGGESTIONS = ['detail', 'subtasks', 'improveDescription', 'spelling', 'suggestCategory'] as const;

/** "Perguntar pra Jarvi" on a task: the agent with this task as context (POST /api/ai/chat, mode "task"). */
export default function TaskChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const { t } = useTranslation(['chat', 'common', 'tasks']);
  const task = useTasks().data?.find((candidate) => candidate.id === id);
  const session = useChatSession({ mode: 'task', taskId: id });

  return (
    <SafeAreaView edges={['top']} style={[styles.root, { backgroundColor: colors.surfacePrimary }]}>
      <ModalHeader
        title={task ? displayTitle(task.title) : t('tasks:detail.title')}
        onCancel={() => router.back()}
        cancelLabel={t('common:actions.close')}
        onConfirm={session.messages.length > 0 ? session.reset : undefined}
        confirmLabel={t('screen.newConversation')}
        confirmDisabled={session.isStreaming}
      />
      <ChatView
        session={session}
        emptyTitle={t('task.emptyTitle')}
        emptyDescription={t('task.emptyDescription')}
        suggestions={SUGGESTIONS.map((suggestion) => t(`skills.task.${suggestion}`))}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
