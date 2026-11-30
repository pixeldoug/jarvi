/**
 * The one place that names a task priority on screen
 * (taskDetails:priority.labels). Stored values stay 'low' | 'medium' | 'high';
 * 'urgent' only shows up in AI suggestions (pending tasks).
 *
 * Call it while rendering, from a component that uses
 * `useTranslation('taskDetails')`, so it re-renders when the language changes.
 */

import { i18n } from '../../../../i18n';

export type PriorityLabelId = 'high' | 'medium' | 'low' | 'urgent';

const PRIORITY_LABEL_IDS: readonly PriorityLabelId[] = ['high', 'medium', 'low', 'urgent'];

export function isPriorityLabelId(value: unknown): value is PriorityLabelId {
  return typeof value === 'string' && (PRIORITY_LABEL_IDS as readonly string[]).includes(value);
}

/**
 * 'high' → "Urgente" / "Urgent". An unknown value comes back as it is; null,
 * undefined or '' return ''.
 */
export function getPriorityLabel(priority: string | null | undefined): string {
  if (!priority) return '';
  if (!isPriorityLabelId(priority)) return priority;
  return i18n.t(`taskDetails:priority.labels.${priority}`);
}
