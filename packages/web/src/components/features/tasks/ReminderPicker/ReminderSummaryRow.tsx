/**
 * Configured reminder — Figma filled row (node 40001738:13842)
 */

import { Bell, Trash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { TaskReminderDraft } from '@jarvi/shared';
import { formatChannelLabel, formatReminderLabel } from '../../../../lib/reminders';
import styles from './ReminderPicker.module.css';

export interface ReminderSummaryRowProps {
  reminder: Exclude<TaskReminderDraft, { type: 'unset' }>;
  onRemove: () => void;
}

export function ReminderSummaryRow({ reminder, onRemove }: ReminderSummaryRowProps) {
  // Subscribes to language changes; the labels below come from lib/reminders.
  const { t } = useTranslation('dates');
  const label = formatReminderLabel(reminder);

  return (
    <div className={styles.summaryCard}>
      <div className={styles.summaryContent}>
        <Bell size={16} weight="regular" className={styles.summaryIcon} aria-hidden />
        <div className={styles.summaryText}>
          <span className={styles.summaryLabel}>{label}</span>
          <span className={styles.summaryChannel}>{formatChannelLabel(reminder.channel)}</span>
        </div>
      </div>
      <button
        type="button"
        className={styles.summaryDeleteButton}
        onClick={onRemove}
        aria-label={t('reminders.removeAria', { label })}
      >
        <Trash size={20} weight="regular" />
      </button>
    </div>
  );
}
