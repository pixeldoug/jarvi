/**
 * Onboarding answer options. Only ids and catalog keys live here; the visible
 * label is resolved with `t()` at render time (onboarding namespace), so
 * switching the language re-renders it. `value` is what the backend stores.
 */

export type TrackingOptionKey =
  | 'mobileNotes'
  | 'paperNotebook'
  | 'selfWhatsapp'
  | 'agendaCalendar'
  | 'spreadsheets'
  | 'productivityApps'
  | 'memoryOnly'
  | 'noSystem'
  | 'other';

export type PainOptionKey =
  | 'forgetFastCapture'
  | 'hardPrioritization'
  | 'overwhelmedManyTasks'
  | 'procrastinateImportant'
  | 'dontKnowStart'
  | 'other';

export type OnboardingOptionLabelKey =
  | `options.tracking.${TrackingOptionKey}`
  | `options.pain.${PainOptionKey}`;

export interface OnboardingOption {
  value: string;
  labelKey: OnboardingOptionLabelKey;
}

export const TRACKING_METHOD_OPTIONS: readonly OnboardingOption[] = [
  { value: 'mobile-notes', labelKey: 'options.tracking.mobileNotes' },
  { value: 'paper-notebook', labelKey: 'options.tracking.paperNotebook' },
  { value: 'self-whatsapp', labelKey: 'options.tracking.selfWhatsapp' },
  { value: 'agenda-calendar', labelKey: 'options.tracking.agendaCalendar' },
  { value: 'spreadsheets', labelKey: 'options.tracking.spreadsheets' },
  { value: 'productivity-apps', labelKey: 'options.tracking.productivityApps' },
  { value: 'memory-only', labelKey: 'options.tracking.memoryOnly' },
  { value: 'no-system', labelKey: 'options.tracking.noSystem' },
  { value: 'other', labelKey: 'options.tracking.other' },
];

export const PAIN_POINT_OPTIONS: readonly OnboardingOption[] = [
  { value: 'forget-fast-capture', labelKey: 'options.pain.forgetFastCapture' },
  { value: 'hard-prioritization', labelKey: 'options.pain.hardPrioritization' },
  { value: 'overwhelmed-many-tasks', labelKey: 'options.pain.overwhelmedManyTasks' },
  { value: 'procrastinate-important', labelKey: 'options.pain.procrastinateImportant' },
  { value: 'dont-know-start', labelKey: 'options.pain.dontKnowStart' },
  { value: 'other', labelKey: 'options.pain.other' },
];

/**
 * Labels of the selected options in the current language (`translate` is the
 * onboarding-namespace `t`), plus the free "other" text as typed.
 */
export function getLabelsFromSelection(
  options: readonly OnboardingOption[],
  selected: string[],
  otherText: string,
  translate: (key: OnboardingOptionLabelKey) => string,
): string[] {
  const labels = options
    .filter((o) => selected.includes(o.value) && o.value !== 'other')
    .map((o) => translate(o.labelKey));
  if (selected.includes('other') && otherText.trim()) labels.push(otherText.trim());
  return labels;
}

export type FirstTaskTopicId = 'health' | 'money' | 'home' | 'documents' | 'people';

/**
 * Idea topics for the first-tasks step. Examples are per-language content in
 * `ideas.topics.<id>.examples.*` (en-US uses US equivalents, not literal
 * translations of Brazil-only chores).
 */
export const FIRST_TASK_TOPICS = [
  {
    id: 'health',
    titleKey: 'ideas.topics.health.title',
    exampleKeys: [
      'ideas.topics.health.examples.checkup',
      'ideas.topics.health.examples.dentist',
      'ideas.topics.health.examples.eyeDoctor',
      'ideas.topics.health.examples.vaccines',
    ],
  },
  {
    id: 'money',
    titleKey: 'ideas.topics.money.title',
    exampleKeys: [
      'ideas.topics.money.examples.creditCard',
      'ideas.topics.money.examples.emergencyFund',
      'ideas.topics.money.examples.subscriptions',
      'ideas.topics.money.examples.monthlySpending',
    ],
  },
  {
    id: 'home',
    titleKey: 'ideas.topics.home.title',
    exampleKeys: [
      'ideas.topics.home.examples.airConditioner',
      'ideas.topics.home.examples.household',
      'ideas.topics.home.examples.internet',
      'ideas.topics.home.examples.waterFilter',
    ],
  },
  {
    id: 'documents',
    titleKey: 'ideas.topics.documents.title',
    exampleKeys: [
      'ideas.topics.documents.examples.driversLicense',
      'ideas.topics.documents.examples.passport',
      'ideas.topics.documents.examples.vehicle',
      'ideas.topics.documents.examples.taxes',
    ],
  },
  {
    id: 'people',
    titleKey: 'ideas.topics.people.title',
    exampleKeys: [
      'ideas.topics.people.examples.callRelative',
      'ideas.topics.people.examples.lunch',
      'ideas.topics.people.examples.birthday',
      'ideas.topics.people.examples.message',
    ],
  },
] as const satisfies ReadonlyArray<{
  id: FirstTaskTopicId;
  titleKey: `ideas.topics.${FirstTaskTopicId}.title`;
  exampleKeys: readonly `ideas.topics.${FirstTaskTopicId}.examples.${string}`[];
}>;

export type FirstTaskTopic = (typeof FIRST_TASK_TOPICS)[number];
