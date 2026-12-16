/**
 * TaskItem Component - Jarvi Web
 * 
 * Clean implementation based on Figma design
 * Layout: [checkbox] [date chip] [title] ... [app] [recurrence] [category]
 * Editing and deleting live in the task details panel (no row buttons), and
 * in the row's right-click menu (Editar título, Ver detalhes, Excluir tarefa,
 * Perguntar pra Jarvi — each only when its handler is passed).
 */

import React, { useState, useRef, useLayoutEffect, memo, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { isComposing } from '../../../../lib/keyboard';
import { Task } from '../../../../contexts/TaskContext';
import { Chip, Dropdown, ListItem } from '../../../ui';
import { TaskCheckbox } from '../TaskCheckbox';
import { CategoryPicker } from '../CategoryPicker/CategoryPicker';
import { getCategoryLabel } from '../CategoryPicker/categoryLabels';
import { TaskDatePicker } from '../TaskDatePicker/TaskDatePicker';
import { FrequencyPicker, type FrequencyValue } from '../FrequencyPicker';
import { useCategories } from '../../../../contexts/CategoryContext';
import { useMergedTaskCategories } from '../../../../hooks/useMergedTaskCategories';
import { getTaskAppSource } from '../../../../lib/taskAppSource';
import { capitalizeTaskTitle } from '../../../../lib/taskTitle';
import { formatTaskDate, formatTaskDateWeekday, isToday, parseDateString } from '../../../../lib/utils';
import { formatFrequencyChip, parseRecurrenceConfig } from '../../../../lib/recurrence';
import { useFormat } from '../../../../i18n';
import type { RecurrenceType } from '@jarvi/shared';
import { 
  Trash, 
  DotsSixVertical, 
  Calendar,
  FireSimple,
  Repeat,
} from '@phosphor-icons/react';
import styles from './TaskItem.module.css';

/**
 * The chips that `.chips` drops (wrapped to its hidden second line) go inert,
 * so Tab and screen readers skip them like the eye does. Re-checked on every
 * render (chips come and go) and whenever the row or a chip changes size.
 */
function useInertDroppedChips(chipsRef: RefObject<HTMLDivElement>) {
  useLayoutEffect(() => {
    const box = chipsRef.current;
    if (!box) return;
    // Layout offsets (`.chips` is their offsetParent), so a transform on the
    // row (drag, animations) doesn't skew the check
    const update = () => {
      for (const chip of Array.from(box.children) as HTMLElement[]) {
        chip.inert = chip.offsetTop >= box.clientHeight;
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    for (const chip of Array.from(box.children)) observer.observe(chip);
    return () => observer.disconnect();
  });
}

export interface TaskItemProps {
  task: Task;
  section: string;
  onToggleCompletion: (taskId: string) => void;
  /**
   * Trash on hover, only for rows with no details panel to delete from (a
   * note's draft next step). Real tasks are deleted from their details.
   */
  onRemove?: (taskId: string) => void;
  onUpdateTask: (taskId: string, taskData: any, showLoading?: boolean) => Promise<void>;
  onOpenDatePicker?: (task: Task, triggerElement?: HTMLElement) => void;
  onClick?: (task: Task) => void;
  /** "Excluir tarefa" in the right-click menu */
  onDelete?: (taskId: string) => void;
  /** "Perguntar pra Jarvi" in the right-click menu: opens the chat about the task */
  onAskJarvi?: (task: Task) => void;
  /** Where a dragged task would land, drawn as a line on this row's edge */
  insertionLine?: 'before' | 'after' | null;
  isActive?: boolean;
  hideCategoryChip?: boolean;
  showDayOfWeek?: boolean;
  /**
   * `false` where the list has a fixed order (e.g. a note's next steps): no
   * drag handle, and the row does not reserve its space on the left.
   * @default true
   */
  sortable?: boolean;
  /** The copy under the pointer while the task is dragged (DragOverlay) */
  isDragOverlay?: boolean;
  /** The faint copy where a task dragged in from another group would land */
  isDropPlaceholder?: boolean;
}

const TaskItemComponent: React.FC<TaskItemProps> = ({
  task,
  section,
  onToggleCompletion,
  onRemove,
  onUpdateTask,
  onClick,
  onDelete,
  onAskJarvi,
  insertionLine = null,
  isActive = false,
  hideCategoryChip = false,
  showDayOfWeek = false,
  sortable = true,
  isDragOverlay = false,
  isDropPlaceholder = false,
}) => {
  const { t } = useTranslation('taskDetails');
  const { formatTime } = useFormat();
  const navigate = useNavigate();
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleValue, setTitleValue] = useState('');
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showFrequencyPicker, setShowFrequencyPicker] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const categoryChipRef = useRef<HTMLDivElement>(null);
  const dateChipRef = useRef<HTMLDivElement>(null);
  const frequencyChipRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  useInertDroppedChips(chipsRef);
  // Right-click menu, anchored at the cursor
  const [contextMenuAt, setContextMenuAt] = useState<{ x: number; y: number } | null>(null);
  const contextMenuAnchorRef = useRef<HTMLSpanElement>(null);

  const { createCategory } = useCategories();
  const mergedTaskCategories = useMergedTaskCategories();

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ 
    // A copy must not register as the dragged task: it would count as
    // "dragging" and take over the task's measured node
    id: isDragOverlay ? `drag-overlay:${task.id}` : isDropPlaceholder ? `drop-placeholder:${task.id}` : task.id,
    // Copies carry no task: drop targeting only counts real rows
    data: isDragOverlay || isDropPlaceholder ? {} : {
      task: task,
      section: section,
    },
    disabled: !sortable || isDragOverlay || isDropPlaceholder,
    // The row already slid to its new spot while dragging: don't replay the
    // move once the list reorders
    animateLayoutChanges: () => false,
  });

  const isCopy = isDragOverlay || isDropPlaceholder;
  const style = isCopy
    ? undefined
    : {
        transform: CSS.Transform.toString(transform),
        transition,
      };

  // Inline editing handlers
  const handleTitleClick = () => {
    setEditingTitle(true);
    setTitleValue(task.title);
  };

  const handleTitleSave = async () => {
    const trimmedTitle = titleValue.trim();
    if (!trimmedTitle) {
      setEditingTitle(false);
      setTitleValue('');
      return;
    }

    setEditingTitle(false);
    setTitleValue('');

    try {
      await onUpdateTask(task.id, { 
        title: trimmedTitle,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
      }, false);
    } catch (error) {
      console.error('Failed to update task title:', error);
      setEditingTitle(true);
      setTitleValue(trimmedTitle);
    }
  };

  const handleTitleCancel = () => {
    setEditingTitle(false);
    setTitleValue('');
  };

  // Format date chip label.
  // When the due date is today, show only the time (if set) — the section header
  // already makes it clear it's today, so repeating the date is redundant.
  const dateLabel = (() => {
    if (!task.due_date) return t('chips.setDate');
    if (isToday(task.due_date)) {
      if (!task.time) return null;
      const trimmed = task.time.trim();
      const lower = trimmed.toLowerCase();
      if (!trimmed || lower === 'null' || lower === 'undefined') return null;
      return formatTime(trimmed) || trimmed;
    }
    if (showDayOfWeek) {
      return formatTaskDateWeekday(task.due_date, task.time) || formatTaskDate(task.due_date, task.time) || t('chips.setDate');
    }
    return formatTaskDate(task.due_date, task.time) || t('chips.setDate');
  })();

  // Recurrence chip label (e.g. "Diariamente", "Seg, Qua, Sex")
  const frequencyLabel = formatFrequencyChip(task.recurrence_type, task.recurrence_config);
  const hasRecurrence = !!task.recurrence_type && task.recurrence_type !== 'none';
  const currentFrequency: FrequencyValue = {
    recurrenceType: (task.recurrence_type as RecurrenceType) || 'none',
    recurrenceConfig: parseRecurrenceConfig(task.recurrence_config),
  };

  const handleFrequencyChange = async (next: FrequencyValue) => {
    const needsDefaultDate = next.recurrenceType !== 'none' && !task.due_date;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const nextDueDate = needsDefaultDate ? today.toISOString().split('T')[0] : task.due_date;

    try {
      await onUpdateTask(task.id, {
        title: task.title,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: nextDueDate,
        time: task.time,
        recurrence_type: next.recurrenceType,
        recurrence_config: next.recurrenceConfig ? JSON.stringify(next.recurrenceConfig) : null,
        recurrence_until:
          next.recurrenceConfig?.until.type === 'onDate' ? next.recurrenceConfig.until.date ?? null : null,
      }, false);
    } catch (error) {
      console.error('Failed to update task frequency:', error);
    }
  };

  const handleFrequencyClear = async () => {
    try {
      await onUpdateTask(task.id, {
        title: task.title,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
        recurrence_type: 'none',
        recurrence_config: null,
        recurrence_until: null,
      }, false);
    } catch (error) {
      console.error('Failed to clear task frequency:', error);
    }
  };

  // Handle click on task item (but not on interactive elements)
  const handleTaskItemClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // Don't trigger if clicking on interactive elements
    const target = e.target as HTMLElement;
    const isInteractiveElement = 
      target.closest('button') ||
      target.closest('input') ||
      target.closest('[role="button"]') ||
      target.closest(`.${styles.dragHandle}`) ||
      target.closest(`.${styles.actionButton}`) ||
      target.closest(`.${styles.titleInput}`) ||
      target.closest('[data-category-chip]') ||
      target.closest('[data-date-chip]') ||
      target.closest('[data-frequency-chip]') ||
      target.closest('[data-source-chip]');
    
    if (!isInteractiveElement && onClick) {
      onClick(task);
    }
  };

  const contextMenuItems = [
    ...(editingTitle ? [] : [{ id: 'editTitle', label: t('item.menu.editTitle'), onSelect: handleTitleClick }]),
    ...(onClick ? [{ id: 'viewDetails', label: t('item.menu.viewDetails'), onSelect: () => onClick(task) }] : []),
    ...(onDelete ? [{ id: 'delete', label: t('item.menu.deleteTask'), onSelect: () => onDelete(task.id) }] : []),
    ...(onAskJarvi
      ? [{ id: 'askJarvi', label: t('actions.askJarvi', { ns: 'common' }), onSelect: () => onAskJarvi(task) }]
      : []),
  ];

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // Keep the browser menu inside the inline title input
    if ((e.target as HTMLElement).closest(`.${styles.titleInput}`)) return;
    e.preventDefault();
    setContextMenuAt({ x: e.clientX, y: e.clientY });
  };

  // Date chip — hidden when task is today and has no time set
  const dateChip = dateLabel !== null && (
    <div
      ref={dateChipRef}
      className={`${styles.chipWrapper} ${styles.dateChipWrapper} ${!task.due_date ? styles.chipWrapperPlaceholder : ''}`}
      data-date-chip="true"
    >
      <Chip
        label={dateLabel}
        icon={!task.due_date ? <Calendar size={16} weight="regular" /> : undefined}
        interactive
        active={showDatePicker}
        onClick={() => setShowDatePicker(prev => !prev)}
        size="small"
      />
    </div>
  );

  return (
    <>
      <div
        ref={setNodeRef}
        style={style}
        className={`${styles.taskItem} ${isDragging || isDropPlaceholder ? styles.dragging : ''} ${sortable ? '' : styles.fixedOrder} ${isDragOverlay ? styles.dragOverlay : ''}`}
        onClick={handleTaskItemClick}
        onContextMenu={handleContextMenu}
        // The whole row picks the task up (holding the mouse, see the Tasks
        // page sensors); the keyboard only from the handle (activator node)
        {...(sortable && !isCopy ? listeners : {})}
      >
        {insertionLine && (
          <div
            className={`${styles.insertionLine} ${insertionLine === 'after' ? styles.insertionLineAfter : ''}`}
          />
        )}

        {/* Drag Handle */}
        {sortable && (
          <div
            ref={isCopy ? undefined : setActivatorNodeRef}
            className={styles.dragHandle}
            data-drag-handle
            {...(isCopy ? {} : attributes)}
          >
            <DotsSixVertical className={styles.dragHandleIcon} weight="bold" />
          </div>
        )}

        {/* Left: Checkbox + Date + Title */}
        <div className={styles.taskContent}>
          <TaskCheckbox
            checked={task.completed}
            onChange={() => onToggleCompletion(task.id)}
            ariaLabel={task.completed ? t('checkbox.markIncomplete') : t('checkbox.markComplete')}
            celebrate
          />

          {dateChip}

          <div className={styles.taskTitle}>

            <TaskDatePicker
              isOpen={showDatePicker}
              onClose={() => setShowDatePicker(false)}
              layout="horizontal"
              selectedDate={parseDateString(task.due_date) ?? undefined}
              selectedTime={task.time || undefined}
              onDateSelect={async (date) => {
                try {
                  await onUpdateTask(task.id, {
                    title: task.title,
                    description: task.description,
                    priority: task.priority,
                    category: task.category,
                    completed: task.completed,
                    dueDate: date ? date.toISOString().split('T')[0] : '',
                    time: date ? task.time : '',
                  }, false);
                } catch (error) {
                  console.error('Failed to update task date:', error);
                }
              }}
              onTimeSelect={async (time) => {
                try {
                  await onUpdateTask(task.id, {
                    title: task.title,
                    description: task.description,
                    priority: task.priority,
                    category: task.category,
                    completed: task.completed,
                    dueDate: task.due_date,
                    time: time ?? '',
                  }, false);
                } catch (error) {
                  console.error('Failed to update task time:', error);
                }
              }}
              anchorRef={dateChipRef}
            />

            {/* Priority icon */}
            {task.priority && (
              <FireSimple
                weight="fill"
                className={`${styles.priorityIcon} ${task.completed ? styles.priorityDisabled : styles[`priority_${task.priority}`]}`}
              />
            )}

            {/* Title - inline editing */}
            {editingTitle ? (
              <input
                ref={inputRef}
                type="text"
                aria-label={t('sidebar.titleLabel')}
                value={titleValue}
                onChange={(e) => setTitleValue(e.target.value)}
                onBlur={() => void handleTitleSave()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (isComposing(e)) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleTitleSave();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    handleTitleCancel();
                  }
                }}
                className={styles.titleInput}
                autoFocus
              />
            ) : (
              <p
                className={`${styles.title} ${task.completed ? styles.titleCompleted : ''} ${isActive ? styles.titleActive : ''}`}
              >
                {capitalizeTaskTitle(task.title)}
              </p>
            )}
          </div>
        </div>

        {/* Right: Actions + App chip + Recurrence + Category */}
        <div className={styles.taskMeta}>
          {/* Remove (draft note steps only) - appears on hover */}
          {onRemove && (
            <div className={styles.actions}>
              <button
                className={styles.actionButton}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onRemove(task.id);
                }}
                title={t('actions.remove', { ns: 'common' })}
                aria-label={t('actions.remove', { ns: 'common' })}
              >
                <Trash className={styles.actionButtonIcon} />
              </button>
            </div>
          )}

          <div ref={chipsRef} className={styles.chips}>
            {/* App chip - shown when task originated from an external app */}
            {(() => {
              const appSource = getTaskAppSource(task);
              if (!appSource) return null;
              const { Icon, noteId } = appSource;
              const icon = Icon
                ? <Icon size={16} weight="regular" />
                : <img src={appSource.icon} alt={appSource.name} />;
              if (!noteId) {
                return <Chip label={appSource.name} icon={icon} chipStyle="filled" size="small" />;
              }
              // Created from a note: the chip opens it (not the task details).
              return (
                <div
                  className={styles.chipWrapper}
                  data-source-chip="true"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Chip
                    label={appSource.name}
                    icon={icon}
                    chipStyle="filled"
                    size="small"
                    interactive
                    onClick={() => navigate(`/notes/${encodeURIComponent(noteId)}?tab=resumo`)}
                  />
                </div>
              );
            })()}

            {/* Recurrence chip — only shown when task has recurrence */}
            {!hideCategoryChip && hasRecurrence && (
              <div
                ref={frequencyChipRef}
                className={`${styles.chipWrapper} ${styles.frequencyChipWrapper}`}
                data-frequency-chip="true"
              >
                <Chip
                  label={frequencyLabel ?? t('chips.recurrence')}
                  icon={<Repeat size={16} weight="regular" />}
                  size="small"
                  interactive
                  active={showFrequencyPicker}
                  onClick={() => setShowFrequencyPicker(prev => !prev)}
                  onClear={handleFrequencyClear}
                />
              </div>
            )}

            {hasRecurrence && (
              <FrequencyPicker
                isOpen={showFrequencyPicker}
                onClose={() => setShowFrequencyPicker(false)}
                anchorRef={frequencyChipRef}
                value={currentFrequency}
                onChange={handleFrequencyChange}
                baseDate={parseDateString(task.due_date) ?? undefined}
              />
            )}

            {/* Category chip — only once set; hidden when details sidebar is open */}
            {!hideCategoryChip && task.category && (
              <div
                ref={categoryChipRef}
                className={`${styles.chipWrapper} ${styles.categoryChipWrapper}`}
                data-category-chip="true"
              >
                <Chip 
                  label={getCategoryLabel(task.category)}
                  size="small"
                  interactive
                  active={showCategoryPicker}
                  onClick={() => setShowCategoryPicker(prev => !prev)}
                />
              </div>
            )}
          </div>

          <CategoryPicker
            isOpen={showCategoryPicker}
            onClose={() => setShowCategoryPicker(false)}
            categories={mergedTaskCategories}
            selectedCategory={task.category || undefined}
            onSelectCategory={async (cat) => {
              try {
                await onUpdateTask(task.id, {
                  title: task.title,
                  description: task.description,
                  priority: task.priority,
                  category: cat.name,
                  completed: task.completed,
                  dueDate: task.due_date,
                  time: task.time,
                }, false);
              } catch (error) {
                console.error('Failed to update task category:', error);
              }
            }}
            onCreateCategory={async (name) => {
              try {
                await createCategory({ name });
                await onUpdateTask(task.id, {
                  title: task.title,
                  description: task.description,
                  priority: task.priority,
                  category: name,
                  completed: task.completed,
                  dueDate: task.due_date,
                  time: task.time,
                }, false);
              } catch (error) {
                console.error('Failed to create and assign category:', error);
              }
            }}
            anchorRef={categoryChipRef}
          />
        </div>
      </div>

      {/* Outside the row, so menu clicks don't reach its onClick. The anchor is
          portaled: a fixed element inside the (transformed) list would be
          positioned against the list, not the viewport. */}
      {contextMenuAt && contextMenuItems.length > 0 && (
        <>
          {createPortal(
            <span
              ref={contextMenuAnchorRef}
              style={{ position: 'fixed', left: contextMenuAt.x, top: contextMenuAt.y, width: 0, height: 0 }}
            />,
            document.body,
          )}
          <Dropdown
            isOpen
            onClose={() => setContextMenuAt(null)}
            anchorRef={contextMenuAnchorRef}
            gap={4}
            width={200}
          >
            {contextMenuItems.map((item) => (
              <ListItem
                key={item.id}
                label={item.label}
                onClick={() => {
                  setContextMenuAt(null);
                  item.onSelect();
                }}
                buttonProps={{ role: 'menuitem' }}
              />
            ))}
          </Dropdown>
        </>
      )}
    </>
  );
};

