import { memo, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { useLocale } from '@/i18n';
import { formatRecurrence } from '@/lib/recurrence';
import { useTheme } from '@/theme/theme-provider';
import { spacing } from '@/theme/tokens';
import type { ViewInstance } from '@/ui/dropdown-menu';
import { DotsThreeVerticalIcon, FireSimpleIcon } from '@/ui/icons';
import { TaskCheckbox } from '@/ui/task-checkbox';
import { Text } from '@/ui/text';
import type { Task } from '@/types/models';
import { categoryLabel } from './category-label';
import { formatDueLabel } from './due-label';

/**
 * Web `capitalizeTaskTitle`: the AI and WhatsApp often send lowercase titles.
 * A fixed locale keeps casing stable (pt-BR and en-US case letters alike).
 */
export function displayTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.charAt(0).toLocaleUpperCase('pt-BR') + trimmed.slice(1);
}

interface TaskRowProps {
  task: Task;
  /** From useToday(), so memoized rows relabel when the day changes. */
  today: Date;
  onToggle: (task: Task) => void;
  onOpen: (task: Task) => void;
  /** Shows the ⋮ button; gets the button so a menu can open under it. */
  onMenu?: (task: Task, button: RefObject<ViewInstance | null>) => void;
}

/**
 * A task in a list: checkbox, title and the ⋮ menu. The date, repeat and
 * category are not drawn (the section says when); screen readers still get them.
 */
function TaskRowComponent({ task, today, onToggle, onOpen, onMenu }: TaskRowProps) {
  const { colors } = useTheme();
  const { t } = useTranslation('tasks');
  const locale = useLocale();
  const menuButton = useRef<ViewInstance>(null);
  const dueLabel = formatDueLabel(task.due_date, task.time, { now: today, locale });
  const recurrence = formatRecurrence(task.recurrence_type, task.recurrence_config, { locale });
  const fromWhatsApp = task.source === 'whatsapp' || !!task.original_whatsapp_content;
  const priorityColor =
    task.priority === 'high' || task.priority === 'urgent'
      ? colors.contentNegative
      : task.priority === 'medium'
        ? colors.contentWarning
        : colors.contentInfo;
  const title = displayTitle(task.title);
  const category = categoryLabel(task.category, { locale });

  return (
    <View style={styles.row}>
      <View style={styles.checkbox}>
        <TaskCheckbox checked={task.completed} onToggle={() => onToggle(task)} label={title} shape="square" />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[title, dueLabel, recurrence, category, fromWhatsApp && t('row.viaWhatsApp')]
          .filter(Boolean)
          .join(', ')}
        accessibilityHint={t('row.openHint')}
        onPress={() => onOpen(task)}
        style={({ pressed }) => [styles.body, { opacity: pressed ? 0.6 : 1 }]}
      >
        {task.priority ? (
          <View style={styles.priority}>
            <FireSimpleIcon size={14} weight="fill" color={task.completed ? colors.contentTertiary : priorityColor} />
          </View>
        ) : null}
        <Text
          variant="label-md-strong"
          color={task.completed ? 'contentTertiary' : 'contentPrimary'}
          style={[styles.title, task.completed && styles.completed]}
          numberOfLines={2}
        >
          {title}
        </Text>
      </Pressable>
      {onMenu ? (
        <Pressable
          ref={menuButton}
          accessibilityRole="button"
          accessibilityLabel={t('row.moreA11y', { title })}
          hitSlop={12}
          onPress={() => onMenu(task, menuButton)}
          style={({ pressed }) => [styles.menu, { opacity: pressed ? 0.5 : 1 }]}
        >
          <DotsThreeVerticalIcon size={20} color={colors.contentTertiary} />
        </Pressable>
      ) : null}
    </View>
  );
}

export const TaskRow = memo(TaskRowComponent);

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingLeft: spacing.xl,
    paddingRight: spacing.lg,
  },
  checkbox: {
    paddingVertical: spacing.lg,
  },
  body: {
    flex: 1,
    flexDirection: 'row',
    gap: spacing.xs,
    paddingVertical: spacing.lg,
  },
  priority: {
    paddingTop: spacing.xs,
  },
  title: {
    flexShrink: 1,
  },
  completed: {
    textDecorationLine: 'line-through',
  },
  menu: {
    paddingTop: spacing.lg + 1,
    paddingBottom: spacing.lg,
  },
});
