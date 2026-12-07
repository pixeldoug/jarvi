import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errorMessage } from '@/api/client';
import { chatsApi, type ChatConversation } from '@/api/endpoints';
import { useToast } from '@/ui/toast';
import { useChat } from './chat-provider';
import { restoreChatMessages } from './stream-events';
import { chatsQueryKey, type ChatSessionOptions } from './use-chat-session';

/** The recorded conversations, newest first (Chats history). */
export function useChats() {
  return useQuery({ queryKey: chatsQueryKey, queryFn: chatsApi.list });
}

/**
 * What a recorded conversation was about, so its next turns keep the same task
 * or note (as the web Chats page does). A conversation whose task or note is
 * gone continues as a general one.
 */
function contextOf(conversation: ChatConversation): ChatSessionOptions {
  if (conversation.mode === 'task' && conversation.task_id) return { mode: 'task', taskId: conversation.task_id };
  if (conversation.mode === 'note' && conversation.note_id) return { mode: 'note', noteId: conversation.note_id };
  return { mode: 'general' };
}

/**
 * Opens a recorded conversation in the Jarvi chat, whatever it was about
 * (general, a task or a note). It is fetched fresh each time: the chat is
 * built from it once, so a cached copy missing the latest turns must not be
 * used. `openingId` is the conversation being loaded; `open` resolves to
 * whether the conversation opened.
 */
export function useOpenChat(): { open: (id: string) => Promise<boolean>; openingId: string | null } {
  const { t } = useTranslation('chat');
  const chat = useChat();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [openingId, setOpeningId] = useState<string | null>(null);

  const open = async (id: string) => {
    if (openingId) return false;
    setOpeningId(id);
    try {
      const conversation = await queryClient.fetchQuery({
        queryKey: [...chatsQueryKey, id],
        queryFn: () => chatsApi.get(id),
        staleTime: 0,
        gcTime: 0,
      });
      chat.open(conversation.id, restoreChatMessages(conversation.messages), contextOf(conversation));
      router.push('/jarvi');
      return true;
    } catch (error) {
      toast({ message: errorMessage(error, t('history.openFailed')) });
      return false;
    } finally {
      setOpeningId(null);
    }
  };

  return { open, openingId };
}
