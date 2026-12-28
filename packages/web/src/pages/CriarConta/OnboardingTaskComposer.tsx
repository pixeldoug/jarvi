import { useLayoutEffect, useRef, useState } from 'react';
import { Calendar, Trash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { Locale } from '@jarvi/shared';
import { isComposing } from '../../lib/keyboard';
import { Card, Chip } from '../../components/ui';
import { TaskCheckbox, TaskDatePicker } from '../../components/features/tasks';
import { parseDateString } from '../../lib/utils';
import { formatDate, formatTime, i18n, useLocale } from '../../i18n';
import styles from './OnboardingTaskComposer.module.css';

export interface OnboardingDraftTask {
  id: string;
  title: string;
  dueDate: string | null;
  time: string | null;
}

interface OnboardingTaskComposerProps {
  /** The last row is editable immediately. Enter only adds the next row. */
  tasks: OnboardingDraftTask[];
  invalid?: boolean;
  onChange: (tasks: OnboardingDraftTask[]) => void;
  /** Full task row (checkbox + date) or a simple idea input */
  mode?: 'task' | 'idea';
}

function toDateKey(date: Date | null): string | null {
  if (!date) return null;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function createDraftTask(
  title = '',
  dueDate: string | null = null,
  time: string | null = null,
): OnboardingDraftTask {
  return {
    id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    dueDate,
    time,
  };
}

/**
 * "7 Jan, 09:00" / "Jan 7, 9:00 AM" (or just the day) in `locale`, default the
 * current UI language. Null when there is no valid date.
 */
export function formatDraftDate(
  dueDate: string | null,
  time: string | null,
  locale?: Locale,
): string | null {
  if (!dueDate) return null;
  const date = formatDate(dueDate, 'dayMonth', locale);
  if (!date) return null;
  const clock = time?.trim() ? formatTime(time, 'clock', locale) : '';
  return clock ? i18n.t('common:time.dateWithTime', { date, time: clock, lng: locale }) : date;
}

/**
 * Plain-text list of the drafts, sent to the backend as `firstTasksText`. Dates
 * are written in the user's current language, like the rest of the onboarding
 * text the AI reads.
 */
export function serializeDraftTasks(tasks: OnboardingDraftTask[], locale?: Locale): string {
  return tasks
    .map((task) => {
      const title = task.title.trim();
      if (!title) return '';
      const dateLabel = formatDraftDate(task.dueDate, task.time, locale);
      return dateLabel ? `${title} (${dateLabel})` : title;
    })
    .filter(Boolean)
    .join('\n');
}

/** Keep the first occurrence, matching the backend's title comparison. */
export function collectDraftTasks(tasks: OnboardingDraftTask[]): OnboardingDraftTask[] {
  const seen = new Set<string>();
  return tasks.filter(({ title }) => {
    const key = title.trim().toLocaleLowerCase('pt-BR');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function TaskRow({
  title,
  dueDate,
  time,
  placeholder,
  autoFocus,
  invalid,
  onTitleChange,
  onDateChange,
  onTimeChange,
  onCommit,
  onRemove,
  simple,
}: {
  title: string;
  dueDate: string | null;
  time: string | null;
  placeholder: string;
  autoFocus?: boolean;
  invalid?: boolean;
  onTitleChange: (title: string) => void;
  onDateChange: (dueDate: string | null) => void;
  onTimeChange: (time: string | null) => void;
  onCommit: () => void;
  onRemove?: () => void;
  simple?: boolean;
}) {
  const { t } = useTranslation('onboarding');
  const locale = useLocale();
  const [showDatePicker, setShowDatePicker] = useState(false);
  const dateChipRef = useRef<HTMLDivElement>(null);
  const dateLabel = formatDraftDate(dueDate, time, locale);

  return (
    // The label repeats the title, so session replays leave out the rows already written.
    <div className={`${styles.row} ${autoFocus ? '' : 'ph-no-capture'}`}>
      <div className={styles.content}>
        {!simple && (
          <TaskCheckbox
            checked={false}
            onChange={() => undefined}
            ariaLabel={t('composer.draftAria', { title: title || t('composer.newTask') })}
          />
        )}
        <div className={styles.titleGroup}>
          {!simple && (
            <>
              <div ref={dateChipRef} className={styles.chipWrap}>
                <Chip
                  label={dateLabel ?? t('composer.dateChip')}
                  icon={<Calendar size={16} weight="regular" />}
                  interactive
                  active={showDatePicker || Boolean(dueDate)}
                  onClick={() => setShowDatePicker((open) => !open)}
                  size="small"
                />
              </div>
              <TaskDatePicker
                isOpen={showDatePicker}
                onClose={() => setShowDatePicker(false)}
                layout="horizontal"
                selectedDate={parseDateString(dueDate ?? undefined) ?? undefined}
                selectedTime={time || undefined}
                onDateSelect={(date) => onDateChange(toDateKey(date))}
                onTimeSelect={(nextTime) => onTimeChange(nextTime || null)}
                anchorRef={dateChipRef}
              />
            </>
          )}
          <input
            className={styles.titleInput}
            name={autoFocus ? 'newTask' : 'draftTask'}
            value={title}
            aria-label={autoFocus ? t('composer.newTask') : t('composer.draftAria', { title })}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? 'first-task-error' : undefined}
            autoFocus={autoFocus}
            placeholder={placeholder}
            onChange={(e) => onTitleChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || isComposing(e)) return;
              e.preventDefault();
              e.stopPropagation();
              onCommit();
            }}
          />
        </div>
      </div>
      {onRemove && (
        <button type="button" className={styles.removeButton} onClick={onRemove} aria-label={t('composer.removeTask')}>
          <Trash size={16} />
        </button>
      )}
    </div>
  );
}

export function OnboardingTaskComposer({ tasks, onChange, invalid, mode = 'task' }: OnboardingTaskComposerProps) {
  const { t } = useTranslation('onboarding');
  const simple = mode === 'idea';
  const placeholder = t('composer.placeholder');
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
  }, [tasks.length]);

  const addRow = () => {
    if (!tasks[tasks.length - 1].title.trim()) return;
    onChange([...collectDraftTasks(tasks), createDraftTask()]);
  };

  const updateTask = (id: string, patch: Partial<OnboardingDraftTask>) => {
    onChange(tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)));
  };

  return (
    <Card className={styles.card} padding="sm" shadow="none" rounded="none" border={false}>
      <div ref={listRef} className={styles.list}>
        {tasks.map((task, index) => {
          const isLast = index === tasks.length - 1;
          return (
            <TaskRow
              key={task.id}
              title={task.title}
              dueDate={task.dueDate}
              time={task.time}
              placeholder={placeholder}
              simple={simple}
              autoFocus={isLast}
              invalid={isLast && invalid}
              onTitleChange={(title) => updateTask(task.id, { title })}
              onDateChange={(dueDate) => updateTask(task.id, { dueDate, time: dueDate ? task.time : null })}
              onTimeChange={(time) => updateTask(task.id, { time })}
              onCommit={addRow}
              onRemove={isLast ? undefined : () => onChange(tasks.filter((item) => item.id !== task.id))}
            />
          );
        })}
      </div>
    </Card>
  );
}
