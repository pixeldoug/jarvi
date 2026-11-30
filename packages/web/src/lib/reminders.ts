import type {
  RelativeReminderOffset,
  ReminderChannel,
  TaskReminder,
  TaskReminderDraft,
} from '@jarvi/shared';
import { formatDate, formatRelativeDay, formatTime, i18n, weekdayNames } from '../i18n';

/**
 * Reminder helpers. Every label is produced in the UI language when it is
 * read (text in `src/locales/<locale>/dates.json`).
 */

export interface RelativeReminderPreset {
  id: string;
  /** Read in the current UI language each time it is accessed. */
  readonly label: string;
  offset: RelativeReminderOffset;
}

function presetLabel(offset: RelativeReminderOffset): string {
  if (offset.amount === 0) return i18n.t('dates:reminders.presets.atTime');
  if (offset.unit === 'minutes') {
    return i18n.t('dates:reminders.presets.minutesBefore', { minutes: offset.amount });
  }
  if (offset.unit === 'hours') {
    return i18n.t('dates:reminders.presets.hoursBefore', { count: offset.amount });
  }
  return i18n.t('dates:reminders.presets.daysBefore', { count: offset.amount });
}

function relativePreset(id: string, offset: RelativeReminderOffset): RelativeReminderPreset {
  return {
    id,
    offset,
    get label() {
      return presetLabel(offset);
    },
  };
}

export const RELATIVE_REMINDER_PRESETS: RelativeReminderPreset[] = [
  relativePreset('at-time', { amount: 0, unit: 'minutes', direction: 'before' }),
  relativePreset('5m-before', { amount: 5, unit: 'minutes', direction: 'before' }),
  relativePreset('15m-before', { amount: 15, unit: 'minutes', direction: 'before' }),
  relativePreset('30m-before', { amount: 30, unit: 'minutes', direction: 'before' }),
  relativePreset('1h-before', { amount: 1, unit: 'hours', direction: 'before' }),
  relativePreset('2h-before', { amount: 2, unit: 'hours', direction: 'before' }),
  relativePreset('1d-before', { amount: 1, unit: 'days', direction: 'before' }),
];

export function getWhenDropdownPresets(canUseRelative: boolean): RelativeReminderPreset[] {
  if (!canUseRelative) return [];
  return RELATIVE_REMINDER_PRESETS;
}

function formatOffsetLabel(offset: RelativeReminderOffset): string {
  if (offset.amount === 0) return i18n.t('dates:reminders.presets.atTime');

  const count = offset.amount;
  const before = offset.direction === 'before';
  if (offset.unit === 'minutes') {
    return before
      ? i18n.t('dates:reminders.offset.minutesBefore', { count })
      : i18n.t('dates:reminders.offset.minutesAfter', { count });
  }
  if (offset.unit === 'hours') {
    return before
      ? i18n.t('dates:reminders.offset.hoursBefore', { count })
      : i18n.t('dates:reminders.offset.hoursAfter', { count });
  }
  return before
    ? i18n.t('dates:reminders.offset.daysBefore', { count })
    : i18n.t('dates:reminders.offset.daysAfter', { count });
}

/** A stored time ("14:00") in the UI language (pt "14:00", en "2:00 PM"). */
function displayClockTime(time: string): string {
  return formatTime(time, 'clock') || time;
}

function formatHoursMinutes(timePart: string): string {
  const clean = timePart.replace(/Z$/i, '').split('.')[0];
  const [hours = '00', minutes = '00'] = clean.split(':');
  return `${hours.padStart(2, '0')}:${minutes.padStart(2, '0')}`;
}

function formatDateAtTime(date: Date, time: string): string {
  return i18n.t('common:time.dateAtTime', {
    date: formatDate(date, 'dayMonth'),
    time: displayClockTime(time),
  });
}

function formatAbsoluteDateTime(isoLocal: string): string {
  const hasTimezone = /Z$/i.test(isoLocal) || /[+-]\d{2}:\d{2}$/.test(isoLocal);
  if (hasTimezone) {
    const parsed = new Date(isoLocal);
    if (!Number.isNaN(parsed.getTime())) {
      const hours = String(parsed.getHours()).padStart(2, '0');
      const minutes = String(parsed.getMinutes()).padStart(2, '0');
      return formatDateAtTime(parsed, `${hours}:${minutes}`);
    }
  }

  const [datePart, timePart] = isoLocal.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const date = new Date(year, month - 1, day);

  if (timePart) {
    return formatDateAtTime(date, formatHoursMinutes(timePart));
  }

  return formatDate(date, 'dayMonthYear');
}

function formatRecurringLabel(reminder: Extract<TaskReminderDraft, { type: 'recurring' }>): string {
  const time = displayClockTime(reminder.time);
  if (reminder.frequency === 'daily') {
    return i18n.t('dates:reminders.recurring.daily', { time });
  }

  if (reminder.weekday === undefined) {
    return i18n.t('dates:reminders.recurring.everyWeek', { time });
  }

  const weekday = weekdayNames('full', 0)[reminder.weekday];
  // pt: "Todo domingo / sábado" (masculine) vs "Toda segunda-feira".
  const masculine = reminder.weekday === 0 || reminder.weekday === 6;
  return masculine
    ? i18n.t('dates:reminders.recurring.weeklyMasculine', { weekday, time })
    : i18n.t('dates:reminders.recurring.weekly', { weekday, time });
}