// Memoize component to prevent unnecessary re-renders when task object reference changes
// but actual task data hasn't changed. This preserves local state during editing.
export const TaskItem = memo(TaskItemComponent, (prevProps, nextProps) => {
  // Don't re-render if task data is the same (compare by id and relevant fields)
  // but allow re-render if task actually changed or if editing-related props changed
  if (prevProps.task.id !== nextProps.task.id) return false;
  if (prevProps.isActive !== nextProps.isActive) return false;
  if (prevProps.insertionLine !== nextProps.insertionLine) return false;
  if (prevProps.isDragOverlay !== nextProps.isDragOverlay) return false;
  if (prevProps.isDropPlaceholder !== nextProps.isDropPlaceholder) return false;
  if (prevProps.section !== nextProps.section) return false;
  if (prevProps.hideCategoryChip !== nextProps.hideCategoryChip) return false;
  if (prevProps.showDayOfWeek !== nextProps.showDayOfWeek) return false;
  
  // Compare task properties that matter for rendering.
  // Include updated_at so a description-only save (which bumps updated_at)
  // still triggers a re-render and keeps the task reference fresh for onClick(task).
  const taskChanged = 
    prevProps.task.title !== nextProps.task.title ||
    prevProps.task.completed !== nextProps.task.completed ||
    prevProps.task.due_date !== nextProps.task.due_date ||
    prevProps.task.time !== nextProps.task.time ||
    prevProps.task.category !== nextProps.task.category ||
    prevProps.task.priority !== nextProps.task.priority ||
    prevProps.task.original_whatsapp_content !== nextProps.task.original_whatsapp_content ||
    prevProps.task.source !== nextProps.task.source ||
    prevProps.task.source_note_id !== nextProps.task.source_note_id ||
    prevProps.task.recurrence_type !== nextProps.task.recurrence_type ||
    prevProps.task.recurrence_config !== nextProps.task.recurrence_config ||
    prevProps.task.updated_at !== nextProps.task.updated_at;
  
  // If task data changed, allow re-render
  if (taskChanged) return false;
  
  // Otherwise, prevent re-render (props are equal)
  return true;
});
