import type { ChatChoiceField, ChatMessageData, ToolCallData } from '../hooks/useChatStream';
import { i18n } from '../i18n';

const ONBOARDING_CHAT_STORAGE_KEY = 'jarvi_onboarding_chat';
const ONBOARDING_CHAT_CONSUMED_KEY = 'jarvi_onboarding_chat_consumed';

export interface OnboardingCreatedTask {
  id: string;
  title: string;
  dueDate: string | null;
  time: string | null;
}

export interface OnboardingFollowUpSeed {
  ack: string;
  question: string;
  choices: string[];
  taskTitle?: string;
  /** Task + field the question is about (same shape the chat's `choices` event carries). */
  taskId?: string;
  field?: ChatChoiceField;
  /** Nothing to ask: `question` is already the closing text of the journey. */
  settled?: boolean;
}

function toChoiceField(value: unknown): ChatChoiceField | undefined {
  return value === 'due_date' || value === 'time' || value === 'reminders' ? value : undefined;
}

export interface OnboardingChatSeed {
  userId: string;
  userText: string;
  followUpMessage: string;
  followUp?: OnboardingFollowUpSeed;
  createdTasks: OnboardingCreatedTask[];
  firstName?: string;
}

export function clearOnboardingChatSeed(): void {
  sessionStorage.removeItem(ONBOARDING_CHAT_STORAGE_KEY);
  sessionStorage.removeItem(ONBOARDING_CHAT_CONSUMED_KEY);
}

export function storeOnboardingChatSeed(seed: OnboardingChatSeed): void {
  sessionStorage.removeItem(ONBOARDING_CHAT_CONSUMED_KEY);
  sessionStorage.setItem(ONBOARDING_CHAT_STORAGE_KEY, JSON.stringify(seed));
}

function isFollowUpSeed(value: unknown): value is OnboardingFollowUpSeed {
  if (!value || typeof value !== 'object') return false;
  const followUp = value as OnboardingFollowUpSeed;
  return (
    typeof followUp.ack === 'string' &&
    followUp.ack.trim().length > 0 &&
    typeof followUp.question === 'string' &&
    followUp.question.trim().length > 0
  );
}

function isValidSeed(value: unknown, userId: string): value is OnboardingChatSeed {
  if (!value || typeof value !== 'object') return false;
  const seed = value as OnboardingChatSeed;
  if (!userId || seed.userId !== userId || !Array.isArray(seed.createdTasks)) return false;
  const hasFollowUpText =
    typeof seed.followUpMessage === 'string' && seed.followUpMessage.trim().length > 0;
  return hasFollowUpText || isFollowUpSeed(seed.followUp);
}

function readStoredSeed(userId: string): OnboardingChatSeed | null {
  const raw = sessionStorage.getItem(ONBOARDING_CHAT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const seed: unknown = JSON.parse(raw);
    if (isValidSeed(seed, userId)) return seed;
  } catch {
    // Drop corrupt, legacy or other-account data. Rebuild from the authenticated API.
  }
  sessionStorage.removeItem(ONBOARDING_CHAT_STORAGE_KEY);
  return null;
}

export function hasOnboardingChatSeedOrConsumed(userId: string): boolean {
  return !!readStoredSeed(userId) || sessionStorage.getItem(ONBOARDING_CHAT_CONSUMED_KEY) === userId;
}

export function consumeOnboardingChatSeed(userId: string, locationState?: unknown): OnboardingChatSeed | null {
  if (sessionStorage.getItem(ONBOARDING_CHAT_CONSUMED_KEY) === userId) return null;
  const fromNav = (locationState as { onboardingChat?: unknown } | null)?.onboardingChat;
  const seed = readStoredSeed(userId) ?? fromNav;
  if (!isValidSeed(seed, userId)) return null;
  sessionStorage.removeItem(ONBOARDING_CHAT_STORAGE_KEY);
  sessionStorage.setItem(ONBOARDING_CHAT_CONSUMED_KEY, userId);
  return seed;
}

// Texts are resolved when the chat is built (current UI language), never at
// module load.
function readyAck(): string {
  return i18n.t('onboarding:chatSeed.readyAck');
}

function welcomeLine(firstName?: string): string {
  const name = firstName?.trim();
  return name
    ? i18n.t('onboarding:chatSeed.welcomeName', { name })
    : i18n.t('onboarding:chatSeed.welcome');
}

/**
 * True when the backend ack already greets the user (in either language), so
 * the client does not greet twice.
 */
const BACKEND_GREETING = /bem-vind|\bwelcome\b/i;

export function onboardingGreeting(firstName?: string): string {
  return `${welcomeLine(firstName)}\n\n${readyAck()}`;
}

function composeOpeningAck(seed: OnboardingChatSeed, followUp: OnboardingFollowUpSeed): string {
  const ack = followUp.ack.trim();
  if (BACKEND_GREETING.test(ack)) return ack;
  const welcome = welcomeLine(seed.firstName);
  return ack ? `${welcome}\n\n${ack}` : welcome;
}

function resolveFollowUp(seed: OnboardingChatSeed): OnboardingFollowUpSeed {
  if (isFollowUpSeed(seed.followUp)) {
    return {
      ack: seed.followUp.ack.trim(),
      question: seed.followUp.question.trim(),
      choices: (seed.followUp.choices ?? []).map((item) => item.trim()).filter(Boolean).slice(0, 5),
      taskTitle: seed.followUp.taskTitle?.trim() || undefined,
      taskId: seed.followUp.taskId?.trim() || undefined,
      field: toChoiceField(seed.followUp.field),
      settled: Boolean(seed.followUp.settled),
    };
  }

  return {
    ack: readyAck(),
    question: seed.followUpMessage.trim(),
    choices: [],
    taskTitle: undefined,
  };
}

export function buildOnboardingChatMessages(seed: OnboardingChatSeed): ChatMessageData[] {
  const followUp = resolveFollowUp(seed);
  const focusedTitle = followUp.taskTitle?.trim().toLowerCase();
  const focused = followUp.taskId
    ? seed.createdTasks.filter((task) => task.id === followUp.taskId)
    : focusedTitle
      ? seed.createdTasks.filter((task) => task.title.trim().toLowerCase() === focusedTitle)
      : [];
  const tasksForArtifact = (focused.length > 0 ? focused : seed.createdTasks).slice(0, 1);
  const toolCalls: ToolCallData[] = tasksForArtifact.map((task) => ({
    toolName: 'create_task',
    toolArgs: {
      title: task.title,
      due_date: task.dueDate,
      time: task.time,
    },
    result: {
      success: true,
      data: {
        id: task.id,
        title: task.title,
        due_date: task.dueDate,
        time: task.time,
      },
    },
  }));

  // With choices the question becomes the choice prompt title, so it must not
  // also be repeated as trailing text.
  const hasChoices = followUp.choices.length > 0;

  return [
    {
      id: 'onboarding-first-tasks',
      role: 'assistant',
      content: composeOpeningAck(seed, followUp),
      contentAfter: hasChoices ? undefined : followUp.question,
      toolCalls,
      choicePromptTitle: hasChoices ? followUp.question : undefined,
      choicePrompts: followUp.choices,
      // Echoed back with the first reply so the backend resolves it directly.
      choiceTaskId: hasChoices ? followUp.taskId : undefined,
      choiceField: hasChoices ? followUp.field : undefined,
    },
  ];
}
