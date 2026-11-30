import { Request, Response } from 'express';
import { streamChat, ChatMessage, type SSEEvent } from '../services/agent';
import {
  buildAttachmentContext,
  IncomingChatAttachment,
  MAX_ATTACHMENTS,
} from '../services/chatAttachmentService';
import type { AgentPendingQuestionRef } from '../services/agent/core/types';
import {
  beginChatTurn,
  conversationExists,
  toAttachmentNames,
  type ChatTurnRecorder,
} from '../services/chatHistoryService';
import { planLimitBody, reserveQuota, type UsageHold } from '../services/planService';
import { buildNoteChatContext, getNoteAccess, getUserTimezone } from '../services/noteService';
import {
  isTextRewriteAction,
  rewriteSelection,
  TextRewriteInputError,
} from '../services/textRewriteService';
import { sendError } from '../i18n/http';
import { t, type TranslationKey } from '../i18n';

/** Tríade fields, plus the first-tasks journey nudge ("Continuar"). */
const PENDING_FIELDS = new Set(['due_date', 'time', 'reminders', 'journey']);

/** The question the user is replying to, as echoed by the web client. Untrusted input. */
function parsePendingQuestion(value: unknown): AgentPendingQuestionRef | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.field !== 'string' || !PENDING_FIELDS.has(raw.field)) return undefined;
  const ref: AgentPendingQuestionRef = { field: raw.field as AgentPendingQuestionRef['field'] };
  if (typeof raw.taskId === 'string' && raw.taskId.length <= 64) ref.taskId = raw.taskId;
  if (typeof raw.question === 'string') ref.question = raw.question.slice(0, 200);
  if (Array.isArray(raw.choices)) {
    ref.choices = raw.choices.filter((c): c is string => typeof c === 'string').slice(0, 6);
  }
  return ref;
}

/**
 * Client-sent history is untrusted and billed per token on every agent
 * iteration, so bound it server-side: only user/assistant turns with text,
 * the most recent ones, each and all together capped in length.
 */
const MAX_HISTORY_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 20_000;
const MAX_HISTORY_CHARS = 60_000;

function boundChatHistory(messages: unknown[]): ChatMessage[] {
  const turns = messages
    .filter(
      (m): m is ChatMessage =>
        !!m &&
        typeof m === 'object' &&
        ((m as ChatMessage).role === 'user' || (m as ChatMessage).role === 'assistant') &&
        typeof (m as ChatMessage).content === 'string',
    )
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));

  // Keep the newest turns that fit the total budget.
  let total = 0;
  let start = turns.length;
  while (start > 0 && total + turns[start - 1].content.length <= MAX_HISTORY_CHARS) {
    total += turns[start - 1].content.length;
    start--;
  }
  return turns.slice(Math.min(start, turns.length - 1));
}