/** Channels shown in the destination picker (Figma dropdown order). */
export const REMINDER_CHANNEL_OPTIONS: ReminderChannel[] = ['call', 'whatsapp'];

export function formatChannelLabel(channel: ReminderChannel): string {
  return i18n.t(`dates:reminders.channels.${channel}`);
}

export function formatChannelOptionLabel(channel: ReminderChannel): string {
  return formatChannelLabel(channel);
}

/** pt "Hoje" / "Amanhã" / "7 Nov 2026", en "Today" / "Tomorrow" / "Nov 7, 2026". */
export function formatCustomDateLabel(date: Date): string {
  return formatRelativeDay(date, { fallback: 'dayMonthYear' });
}

export function dateToIsoDateString(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function formatReminderLabel(reminder: TaskReminderDraft): string {
  if (reminder.type === 'unset') return i18n.t('dates:reminders.set');

  if (reminder.type === 'relative') {
    const preset = RELATIVE_REMINDER_PRESETS.find(
      (p) =>
        p.offset.amount === reminder.offset.amount &&
        p.offset.unit === reminder.offset.unit &&
        p.offset.direction === reminder.offset.direction,
    );
    return preset?.label ?? formatOffsetLabel(reminder.offset);
  }

  if (reminder.type === 'recurring') {
    return formatRecurringLabel(reminder);
  }

  return formatAbsoluteDateTime(reminder.scheduledAt);
}

export function formatRemindersChipLabel(reminders: TaskReminderDraft[]): string {
  const configured = reminders.filter(isConfiguredReminder);
  if (configured.length === 0) return i18n.t('dates:reminders.title');
  if (configured.length === 1) return formatReminderLabel(configured[0]);
  return i18n.t('dates:reminders.chipCount', { count: configured.length });
}

export function createReminderId(): string {
  return `reminder-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createDefaultReminderDraft(): TaskReminderDraft {
  return {
    id: createReminderId(),
    channel: 'whatsapp',
    type: 'unset',
  };
}

/** @deprecated Use createDefaultReminderDraft */
export function createEmptyReminderCard(): TaskReminderDraft {
  return createDefaultReminderDraft();
}

export function isConfiguredReminder(
  reminder: TaskReminderDraft,
): reminder is Exclude<TaskReminderDraft, { type: 'unset' }> {
  return reminder.type !== 'unset';
}

export type ConfiguredReminder = Exclude<TaskReminderDraft, { type: 'unset' }>;

export function areRemindersEqual(a: ConfiguredReminder, b: ConfiguredReminder): boolean {
  if (a.channel !== b.channel || a.type !== b.type) return false;

  if (a.type === 'relative' && b.type === 'relative') {
    return (
      a.offset.amount === b.offset.amount &&
      a.offset.unit === b.offset.unit &&
      a.offset.direction === b.offset.direction
    );
  }

  if (a.type === 'absolute' && b.type === 'absolute') {
    return a.scheduledAt === b.scheduledAt;
  }

  if (a.type === 'recurring' && b.type === 'recurring') {
    return (
      a.frequency === b.frequency &&
      a.time === b.time &&
      a.weekday === b.weekday
    );
  }

  return false;
}

export function hasDuplicateReminder(
  reminders: ConfiguredReminder[],
  candidate: ConfiguredReminder,
): boolean {
  return reminders.some((reminder) => areRemindersEqual(reminder, candidate));
}

/** Relative reminders need a task due time as reference (date alone is not enough). */
export function taskHasSchedule(_dueDate: Date | null | undefined, dueTime?: string): boolean {
  return Boolean(dueTime?.trim());
}

export function taskReminderToDraft(reminder: TaskReminder): ConfiguredReminder {
  const base = { id: reminder.id, channel: reminder.channel };

  if (reminder.schedule.type === 'relative') {
    return { ...base, type: 'relative', offset: reminder.schedule.offset };
  }

  if (reminder.schedule.type === 'absolute') {
    return { ...base, type: 'absolute', scheduledAt: reminder.schedule.scheduledAt };
  }

  return {
    ...base,
    type: 'recurring',
    time: reminder.schedule.time,
    frequency: reminder.schedule.frequency,
    weekday: reminder.schedule.weekday,
  };
}

export function configuredReminderToApiPayload(reminder: ConfiguredReminder): Record<string, unknown> {
  if (reminder.type === 'relative') {
    return {
      id: reminder.id,
      channel: reminder.channel,
      type: 'relative',
      offset: reminder.offset,
    };
  }

  if (reminder.type === 'absolute') {
    return {
      id: reminder.id,
      channel: reminder.channel,
      type: 'absolute',
      scheduledAt: reminder.scheduledAt,
    };
  }

  return {
    id: reminder.id,
    channel: reminder.channel,
    type: 'recurring',
    time: reminder.time,
    frequency: reminder.frequency,
    weekday: reminder.weekday,
  };
}
