import { useQueryClient } from '@tanstack/react-query';
import { fetch } from 'expo/fetch';
import { useCallback, useEffect, useRef, useState } from 'react';

import { API_URL, apiErrorText, getSessionToken, localeHeaders, reportApiFailure } from '@/api/client';
import { i18n } from '@/i18n';
import { queryKeys } from '@/features/tasks/use-tasks';
import { pendingQuestionOf, resolveChoiceArtifact } from './choices';
import { createStreamParser, type ChatStreamEvent } from './sse';
import { applyStreamEvent } from './stream-events';
import { stripTaskRefs } from './task-refs';
import type { ChatMessageData } from './types';

/** Tools whose success means the task list changed. */
const TASK_WRITE_TOOLS = new Set(['create_task', 'update_task', 'complete_task', 'delete_task']);
const CATEGORY_WRITE_TOOLS = new Set(['create_category', 'update_category', 'delete_category']);
const LIST_WRITE_TOOLS = new Set(['create_list', 'update_list', 'delete_list']);

export interface ChatSession {
  messages: ChatMessageData[];
  isStreaming: boolean;
  /** True until the first visible token of the current turn arrives. */
  isWaiting: boolean;
  status: string | null;
  send: (text: string) => Promise<void>;
  stop: () => void;
  /** Starts a new conversation. A `send` right after it goes into the new one. */
  reset: () => void;
  /**
   * Shows a recorded conversation (Chats history); the next turns continue it.
   * `context` is what the conversation was about (its task or note): the next
   * turns keep it until `reset` or `seed`. Without it, the session's own applies.
   */
  open: (conversationId: string, messages: ChatMessageData[], context?: ChatSessionOptions) => void;
  /** Replaces the conversation, e.g. with the onboarding follow-up. */
  seed: (messages: ChatMessageData[]) => void;
}

/**
 * `general` is the Jarvi chat; `note` and `task` add one note or one task as
 * context (POST /api/ai/chat `noteId` / `taskId`).
 */
export type ChatSessionOptions =
  | { mode: 'general' }
  | { mode: 'note'; noteId: string }
  | { mode: 'task'; taskId: string };

/** The Chats history (`/api/chats`); every turn changes it. */
export const chatsQueryKey = ['chats'] as const;

let idCounter = 0;
const nextId = () => `msg-${++idCounter}-${Date.now()}`;

/** The plain-text history the agent reads on every turn. */
function historyForApi(messages: ChatMessageData[]) {
  return messages.map((message) => {
    const artifact = message.role === 'assistant' ? resolveChoiceArtifact(message) : null;
    const choiceLine =
      artifact && artifact.choices.length > 0
        ? [artifact.question, i18n.t('chat:stream.optionsLine', { options: artifact.choices.join(' | ') })]
            .filter(Boolean)
            .join('\n')
        : '';
    return {
      role: message.role,
      content: stripTaskRefs(
        [
          artifact ? artifact.content : message.content,
          artifact ? artifact.contentAfter : message.contentAfter,
          choiceLine,
          message.role === 'assistant' ? message.journeyNudge?.text : undefined,
        ]
          .filter(Boolean)
          .join('\n\n'),
      ),
    };
  });
}

/**
 * A message the server never stored, sent as `priorMessages` when a
 * conversation starts (e.g. the onboarding follow-up), so the Chats history
 * shows what the user saw. Same snapshot as the web's `toPriorSnapshot`.
 */
function toPriorSnapshot({ id: _id, reasoning: _reasoning, ...rest }: ChatMessageData) {
  return rest;
}

/**
 * One AI conversation streamed from POST /api/ai/chat. Port of web
 * hooks/useChatStream.ts. The backend records every turn (Chats history): the
 * first SSE event names the conversation, and the next turns send its id.
 */
