import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errorMessage } from '@/api/client';
import { chatsApi } from '@/api/endpoints';
import { useToast } from '@/ui/toast';
import { useChat } from './chat-provider';
import { restoreChatMessages } from './stream-events';
import { chatsQueryKey } from './use-chat-session';

/** The recorded conversations, newest first (Chats history). */
export function useChats() {
  return useQuery({ queryKey: chatsQueryKey, queryFn: chatsApi.list });
}

/**
 * Opens a recorded conversation in the Jarvi chat. It is fetched fresh each
 * time: the chat is built from it once, so a cached copy missing the latest
 * turns must not be used. `openingId` is the conversation being loaded.
 */
/** `open` resolves to whether the conversation opened. */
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
      chat.open(conversation.id, restoreChatMessages(conversation.messages));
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
