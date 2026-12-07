import { i18n } from '@/i18n';
import { resolveChoiceArtifact } from './choices';
import type { ChatStreamEvent } from './sse';
import type { ChatChoiceField, ChatMessageData, ToolCallData } from './types';

export const toChoiceField = (value: unknown): ChatChoiceField =>
  value === 'time' || value === 'reminders' ? value : 'due_date';

/**
 * Applies one stream event to the reply it belongs to. Used live and to
 * rebuild a stored reply from its events (`restoreChatMessages`). Port of the
 * web's `applyChatStreamEvent`; `status` and `conversation` don't change the
 * message.
 */
export function applyStreamEvent(message: ChatMessageData, event: ChatStreamEvent): ChatMessageData {
  switch (event.type) {
    case 'reasoning':
      return { ...message, reasoning: (message.reasoning ?? '') + (event.content ?? '') };
    case 'text':
      return { ...message, content: message.content + (event.content ?? '') };
    case 'separator':
      // Guardrail retry: the new attempt supersedes the streamed text.
      return { ...message, content: '', reasoning: '' };
    case 'tool_call':
      return {
        ...message,
        reasoning: '',
        toolCalls: [...(message.toolCalls ?? []), { toolName: event.toolName ?? '', toolArgs: event.toolArgs ?? {} }],
      };
    case 'tool_result': {
      const calls = [...(message.toolCalls ?? [])];
      const index = calls.findLastIndex((call) => call.toolName === event.toolName && !call.result);
      if (index >= 0) {
        calls[index] = { ...calls[index]!, result: { success: event.success ?? false, data: event.data } };
      }
      const next: ChatMessageData = { ...message, toolCalls: calls };
      if (event.toolName === 'offer_choices' && event.success && !message.choicePrompts?.length) {
        const artifact = resolveChoiceArtifact(next);
        if (artifact.choices.length > 0) {
          next.choicePromptTitle = artifact.question;
          next.choicePrompts = artifact.choices;
        }
      }
      return next;
    }
    case 'choices':
      return {
        ...message,
        choicePromptTitle: event.question || undefined,
        choicePrompts: Array.isArray(event.choices) ? event.choices : [],
        choiceTaskId: event.taskId || undefined,
        choiceTaskTitle: event.taskTitle || undefined,
        choiceField: toChoiceField(event.field),
      };
    case 'journey_nudge':
      return {
        ...message,
        journeyNudge: {
          text: event.text ?? '',
          remaining: typeof event.remaining === 'number' ? event.remaining : 0,
          resumeLabel: event.resumeLabel || i18n.t('chat:stream.resume'),
        },
      };
    case 'error': {
      const errorText = event.message || i18n.t('chat:stream.error');
      return { ...message, content: message.content ? `${message.content}\n\n⚠️ ${errorText}` : errorText };
    }
    case 'done': {
      const artifact = resolveChoiceArtifact(message);
      return artifact.choices.length === 0
        ? { ...message, reasoning: '' }
        : { ...message, reasoning: '', choicePromptTitle: artifact.question, choicePrompts: artifact.choices };
    }
    default:
      return message;
  }
}

/** A stored message of `/api/chats/:id` (web `ChatStoredMessage`). */
export interface StoredChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** null: plain text. */
  data: {
    /** Reply: the stream events the client received, replayed to rebuild it. */
    events?: ({ type: string } & Record<string, unknown>)[];
    /** Snapshot of a message shown before the conversation was recorded (e.g. the onboarding follow-up). */
    message?: Record<string, unknown>;
  } | null;
  created_at: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;

/** A snapshot stored with a message (untrusted shape): only the fields the chat renders. */
function fromSnapshot(id: string, role: ChatMessageData['role'], snapshot: Record<string, unknown>): ChatMessageData {
  const nudge = snapshot.journeyNudge;
  return {
    id,
    role,
    content: text(snapshot.content) ?? '',
    contentAfter: text(snapshot.contentAfter),
    toolCalls: Array.isArray(snapshot.toolCalls)
      ? (snapshot.toolCalls.filter((call) => isObject(call) && typeof call.toolName === 'string') as ToolCallData[])
      : undefined,
    choicePrompts: strings(snapshot.choicePrompts),
    choicePromptTitle: text(snapshot.choicePromptTitle),
    choiceTaskId: text(snapshot.choiceTaskId),
    choiceTaskTitle: text(snapshot.choiceTaskTitle),
    choiceField: snapshot.choiceField ? toChoiceField(snapshot.choiceField) : undefined,
    journeyNudge:
      isObject(nudge) && typeof nudge.text === 'string'
        ? {
            text: nudge.text,
            remaining: typeof nudge.remaining === 'number' ? nudge.remaining : 0,
            resumeLabel: text(nudge.resumeLabel) || i18n.t('chat:stream.resume'),
          }
        : undefined,
  };
}

/** The messages of a stored conversation, as the chat shows them (web `restoreChatMessages`). */
export function restoreChatMessages(stored: StoredChatMessage[]): ChatMessageData[] {
  return stored.map((message): ChatMessageData => {
    const snapshot = message.data?.message;
    if (snapshot) return fromSnapshot(message.id, message.role, snapshot);
    const events = message.data?.events;
    if (message.role === 'user' || !events) return { id: message.id, role: message.role, content: message.content };
    // Replayed like the live stream, closed by the `done` the history leaves out.
    return [...(events as unknown as ChatStreamEvent[]), { type: 'done' } as ChatStreamEvent].reduce(applyStreamEvent, {
      id: message.id,
      role: 'assistant',
      content: '',
      toolCalls: [],
    });
  });
}