export function useChatSession(options: ChatSessionOptions, initialMessages: ChatMessageData[] = []): ChatSession {
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<ChatMessageData[]>(initialMessages);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isWaiting, setIsWaiting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  // The context of a reopened conversation; null means this session's own (`options`).
  const contextRef = useRef<ChatSessionOptions | null>(null);
  // `send` builds the history from the latest committed messages.
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const ownMode = options.mode;
  const ownNoteId = options.mode === 'note' ? options.noteId : undefined;
  const ownTaskId = options.mode === 'task' ? options.taskId : undefined;

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      const token = getSessionToken();
      if (!token || !trimmed || abortRef.current) return;

      const context = contextRef.current;
      const mode = context ? context.mode : ownMode;
      const noteId = context ? (context.mode === 'note' ? context.noteId : undefined) : ownNoteId;
      const taskId = context ? (context.mode === 'task' ? context.taskId : undefined) : ownTaskId;

      const previous = messagesRef.current;
      const userMessage: ChatMessageData = { id: nextId(), role: 'user', content: trimmed };
      const assistantId = nextId();
      const pendingQuestion = pendingQuestionOf(previous);
      const history = historyForApi([...previous, userMessage]);
      // Continue the recorded conversation, or start one with what the user already saw.
      const conversationId = conversationIdRef.current;
      const priorMessages = conversationId ? [] : previous.map(toPriorSnapshot);

      setMessages([...previous, userMessage, { id: assistantId, role: 'assistant', content: '', toolCalls: [] }]);
      setIsStreaming(true);
      setIsWaiting(true);
      setStatus(i18n.t('chat:stream.preparing'));

      const controller = new AbortController();
      abortRef.current = controller;
      const touched = new Set<'tasks' | 'categories' | 'lists'>();

      const updateAssistant = (update: (message: ChatMessageData) => ChatMessageData) =>
        setMessages((current) => current.map((m) => (m.id === assistantId ? update(m) : m)));

      const handleEvent = (event: ChatStreamEvent) => {
        // Stopped, or the conversation was replaced while the turn was in flight.
        if (controller.signal.aborted) return;
        switch (event.type) {
          case 'conversation':
            if (event.id) conversationIdRef.current = event.id;
            return;
          case 'status':
            if (event.message) setStatus(event.message);
            return;
          case 'reasoning':
          case 'text':
          case 'journey_nudge':
            setIsWaiting(false);
            break;
          case 'separator':
          case 'tool_call':
            setIsWaiting(true);
            break;
          case 'tool_result':
            if (event.success && event.toolName) {
              if (TASK_WRITE_TOOLS.has(event.toolName)) touched.add('tasks');
              if (CATEGORY_WRITE_TOOLS.has(event.toolName)) touched.add('categories');
              if (LIST_WRITE_TOOLS.has(event.toolName)) touched.add('lists');
            }
            break;
        }
        updateAssistant((m) => applyStreamEvent(m, event));
      };

      try {
        const response = await fetch(`${API_URL}/api/ai/chat`, {
          method: 'POST',
          headers: {
            ...localeHeaders(),
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({
            messages: history,
            mode,
            ...(noteId ? { noteId } : {}),
            ...(taskId ? { taskId } : {}),
            ...(pendingQuestion ? { pendingQuestion } : {}),
            ...(conversationId ? { conversationId } : {}),
            ...(priorMessages.length > 0 ? { priorMessages } : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          const raw: unknown = await response.json().catch(() => ({}));
          const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
          // Same session / paywall rules as api/client.ts (old Portuguese text and new codes).
          reportApiFailure(response.status, body, token);
          throw new Error(apiErrorText(response.status, body));
        }

        const parser = createStreamParser(handleEvent);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parser.push(decoder.decode(value, { stream: true }));
        }
        parser.end();
      } catch (error) {
        if (!controller.signal.aborted) {
          updateAssistant((m) =>
            m.content ? m : { ...m, content: i18n.t('chat:stream.connectionError') },
          );
          if (error instanceof Error) console.warn('chat stream failed', error.message);
        }
      } finally {
        // Stopping only drops the stream; the agent may still have changed tasks.
        if (controller.signal.aborted) touched.add('tasks');
        // A reset or another conversation may have taken over since; its state is not this turn's to clear.
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsStreaming(false);
          setIsWaiting(false);
          setStatus(null);
        }
        void queryClient.invalidateQueries({ queryKey: chatsQueryKey });
        if (touched.has('tasks')) void queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
        if (touched.has('categories')) void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
        if (touched.has('lists')) void queryClient.invalidateQueries({ queryKey: queryKeys.lists });
      }
    },
    [queryClient, ownMode, ownNoteId, ownTaskId],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  // Sign-out, the trial gate or closing the screen unmounts the chat; drop any stream in flight.
  useEffect(() => () => abortRef.current?.abort(), []);

  /** Drops the turn in flight and swaps the conversation at once, so a `send` can follow in the same tick. */
  const replace = useCallback(
    (conversationId: string | null, next: ChatMessageData[], context: ChatSessionOptions | null = null) => {
      abortRef.current?.abort();
      abortRef.current = null;
      conversationIdRef.current = conversationId;
      contextRef.current = context;
      messagesRef.current = next;
      setMessages(next);
      setIsStreaming(false);
      setIsWaiting(false);
      setStatus(null);
    },
    [],
  );

  const reset = useCallback(() => replace(null, []), [replace]);
  const seed = useCallback((seeded: ChatMessageData[]) => replace(null, seeded), [replace]);
  const open = useCallback(
    (conversationId: string, stored: ChatMessageData[], context?: ChatSessionOptions) =>
      replace(conversationId, stored, context ?? null),
    [replace],
  );

  return { messages, isStreaming, isWaiting, status, send, stop, reset, seed, open };
}
