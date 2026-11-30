import { useState, useRef, useEffect, useCallback, useLayoutEffect, useMemo } from 'react';
import type { ClipboardEvent, DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { X, PaperPlaneRight, NotePencil, Sparkle, Paperclip, FileText, UploadSimple } from '@phosphor-icons/react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useSubscription } from '../../../../contexts/SubscriptionContext';
import {
  useChatStream,
  ToolCallData,
  ChatAttachment,
  type ChatConversationRef,
  type ChatMessageData,
  type ChatMode,
} from '../../../../hooks/useChatStream';
import {
  MAX_CHAT_ATTACHMENTS,
  PendingAttachment,
  filesToPendingAttachments,
  toChatAttachmentPayload,
} from '../../../../utils/chatAttachments';
import { Button } from '../../../ui';
import { AttachmentViewer } from '../../../ui/AttachmentViewer';
import { resolveChatChoiceArtifact } from '../../../../lib/chatChoicePrompts';
import { choiceOtherPlaceholder } from '../../../../lib/choiceUiInstrumentation';
import { ChatMessage, TASK_ARTIFACT_TOOLS, relatedTaskFromMessage } from './ChatMessage';
import { ChoicePrompt } from './ChoicePrompt';
import { SkillChips } from './SkillChips';
import jarviLogo from '../../../../assets/logo/symbol.svg';
import { isPlaceholderName } from '../../../../lib/userName';
import styles from './AIChatPanel.module.css';

export interface AIChatPanelProps {
  /** `note`: general agent + the note as context (needs `noteId`) */
  mode: ChatMode;
  taskId?: string;
  /** Note the chat is about (note mode only) */
  noteId?: string;
  taskTitle?: string;
  /** The header's close button (`panel` variant) */
  onClose?: () => void;
  /** Called once per new successful tool call, with the tool call data */
  onTaskMutated: (toolCalls: ToolCallData[]) => void;
  /**
   * Pre-populated conversation shown when the panel opens (e.g. after onboarding).
   * If set, `initialMessage` is ignored so we do not send a duplicate turn.
   */
  seededMessages?: ChatMessageData[];
  initialMessage?: string;
  /** Attachments to send alongside the initial message (e.g. from ControlBar) */
  initialAttachments?: ChatAttachment[];
  /** Called when the user clicks a task card artifact inside the chat */
  onTaskCardClick?: (taskId: string) => void;
  /** Called when the user clicks a category card artifact inside the chat */
  onCategoryCardClick?: (categoryName: string) => void;
  /**
   * Called when a message with attachments is sent in task mode, so the parent
   * can persist those files into the task's context (description attachments).
   */
  onAttachToTask?: (attachments: ChatAttachment[]) => void;
  /**
   * Called when a message with attachments is sent in general (or note) mode,
   * so the parent can attach those files to a task the AI creates in the same turn.
   */
  onAttachmentsSent?: (attachments: ChatAttachment[]) => void;
  /** The recorded conversation `seededMessages` come from (Chats history): the chat continues it */
  conversationId?: string;
  /** Each turn's recorded conversation (a new chat's first message creates it) */
  onConversation?: (conversation: ChatConversationRef) => void;
  /**
   * `panel` (default): right sidebar / sheet, with its header. `page`: the
   * Chats page's main card — no header (the page shows the title), messages
   * and input in one centered column.
   */
  variant?: 'panel' | 'page';
}

export function AIChatPanel({
  mode,
  taskId,
  noteId,
  onClose,
  onTaskMutated,
  initialMessage,
  initialAttachments,
  seededMessages,
  onTaskCardClick,
  onCategoryCardClick,
  onAttachToTask,
  onAttachmentsSent,
  conversationId,
  onConversation,
  variant = 'panel',
}: AIChatPanelProps) {
  const { t } = useTranslation(['chat', 'common']);
  const { user } = useAuth();
  const { trialExpired } = useSubscription();
  const { messages, sendMessage, isStreaming, thinkingStatus, reset } = useChatStream(
    mode,
    taskId,
    seededMessages,
    noteId,
    { conversationId, onConversation },
  );
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [viewingAttachment, setViewingAttachment] = useState<PendingAttachment | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dismissedChoiceId, setDismissedChoiceId] = useState<string | null>(null);
  // A seeded follow-up reads from the top; a conversation reopened from the
  // history opens at its latest messages.
  const stickToBottomRef = useRef((seededMessages?.length ?? 0) === 0 || !!conversationId);
  const chatBodyRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initialSentRef = useRef(false);
  // Track already-processed tool results to avoid calling onTaskMutated repeatedly
  // as text tokens stream in after a tool call completes.
  const processedToolResultsRef = useRef(
    new Set(
      (seededMessages ?? []).flatMap((message) =>
        (message.toolCalls ?? []).map((_call: ToolCallData, idx: number) => `${message.id}-${idx}`),
      ),
    ),
  );

  const hasMessages = messages.length > 0;

  /**
   * A task entity renders its artifact only in the message that first touched it.
   * Later turns talk about the same task in text instead of repeating the card,
   * so the chat reads as a conversation and not as a second task list.
   */
  const taskArtifactOwner = useMemo(() => {
    const owner = new Map<string, string>();
    for (const message of messages) {
      for (const call of message.toolCalls ?? []) {
        if (!call.result?.success || !TASK_ARTIFACT_TOOLS.includes(call.toolName)) continue;
        const entityId = String(call.result?.data?.id ?? '');
        if (!entityId || owner.has(entityId)) continue;
        owner.set(entityId, message.id);
      }
    }
    return owner;
  }, [messages]);

  const lastMessage = messages[messages.length - 1];
  const activeChoice = useMemo(() => {
    if (trialExpired || isStreaming || !lastMessage || lastMessage.role !== 'assistant') {
      return null;
    }
    if (dismissedChoiceId === lastMessage.id) return null;
    const artifact = resolveChatChoiceArtifact(lastMessage);
    if (artifact.choices.length < 2) return null;
    return { messageId: lastMessage.id, ...artifact };
  }, [dismissedChoiceId, isStreaming, lastMessage, trialExpired]);

  // The task the question is about. When the last turn touched no task (e.g.
  // the user answered "Esta semana" and the system narrowed the question),
  // fall back to the last task created/updated earlier in the conversation.
  const activeChoiceTask = useMemo(() => {
    if (!activeChoice) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== 'assistant') continue;
      const task = relatedTaskFromMessage(m);
      if (task) return task;
    }
    return null;
  }, [activeChoice, messages]);

  useEffect(() => {
    setDismissedChoiceId(null);
  }, [lastMessage?.id]);

  // Send initialMessage on first mount (e.g. from ControlBar prompt)
  useLayoutEffect(() => {
    if ((seededMessages?.length ?? 0) > 0) {
      initialSentRef.current = true;
      return;
    }
    const hasInitialAttachments = (initialAttachments?.length ?? 0) > 0;
    if ((initialMessage || hasInitialAttachments) && !initialSentRef.current) {
      initialSentRef.current = true;
      // The initial message bypasses handleSend and sendFromUser, so replicate
      // their attachment persistence here — otherwise files sent with the first
      // message (e.g. from the ControlBar) never reach the task the AI creates
      // this turn, and files held from an earlier turn could.
      if (mode === 'task') {
        if (hasInitialAttachments && initialAttachments) onAttachToTask?.(initialAttachments);
      } else {
        onAttachmentsSent?.(initialAttachments ?? []);
      }
      sendMessage(initialMessage ?? '', initialAttachments ?? []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Intentionally runs only on mount

  const scrollToBottom = useCallback(() => {
    if (chatBodyRef.current) {
      chatBodyRef.current.scrollTop = chatBodyRef.current.scrollHeight;
    }
    // Chats page on mobile: the document scrolls, not the chat body
    if (variant === 'page') window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [variant]);

  useEffect(() => {
    if (!stickToBottomRef.current) {
      if (chatBodyRef.current) chatBodyRef.current.scrollTop = 0;
      return;
    }
    scrollToBottom();
  }, [messages, scrollToBottom]);

  const sendFromUser = useCallback(
    (text: string, attachments: ChatAttachment[] = []) => {
      stickToBottomRef.current = true;
      // Outside task mode, hand this turn's files to the parent so they can be
      // attached to a task the AI creates in it. Reported even when empty, so
      // files from an earlier turn (or another chat) never reach that task.
      if (mode !== 'task') onAttachmentsSent?.(attachments);
      return sendMessage(text, attachments);
    },
    [sendMessage, mode, onAttachmentsSent],
  );

  // Fire onTaskMutated exactly once per new successful tool result.
  useEffect(() => {
    const newCalls: ToolCallData[] = [];

    messages.forEach((m) => {
      m.toolCalls?.forEach((tc, idx) => {
        const key = `${m.id}-${idx}`;
        if (tc.result?.success && !processedToolResultsRef.current.has(key)) {
          processedToolResultsRef.current.add(key);
          newCalls.push(tc);
        }
      });
    });

    if (newCalls.length > 0) {
      onTaskMutated(newCalls);
    }
  }, [messages, onTaskMutated]);

  const addFiles = useCallback(async (files: File[]) => {
    if (!files.length || trialExpired) return;
    const prepared = await filesToPendingAttachments(files);
    if (!prepared.length) return;
    setAttachments((prev) => [...prev, ...prepared].slice(0, MAX_CHAT_ATTACHMENTS));
  }, [trialExpired]);

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      void addFiles(Array.from(e.target.files ?? []));
      e.target.value = '';
    },
    [addFiles],
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = Array.from(e.clipboardData.files);
      if (!files.length) return;
      e.preventDefault();
      void addFiles(files);
    },
    [addFiles],
  );

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (trialExpired) return;
    e.preventDefault();
    setIsDragging(true);
  }, [trialExpired]);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    // Ignore leaves that just move onto a child element of the drop zone.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length) void addFiles(files);
    },
    [addFiles],
  );

  const handleSend = useCallback(() => {
    const text = input.trim();
    if ((!text && attachments.length === 0) || isStreaming || trialExpired) return;
    const payload: ChatAttachment[] = toChatAttachmentPayload(attachments);
    setInput('');
    setAttachments([]);
    // In task mode, persist the files into the current task so they live on
    // after the message is sent (and the input chips are cleared). Other modes
    // hand them to the parent in sendFromUser.
    if (mode === 'task' && payload.length > 0) onAttachToTask?.(payload);
    sendFromUser(text, payload);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [input, attachments, isStreaming, trialExpired, sendFromUser, mode, onAttachToTask]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleSkillSelect = (skill: string) => {
    if (trialExpired) return;
    sendFromUser(skill);
  };

  const handleNewConversation = () => {
    reset();
    setInput('');
    setAttachments([]);
    setDismissedChoiceId(null);
  };

  const handleTextareaInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    const el = e.target;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };

  // The WhatsApp placeholder name ('Você') is not a name: greet without one.
  const firstName = isPlaceholderName(user?.name) ? '' : user?.name?.split(' ')[0] || '';

  return (
    <div className={`${styles.panel} ${variant === 'page' ? styles.panelPage : ''}`}>
      {/* Header (the Chats page shows its own title) */}
      {variant === 'panel' && (
        <div className={styles.header}>
          <Sparkle weight="fill" size={20} className={styles.headerIcon} />
          <span className={styles.headerTitle}>
            {hasMessages ? t('panel.headerConversation') : t('common:actions.newConversation')}
          </span>
          <div className={styles.headerActions}>
            {hasMessages && (
              <Button
                variant="secondary"
                icon={NotePencil}
                iconPosition="icon-only"
                aria-label={t('common:actions.newConversation')}
                onClick={handleNewConversation}
              />
            )}
            <Button
              variant="secondary"
              icon={X}
              iconPosition="icon-only"
              aria-label={t('common:actions.close')}
              onClick={onClose}
            />
          </div>
        </div>
      )}

      {/* Chat Body */}
      <div className={styles.chatBody} ref={chatBodyRef}>
        {!hasMessages ? (
          <div className={styles.emptyState}>
            <img src={jarviLogo} alt="" className={styles.emptyLogo} />
            <h3 className={styles.emptyTitle}>
              {firstName ? t('panel.greetingWithName', { name: firstName }) : t('panel.greeting')}
              <br />
              {t('panel.greetingQuestion')}
            </h3>
            <p className={styles.emptySubtitle}>
              {mode === 'note'
                ? t('panel.subtitleNote')
                : t('panel.subtitleIdeas')}
            </p>
            <SkillChips mode={mode} onSelect={handleSkillSelect} />
          </div>
        ) : (
          <div className={styles.messageList}>
            {messages.map((msg, index) => (
              <ChatMessage
                key={msg.id}
                message={msg}
                isStreaming={isStreaming && index === messages.length - 1 && msg.role === 'assistant'}
                thinkingStatus={
                  isStreaming && index === messages.length - 1 && msg.role === 'assistant'
                    ? thinkingStatus
                    : undefined
                }
                taskArtifactOwner={taskArtifactOwner}
                onTaskCardClick={onTaskCardClick}
                onCategoryCardClick={onCategoryCardClick}
                onJourneyResume={
                  index === messages.length - 1 &&
                  msg.role === 'assistant' &&
                  msg.journeyNudge &&
                  !isStreaming &&
                  !trialExpired
                    ? () => sendFromUser(msg.journeyNudge!.resumeLabel)
                    : undefined
                }
              />
            ))}
          </div>
        )}
      </div>

      {/* Input */}
      <div className={styles.inputBar}>
        {attachments.length > 0 && (
          <div className={styles.attachmentBar}>
            {attachments.map((a) => (
              <div key={a.id} className={styles.attachmentChip} title={a.name}>
                <button
                  type="button"
                  className={styles.attachmentChipPreview}
                  onClick={() => setViewingAttachment(a)}
                  aria-label={t('panel.previewAttachment', { name: a.name })}
                >
                  <FileText size={14} weight="fill" className={styles.attachmentChipIcon} />
                  <span className={styles.attachmentChipName}>{a.name}</span>
                </button>
                <button
                  type="button"
                  className={styles.attachmentRemove}
                  onClick={() => handleRemoveAttachment(a.id)}
                  aria-label={t('panel.removeAttachment', { name: a.name })}
                >
                  <X size={12} weight="bold" />
                </button>
              </div>
            ))}
          </div>
        )}
        {activeChoice ? (
          <ChoicePrompt
            question={activeChoice.question}
            choices={activeChoice.choices}
            field={activeChoice.field}
            taskTitle={activeChoiceTask?.title}
            onTaskClick={
              activeChoiceTask?.id && onTaskCardClick
                ? () => onTaskCardClick(activeChoiceTask.id)
                : undefined
            }
            disabled={isStreaming || trialExpired}
            onSelect={(text) => {
              setInput('');
              if (textareaRef.current) textareaRef.current.style.height = 'auto';
              sendFromUser(text);
            }}
            onDismiss={() => setDismissedChoiceId(activeChoice.messageId)}
          >
            <div className={styles.choiceArtifactComposer}>
              <textarea
                ref={textareaRef}
                className={styles.choiceArtifactInput}
                placeholder={choiceOtherPlaceholder(activeChoice.field)}
                value={input}
                onChange={handleTextareaInput}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                rows={1}
                disabled={isStreaming || trialExpired}
              />
              <button
                className={styles.sendButton}
                onClick={handleSend}
                disabled={(!input.trim() && attachments.length === 0) || isStreaming || trialExpired}
                aria-label={t('common:actions.send')}
              >
                <PaperPlaneRight size={20} weight="fill" />
              </button>
            </div>
          </ChoicePrompt>
        ) : (
          <div
            className={`${styles.inputWrapper} ${isDragging ? styles.inputWrapperDragging : ''}`}
            data-theme="dark"
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {isDragging && (
              <div className={styles.dropOverlay}>
                <UploadSimple size={20} weight="bold" />
                <span>{t('panel.dropToAttach')}</span>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className={styles.hiddenFileInput}
              onChange={handleFileInputChange}
            />
            <div className={styles.inputRow}>
              <textarea
                ref={textareaRef}
                className={styles.inputField}
                placeholder={t('composer.placeholder')}
                value={input}
                onChange={handleTextareaInput}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                rows={1}
                disabled={isStreaming || trialExpired}
              />
              <div className={styles.inputActions}>
                <button
                  type="button"
                  className={styles.attachButton}
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isStreaming || trialExpired || attachments.length >= MAX_CHAT_ATTACHMENTS}
                  aria-label={t('panel.attachFile')}
                >
                  <Paperclip size={20} />
                </button>
                <button
                  className={styles.sendButton}
                  onClick={handleSend}
                  disabled={(!input.trim() && attachments.length === 0) || isStreaming || trialExpired}
                  aria-label={t('common:actions.send')}
                >
                  <PaperPlaneRight size={20} weight="fill" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {viewingAttachment && (
        <AttachmentViewer
          attachment={{
            id: viewingAttachment.id,
            name: viewingAttachment.name,
            mimeType: viewingAttachment.mimeType,
            previewUrl: `data:${viewingAttachment.mimeType};base64,${viewingAttachment.data}`,
          }}
          onClose={() => setViewingAttachment(null)}
          onRemove={() => handleRemoveAttachment(viewingAttachment.id)}
        />
      )}
    </div>
  );
}
