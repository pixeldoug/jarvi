import type { ChatChoiceField, ChatMessageData } from '../hooks/useChatStream';
import { i18n } from '../i18n';

/**
 * Chip labels come from the backend in the user's language, so each regex
 * matches the pt-BR and the en-US wording ("Escolher data" / "Pick a date",
 * "Ainda não sei" / "Not sure yet", "Sem horário" / "No set time").
 */
const PICK_DATE_RE = /escolher(\s+uma)?\s+data|(?:pick|choose)(\s+a)?\s+(?:date|day)/i;
const PICK_TIME_RE = /escolher(\s+um)?\s+hor[aá]rio|(?:pick|choose)(\s+a)?\s+time/i;
const DONT_KNOW_RE = /ainda\s+n[aã]o\s+sei|not\s+sure(\s+yet)?|(?:i\s+)?don['’]?t\s+know(\s+yet)?/i;
const NO_TIME_RE = /sem\s+hor[aá]rio|no\s+(?:set\s+|specific\s+)?time|any\s*time/i;

export function isPickDateChoice(label: string): boolean {
  return PICK_DATE_RE.test(label.trim());
}

export function isPickTimeChoice(label: string): boolean {
  return PICK_TIME_RE.test(label.trim());
}

/** Composer placeholder while the artifact is open, matching the field asked. */
export function choiceOtherPlaceholder(field?: ChatChoiceField): string {
  if (field === 'time') return i18n.t('chat:composer.otherTime');
  if (field === 'reminders') return i18n.t('chat:composer.otherReminder');
  return i18n.t('chat:composer.otherDate');
}

/**
 * Chips to render for a question. The picker chip ("Escolher data" /
 * "Escolher horário", in the UI language) is the web's, not the backend's: it goes right before
 * the opt-out chip ("Ainda não sei" / "Sem horário") when there is one. The
 * reminder question has no picker — its chips are the whole answer set.
 */
export function choiceChipsForPrompt(choices: string[], field?: ChatChoiceField): string[] {
  const chips = choices.map((choice) => choice.trim()).filter(Boolean);
  if (field === 'reminders') return chips;
  const isTime = field === 'time';
  const isPicker = isTime ? isPickTimeChoice : isPickDateChoice;
  if (chips.some(isPicker)) return chips;
  const optOutRe = isTime ? NO_TIME_RE : DONT_KNOW_RE;
  const pickerLabel = i18n.t(isTime ? 'chat:choice.chooseTime' : 'chat:choice.chooseDate');
  const insertAt = chips.findIndex((choice) => optOutRe.test(choice));
  if (insertAt >= 0) {
    chips.splice(insertAt, 0, pickerLabel);
  } else {
    chips.push(pickerLabel);
  }
  return chips;
}

/** `?choicePreview=1` → prazo artifact; `?choicePreview=time` → horário artifact. */
export function isChoicePreviewRequested(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false;
  const value = new URLSearchParams(window.location.search).get('choicePreview');
  return value === '1' || value === 'time';
}

/** Dev fixtures (`?choicePreview`), in the UI language. */
export function buildChoicePreviewMessages(): ChatMessageData[] {
  const t = i18n.t.bind(i18n);
  const taskTitle = t('chat:preview.taskTitle');
  const wantsTime =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('choicePreview') === 'time';
  if (wantsTime) {
    return [
      {
        id: 'choice-preview-user',
        role: 'user',
        content: t('chat:preview.userTimeMessage'),
      },
      {
        // Mirrors production: the person answered the date question, the
        // backend confirmed the update and asked the time (`field: time`).
        id: 'choice-preview-assistant',
        role: 'assistant',
        content: t('chat:preview.updatedReply'),
        toolCalls: [
          {
            toolName: 'update_task',
            toolArgs: { task_id: 'choice-preview-task', due_date: '2026-09-08' },
            result: {
              success: true,
              data: { id: 'choice-preview-task', title: taskTitle },
            },
          },
        ],
        choicePromptTitle: t('chat:preview.timeQuestion'),
        choicePrompts: [
          t('chat:preview.timeChoices.morning'),
          t('chat:preview.timeChoices.afternoon'),
          t('chat:preview.timeChoices.evening'),
          t('chat:preview.timeChoices.noTime'),
        ],
        choiceTaskId: 'choice-preview-task',
        choiceField: 'time',
      },
    ];
  }
  return [
    {
      id: 'choice-preview-user',
      role: 'user',
      content: t('chat:preview.userDateMessage'),
    },
    {
      // Mirrors production: the backend confirms with a task reference and
      // asks the prazo question itself (`choices` SSE event → choicePrompts).
      id: 'choice-preview-assistant',
      role: 'assistant',
      content: t('chat:preview.createdReply', { taskRef: `{{task:choice-preview-task|${taskTitle}}}` }),
      toolCalls: [
        {
          toolName: 'create_task',
          toolArgs: { title: taskTitle },
          result: {
            success: true,
            data: {
              id: 'choice-preview-task',
              title: taskTitle,
            },
          },
        },
      ],
      choicePromptTitle: t('chat:preview.dateQuestion'),
      choicePrompts: [
        t('chat:preview.dateChoices.today'),
        t('chat:preview.dateChoices.tomorrow'),
        t('chat:preview.dateChoices.thisWeek'),
        t('chat:preview.dateChoices.notSure'),
      ],
      choiceTaskId: 'choice-preview-task',
    },
  ];
}