export const handleChat = async (req: Request, res: Response): Promise<void> => {
  const userId = req.user?.id;
  const userName = req.user?.name || '';

  if (!userId) {
    sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
    return;
  }

  const {
    messages,
    mode,
    taskId,
    noteId,
    attachments,
    pendingQuestion: rawPendingQuestion,
    conversationId,
    priorMessages,
  } = req.body as {
    messages?: ChatMessage[];
    mode?: 'task' | 'general' | 'note';
    taskId?: string;
    noteId?: unknown;
    attachments?: IncomingChatAttachment[];
    pendingQuestion?: unknown;
    /** Chats: the conversation this turn continues (none: a new one) */
    conversationId?: unknown;
    /** Chats: snapshots of what the web showed before the conversation existed */
    priorMessages?: unknown;
  };
  const pendingQuestion = parsePendingQuestion(rawPendingQuestion);

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    sendError(res, req, 400, 'INVALID_MESSAGES', 'errors.ai.messagesRequired');
    return;
  }

  if (mode !== 'task' && mode !== 'general' && mode !== 'note') {
    sendError(res, req, 400, 'INVALID_MODE', 'errors.ai.invalidMode');
    return;
  }

  if (mode === 'task' && !taskId) {
    sendError(res, req, 400, 'TASK_ID_REQUIRED', 'errors.ai.taskIdRequired');
    return;
  }

  if (mode === 'note' && (typeof noteId !== 'string' || !noteId || noteId.length > 64)) {
    sendError(res, req, 400, 'NOTE_ID_REQUIRED', 'errors.ai.noteIdRequired');
    return;
  }

  if (attachments !== undefined && !Array.isArray(attachments)) {
    sendError(res, req, 400, 'INVALID_ATTACHMENTS', 'errors.ai.attachmentsMustBeArray');
    return;
  }

  if (Array.isArray(attachments) && attachments.length > MAX_ATTACHMENTS) {
    sendError(res, req, 400, 'TOO_MANY_ATTACHMENTS', 'errors.ai.tooManyAttachments', {
      max: MAX_ATTACHMENTS,
    });
    return;
  }

  const boundedMessages = boundChatHistory(messages);
  if (boundedMessages.length === 0) {
    sendError(res, req, 400, 'INVALID_MESSAGES', 'errors.ai.messagesNeedTurn');
    return;
  }

  // Grátis: a new conversation takes a slot of the month's limit. Held here,
  // before the attachments are read (paid calls) and before the SSE headers,
  // so a refusal costs nothing and the web gets a plain JSON error. Given
  // back below if the conversation doesn't start.
  const startsConversation = !(await conversationExists(conversationId, userId));
  let hold: UsageHold | null = null;
  if (startsConversation) {
    hold = await reserveQuota(userId, 'conversation');
    if (!hold.check.allowed) {
      res.status(403).json(planLimitBody('conversation', hold.check, req.locale));
      return;
    }
  }

  // Turn any uploaded files into text and fold them into the latest user turn.
  // Done before SSE headers are flushed so failures surface as a JSON error.
  let finalMessages: ChatMessage[] = boundedMessages;
  if (Array.isArray(attachments) && attachments.length > 0) {
    try {
      const attachmentContext = await buildAttachmentContext(attachments, req.locale);
      if (attachmentContext) {
        finalMessages = [...boundedMessages];
        for (let i = finalMessages.length - 1; i >= 0; i--) {
          if (finalMessages[i].role === 'user') {
            finalMessages[i] = {
              ...finalMessages[i],
              content: [finalMessages[i].content, attachmentContext]
                .filter(Boolean)
                .join('\n\n'),
            };
            break;
          }
        }
      }
    } catch (err) {
      console.error('Failed to process chat attachments:', err);
      await hold?.release();
      sendError(res, req, 500, 'ATTACHMENTS_FAILED', 'errors.ai.attachmentsFailed');
      return;
    }
  }

  // Notas: the general agent plus the open note as context. Access is checked
  // here, before the SSE headers, so a bad id is a plain JSON error.
  let noteContext: string | undefined;
  if (mode === 'note') {
    try {
      const access = await getNoteAccess(noteId as string, userId);
      const context = access
        ? await buildNoteChatContext(noteId as string, await getUserTimezone(userId), req.locale)
        : null;
      if (!context) {
        await hold?.release();
        sendError(res, req, 404, 'NOTE_NOT_FOUND', 'errors.notes.notFound');
        return;
      }
      noteContext = context;
    } catch (err) {
      console.error('Failed to load note for chat:', err);
      await hold?.release();
      sendError(res, req, 500, 'INTERNAL', 'errors.internal');
      return;
    }
  }

  // Chats: store the turn (a conversation starts with its first message).
  // The chat works without it, so a failure is only logged.
  let recorder: ChatTurnRecorder | null = null;
  try {
    recorder = await beginChatTurn({
      userId,
      conversationId,
      mode,
      taskId,
      noteId: mode === 'note' ? (noteId as string) : undefined,
      messages,
      priorMessages,
      attachments: toAttachmentNames(attachments),
      locale: req.locale,
    });
  } catch (err) {
    console.error('[chats] failed to record the turn:', err);
  }
  if (hold) {
    if (recorder) await hold.commit([recorder.conversationId]);
    await hold.release();
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const sendSSE = (data: unknown) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  const sendEvent = (event: SSEEvent) => {
    recorder?.record(event);
    sendSSE(event);
  };

  // First, so the web continues this conversation on its next turn.
  if (recorder) {
    sendSSE({ type: 'conversation', id: recorder.conversationId, title: recorder.title });
  }

  // A new conversation gets a short AI title while the agent answers: sent
  // when it lands before the reply ends, else the web reads it on its next
  // refetch. The first message stays the title if the model has nothing.
  if (recorder?.isNew) {
    const { conversationId: id } = recorder;
    void recorder.improveTitle({ userId, email: req.user?.email }).then((title) => {
      if (title && !res.writableEnded) sendSSE({ type: 'conversation', id, title });
    });
  }

  try {
    await streamChat(
      userId,
      userName,
      finalMessages,
      mode === 'note' ? 'general' : mode,
      mode === 'note' ? undefined : taskId,
      sendEvent,
      mode === 'note'
        ? { pendingQuestion, noteContext, locale: req.locale }
        : { pendingQuestion, locale: req.locale },
    );
  } catch (err: any) {
    console.error('AI chat controller error:', err);
    // The raw error stays in the log; the user gets a message in their language.
    sendEvent({ type: 'error', message: t(req.locale, 'errors.internal') });
    sendEvent({ type: 'done' });
  }

  // Before closing the stream: the web refetches the history when it ends.
  await recorder?.finish();
  res.end();
};

/**
 * POST /api/ai/rewrite — editor AI actions on a selection.
 * Body: `{ action: 'grammar' | 'improve' | 'shorten' | 'expand', doc }`, where
 * `doc` is the selection as a TipTap doc. Returns `{ markdown }`.
 */
/** TextRewriteInputError codes (services/textRewriteService.ts) -> messages. */
const REWRITE_ERROR_KEYS: Record<string, TranslationKey> = {
  invalid_doc: 'errors.ai.invalidDoc',
  empty_text: 'errors.ai.emptyText',
  text_too_long: 'errors.ai.textTooLong',
};

export const handleRewrite = async (req: Request, res: Response): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
    return;
  }

  const { action, doc } = (req.body ?? {}) as { action?: unknown; doc?: unknown };
  if (!isTextRewriteAction(action)) {
    sendError(res, req, 400, 'INVALID_ACTION', 'errors.ai.invalidAction');
    return;
  }

  try {
    const markdown = await rewriteSelection(
      action,
      doc,
      { userId, email: req.user?.email },
      req.locale,
    );
    res.json({ markdown });
  } catch (error) {
    if (error instanceof TextRewriteInputError) {
      const key = REWRITE_ERROR_KEYS[error.code] ?? 'errors.validation';
      sendError(res, req, error.status, error.code.toUpperCase(), key);
      return;
    }
    console.error('[ai] text rewrite failed:', error);
    sendError(res, req, 502, 'REWRITE_FAILED', 'errors.ai.rewriteFailed');
  }
};
