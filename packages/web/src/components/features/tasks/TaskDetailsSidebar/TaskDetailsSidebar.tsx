/**
 * TaskDetailsSidebar Component - Jarvi Web
 * 
 * Sidebar for viewing and editing task details
 * Following JarviDS design system from Figma
 */

import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { Calendar, ClockCounterClockwise, Hash, Fire, Sparkle, Bell, Repeat, Trash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { RecurrenceType, TaskReminderDraft } from '@jarvi/shared';
import { Task, useTasks } from '../../../../contexts/TaskContext';
import { useCategories, type Category } from '../../../../contexts/CategoryContext';
import { useMergedTaskCategories } from '../../../../hooks/useMergedTaskCategories';
import { TaskCheckbox } from '../TaskCheckbox';
import { TaskDatePicker } from '../TaskDatePicker';
import { PriorityPicker, getPriorityLabel, type Priority } from '../PriorityPicker';
import { CategoryPicker, getCategoryLabel } from '../CategoryPicker';
import { FrequencyPicker, type FrequencyValue } from '../FrequencyPicker';
import { ReminderPicker } from '../ReminderPicker';
import { Button, Chip, Tooltip } from '../../../ui';
import { NoteActionsMenu } from '../../notes/NoteActionsMenu';
import { useScrollFade } from '../../notes/useScrollFade';
import { parseDateString } from '../../../../lib/utils';
import { i18n, useFormat } from '../../../../i18n';
import { formatFrequencyChip, parseRecurrenceConfig } from '../../../../lib/recurrence';
import { formatRemindersChipLabel } from '../../../../lib/reminders';
import { toast } from '../../../ui/Sonner';
import { RichTextEditor } from '../../../ui/RichTextEditor/RichTextEditor';
import { TaskDescriptionVersionsDialog, useTaskDescriptionVersions } from '../TaskDescriptionVersions';
import { TaskDetailsFooter } from './TaskDetailsFooter';
import { TaskPeekToolbar, type TaskPeekMode } from './TaskPeekToolbar';
import styles from './TaskDetailsSidebar.module.css';

export interface TaskDetailsSidebarProps {
  isOpen: boolean;
  task: Task | null;
  onClose: () => void;
  onUpdateTask: (taskId: string, taskData: any) => Promise<void>;
  onToggleCompletion: (taskId: string) => Promise<void>;
  onDelete?: (taskId: string) => void | Promise<void>;
  onOpenChat?: () => void;
  /** Expand the sidebar details into the center full view */
  onExpand?: () => void;
  /** Collapse the center full view back into the sidebar */
  onCollapse?: () => void;
  /** Layout variant: sidebar (right panel) or expanded (center column) */
  variant?: 'sidebar' | 'expanded';
  /** Show the back button in expanded mode — e.g. after the user closes task-mode chat */
  showCloseButton?: boolean;
  /** The peek toolbar's default-open switch (Painel lateral / Página inteira) */
  peekMode?: TaskPeekMode;
  onPeekModeChange?: (mode: TaskPeekMode) => void;
  /** The peek toolbar's arrows: undefined when there's no task before / after */
  onPrevious?: () => void;
  onNext?: () => void;
  showNavigation?: boolean;
}

export function TaskDetailsSidebar({
  isOpen,
  task,
  onClose,
  onUpdateTask,
  onToggleCompletion,
  onDelete,
  onOpenChat,
  onExpand,
  onCollapse,
  variant = 'sidebar',
  showCloseButton = false,
  peekMode,
  onPeekModeChange,
  onPrevious,
  onNext,
  showNavigation,
}: TaskDetailsSidebarProps) {
  const { t } = useTranslation('taskDetails');
  const { formatDate, formatTime } = useFormat();
  const { createCategory } = useCategories();
  const mergedTaskCategories = useMergedTaskCategories();
  const { remindersByTaskId, fetchReminders, replaceReminders } = useTasks();
  const reminders = task ? (remindersByTaskId[task.id] ?? []) : [];
  const [title, setTitle] = useState('');
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [description, setDescription] = useState('');
  const descriptionRef = useRef(description);
  descriptionRef.current = description;
  const descSaveTimerRef = useRef<number | null>(null);
  const handleDescriptionSaveRef = useRef<(() => Promise<void>) | null>(null);
  const prevTaskRef = useRef<typeof task>(null);
  const onUpdateTaskRef = useRef(onUpdateTask);
  onUpdateTaskRef.current = onUpdateTask;
  // "Versões anteriores": what the description said before each AI change.
  // A restore is already saved on the server; `onUpdateTask` is how the page's
  // own copy of the task (and the list) gets the restored text.
  const { versions, restore: restoreVersion, restoringId } = useTaskDescriptionVersions(
    task?.id,
    (taskId, restoredDescription) => void onUpdateTaskRef.current(taskId, { description: restoredDescription }),
  );
  const [showVersions, setShowVersions] = useState(false);
  // Legacy id-only ref kept for logging instrumentation
  const prevTaskIdRef = useRef<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedTime, setSelectedTime] = useState<string>('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showPriorityPicker, setShowPriorityPicker] = useState(false);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [showFrequencyPicker, setShowFrequencyPicker] = useState(false);
  const [showReminderPicker, setShowReminderPicker] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleAreaRef = useRef<HTMLTextAreaElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [isTitleMultiLine, setIsTitleMultiLine] = useState(false);
  const skipTitleBlurSaveRef = useRef(false);
  const dateChipRef = useRef<HTMLDivElement>(null);
  const priorityChipRef = useRef<HTMLDivElement>(null);
  const categoryChipRef = useRef<HTMLDivElement>(null);
  const frequencyChipRef = useRef<HTMLDivElement>(null);
  const reminderChipRef = useRef<HTMLDivElement>(null);

  useScrollFade(pageRef);

  // Expanded title: a textarea (as on the note page) so long titles wrap; it
  // grows with its content and never holds a line break. Re-fits whenever its
  // width changes (window resize, the card sliding in or opening mid-layout).
  useLayoutEffect(() => {
    const el = titleAreaRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    let lastWidth = el.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth === lastWidth) return;
      lastWidth = el.offsetWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [titleDraft, variant]);

  // Update local state when task changes
  useEffect(() => {
    if (!task) return;

    const isFirstLoad = prevTaskRef.current === null;
    const idChanged = !isFirstLoad && prevTaskRef.current!.id !== task.id;

    // When the cache updates (e.g. API response arrives after optimistic update or a
    // background refresh) and the user is NOT actively editing, sync local description.
    if (!isFirstLoad && !idChanged && (task.description ?? '') !== descriptionRef.current && descSaveTimerRef.current === null) {
      setDescription(task.description || '');
    }

    if (isFirstLoad || idChanged) {
      // Always cancel any stale pending timer when initializing or switching tasks.
      // A stale timer could fire with old content (e.g. from HMR, Strict Mode re-runs,
      // or a previous task's debounce that hadn't fired yet) and overwrite the new task's data.
      if (descSaveTimerRef.current !== null) {
        window.clearTimeout(descSaveTimerRef.current);
        descSaveTimerRef.current = null;
      }

      if (idChanged) {
        // Switching to a different task: save any pending unsaved content for the previous task.
        const prev = prevTaskRef.current!;
        const unsaved = descriptionRef.current;
        if (unsaved !== (prev.description ?? '')) {
          void onUpdateTaskRef.current(prev.id, {
            title: prev.title,
            description: unsaved,
            priority: prev.priority,
            category: prev.category,
            completed: prev.completed,
            dueDate: prev.due_date,
            time: prev.time,
          });
        }
      }
      // Reset description state for the new task (first load or task switch).
      setDescription(task.description || '');
    }
    // Always update the other fields (title, date, time, titleDraft).
    setTitle(task.title || '');
    setSelectedDate(parseDateString(task.due_date));
    setSelectedTime(task.time || '');
    if (!isEditingTitle) {
      setTitleDraft(task.title || '');
    }
    prevTaskRef.current = task;
    prevTaskIdRef.current = task.id;
  }, [task, isEditingTitle]);

  useEffect(() => {
    if (!task?.id || !isOpen) return;
    void fetchReminders(task.id);
  }, [task?.id, isOpen, fetchReminders]);

  const handleRemindersChange = useCallback(async (nextReminders: TaskReminderDraft[]) => {
    if (!task) return;

    try {
      await replaceReminders(task.id, nextReminders);
    } catch (error) {
      console.error('Failed to save reminders:', error);
      toast.error(i18n.t('taskDetails:sidebar.remindersSaveError'));
    }
  }, [task, replaceReminders]);

  const handleRemindersClear = useCallback(() => {
    void handleRemindersChange([]);
  }, [handleRemindersChange]);

  const updateTitleLayout = useCallback(() => {
    if (isEditingTitle) {
      setIsTitleMultiLine(false);
      return;
    }

    const el = titleRef.current;
    if (!el) {
      setIsTitleMultiLine(false);
      return;
    }

    const computed = window.getComputedStyle(el);
    const lineHeight = parseFloat(computed.lineHeight);
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;

    const range = document.createRange();
    range.selectNodeContents(el);
    const lineRects = Array.from(range.getClientRects()).filter((rect) => rect.height > 0);

    if (lineRects.length > 1) {
      setIsTitleMultiLine(true);
      return;
    }

    // Fallback: ignore title padding so single-line titles stay centered.
    const paddingTop = parseFloat(computed.paddingTop) || 0;
    const paddingBottom = parseFloat(computed.paddingBottom) || 0;
    const textHeight = el.scrollHeight - paddingTop - paddingBottom;
    setIsTitleMultiLine(textHeight > lineHeight + 1);
  }, [isEditingTitle]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => updateTitleLayout());
    return () => cancelAnimationFrame(frame);
  }, [title, task?.title, updateTitleLayout]);

  useEffect(() => {
    const el = titleRef.current;
    if (!el || isEditingTitle) return;

    const observer = new ResizeObserver(() => updateTitleLayout());
    observer.observe(el);
    return () => observer.disconnect();
  }, [isEditingTitle, task?.id, updateTitleLayout]);

  const handleDescriptionChange = useCallback((json: string) => {
    setDescription(json);
    // Debounced save — fires 1.5s after the last content change.
    // Using a ref to always call the latest version of handleDescriptionSave
    // so the closure captures the current description value.
    if (descSaveTimerRef.current !== null) window.clearTimeout(descSaveTimerRef.current);
    descSaveTimerRef.current = window.setTimeout(() => {
      descSaveTimerRef.current = null;
      void handleDescriptionSaveRef.current?.();
    }, 1500);
  }, []);

  // Focus title input when editing
  useEffect(() => {
    if (!isEditingTitle) return;
    // Let the input mount before focusing
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    });
  }, [isEditingTitle]);

  // Handle ESC key to close
  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // The versions dialog is on top: Escape closes it, not the task.
        if (showVersions) return;
        if (isEditingTitle) {
          e.preventDefault();
          skipTitleBlurSaveRef.current = true;
          setIsEditingTitle(false);
          setTitleDraft(title || task?.title || '');
          return;
        }
        if (variant === 'expanded' && !showCloseButton) return;
        onClose();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, onClose, isEditingTitle, title, task, variant, showCloseButton, showVersions]);

  const handleTitleClick = () => {
    setIsEditingTitle(true);
    setTitleDraft(title || task?.title || '');
  };

  const handleTitleCancel = () => {
    setIsEditingTitle(false);
    setTitleDraft(title || task?.title || '');
  };

  const handleTitleSave = async () => {
    if (!task) return;

    const trimmedTitle = titleDraft.trim();
    if (!trimmedTitle) {
      handleTitleCancel();
      return;
    }

    const prevTitle = title;
    // Optimistic update so other updates don't overwrite the new title
    setTitle(trimmedTitle);
    setIsEditingTitle(false);
    setTitleDraft(trimmedTitle);

    try {
      await onUpdateTask(task.id, {
        title: trimmedTitle,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
      });
    } catch (error) {
      console.error('Failed to update task title:', error);
      setTitle(prevTitle);
      setTitleDraft(prevTitle);
      setIsEditingTitle(true);
    }
  };

  const handleDescriptionSave = useCallback(async () => {
    if (!task) return;
    // Skip save if description unchanged from what's in the backend — prevents
    // spurious saves when the editor blurs before onChange has fired (e.g. file picker).
    if (description === (task.description ?? '')) return;
    // Cancel any pending debounced save to avoid a double-save.
    if (descSaveTimerRef.current !== null) {
      window.clearTimeout(descSaveTimerRef.current);
      descSaveTimerRef.current = null;
    }
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
      });
    } catch (error) {
      console.error('Failed to update task description:', error);
    }
  }, [task, title, description, onUpdateTask]);

  // Keep ref in sync so the debounced timer always calls the latest closure.
  handleDescriptionSaveRef.current = handleDescriptionSave;

  // Handle completion toggle
  const handleToggleCompletionClick = async () => {
    if (!task) return;
    await onToggleCompletion(task.id);
  };

  // Handle date clear
  const handleDateClear = async () => {
    if (!task) return;
    
    // Optimistic update
    setSelectedDate(null);
    setSelectedTime('');
    
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: '',
        time: '',
      });
    } catch (error) {
      console.error('Failed to clear task date:', error);
      // Rollback on error
      setSelectedDate(parseDateString(task.due_date));
      setSelectedTime(task.time || '');
    }
  };

  // Handle delete task
  const handleDeleteClick = async () => {
    if (!task || !onDelete) return;
    
    try {
      await onDelete(task.id);
      // Close sidebar after deletion
      onClose();
    } catch (error) {
      console.error('Failed to delete task:', error);
    }
  };

  // Handle date selection from date picker
  const handleDateSelect = async (date: Date | null) => {
    if (!task) return;
    
    // Store previous values for rollback
    const prevDate = selectedDate;
    const prevTime = selectedTime;
    
    // Optimistic update
    setSelectedDate(date);
    if (!date) {
      setSelectedTime('');
    }
    
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: date ? date.toISOString().split('T')[0] : '',
        time: date ? selectedTime : '',
      });
    } catch (error) {
      console.error('Failed to update task date:', error);
      // Rollback on error
      setSelectedDate(prevDate);
      setSelectedTime(prevTime);
    }
  };

  // Handle time selection from TaskDatePicker integrated time picker
  const handleTimeSelect = async (time: string | null) => {
    if (!task) return;
    
    const prevTime = selectedTime;
    
    // Optimistic update
    setSelectedTime(time || '');
    
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: selectedDate ? selectedDate.toISOString().split('T')[0] : task.due_date,
        time: time ?? '',
      });
    } catch (error) {
      console.error('Failed to update task time:', error);
      // Rollback on error
      setSelectedTime(prevTime);
    }
  };

  // Handle date chip click
  const handleDateChipClick = () => {
    setShowDatePicker(prev => !prev);
  };

  // Close pickers when sidebar closes
  useEffect(() => {
    if (!isOpen) {
      setShowDatePicker(false);
      setShowPriorityPicker(false);
      setShowCategoryPicker(false);
      setShowFrequencyPicker(false);
      setShowReminderPicker(false);
    }
  }, [isOpen]);

  // Handle priority selection
  const handlePrioritySelect = async (priority: Priority) => {
    if (!task) return;
    
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: priority,
        category: task.category,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
      });
    } catch (error) {
      console.error('Failed to update task priority:', error);
    }
  };

  // Handle priority clear (remove priority)
  const handlePriorityClear = async () => {
    if (!task) return;
    
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: null,
        category: task.category,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
      });
    } catch (error) {
      console.error('Failed to clear task priority:', error);
    }
  };

  // Handle category selection
  const handleCategorySelect = async (cat: Category) => {
    if (!task) return;
    
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: task.priority,
        category: cat.name,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
      });
    } catch (error) {
      console.error('Failed to update task category:', error);
    }
  };

  // Handle create category
  const handleCreateCategory = async (name: string) => {
    try {
      const newCategory = await createCategory({ name: name.trim() });
      
      // Also update the task with this new category
      if (task) {
        await onUpdateTask(task.id, {
          title: title || task.title,
          description: task.description,
          priority: task.priority,
          category: newCategory.name,
          completed: task.completed,
          dueDate: task.due_date,
          time: task.time,
        });
      }
    } catch (error: any) {
      console.error('Failed to create category:', error);
    }
  };

  // Handle category clear
  const handleCategoryClear = async () => {
    if (!task) return;
    
    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: task.priority,
        category: null,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
      });
    } catch (error) {
      console.error('Failed to clear task category:', error);
    }
  };

  // Current frequency value derived straight from the task (no local mirror
  // state — same pattern as category/priority in this component).
  const currentFrequency: FrequencyValue = {
    recurrenceType: (task?.recurrence_type as RecurrenceType) || 'none',
    recurrenceConfig: parseRecurrenceConfig(task?.recurrence_config),
  };

  // Handle frequency change (from FrequencyPicker)
  const handleFrequencyChange = async (next: FrequencyValue) => {
    if (!task) return;

    // Recurrence needs a starting due date to anchor to — default to today
    // when the user configures a frequency before picking a date. Hours must
    // be zeroed before the dueDate is later serialized with toISOString(),
    // otherwise evening local time in negative UTC-offset zones rolls over
    // to tomorrow's date once converted to UTC.
    const needsDefaultDate = next.recurrenceType !== 'none' && !selectedDate;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const nextDate = needsDefaultDate ? today : selectedDate;
    if (needsDefaultDate) setSelectedDate(nextDate);

    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: nextDate ? nextDate.toISOString().split('T')[0] : task.due_date,
        time: selectedTime || task.time,
        recurrence_type: next.recurrenceType,
        recurrence_config: next.recurrenceConfig ? JSON.stringify(next.recurrenceConfig) : null,
        recurrence_until:
          next.recurrenceConfig?.until.type === 'onDate' ? next.recurrenceConfig.until.date ?? null : null,
      });
    } catch (error) {
      console.error('Failed to update task frequency:', error);
      if (needsDefaultDate) setSelectedDate(null);
    }
  };

  // Handle frequency clear (remove recurrence)
  const handleFrequencyClear = async () => {
    if (!task) return;

    try {
      await onUpdateTask(task.id, {
        title: title || task.title,
        description: task.description,
        priority: task.priority,
        category: task.category,
        completed: task.completed,
        dueDate: task.due_date,
        time: task.time,
        recurrence_type: 'none',
        recurrence_config: null,
        recurrence_until: null,
      });
    } catch (error) {
      console.error('Failed to clear task frequency:', error);
    }
  };

  // Format the date chip label based on local state
  const formatDateChip = () => {
    if (!selectedDate) return t('chips.setDate');
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const selected = new Date(selectedDate);
    selected.setHours(0, 0, 0, 0);
    
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    let dateText: string;
    if (selected.getTime() === today.getTime()) {
      dateText = t('time.today', { ns: 'common' });
    } else if (selected.getTime() === tomorrow.getTime()) {
      dateText = t('time.tomorrow', { ns: 'common' });
    } else {
      dateText = formatDate(selectedDate, 'dayMonth');
    }

    if (!selectedTime) return dateText;
    return t('chips.dateWithTime', { date: dateText, time: formatTime(selectedTime) || selectedTime });
  };

  // Always render the container, but show/hide content based on isOpen and task
  if (!task) {
    return null;
  }

  const headerClasses = [
    styles.header,
    isTitleMultiLine && styles.headerMultiLine,
  ].filter(Boolean).join(' ');

  // Chips: Date, Category, Priority, Recurrence, Reminders
  const chips = (
    <div className={styles.chipsContainer}>
      <div ref={dateChipRef} style={{ display: 'inline-flex' }}>
        <Chip
          label={formatDateChip()}
          icon={<Calendar size={16} weight="regular" />}
          size="medium"
          interactive
          active={showDatePicker || !!selectedDate || !!selectedTime}
          onClick={handleDateChipClick}
          onClear={selectedDate ? handleDateClear : undefined}
        />
      </div>

      {/* Date Picker Popover */}
      <TaskDatePicker
        isOpen={showDatePicker}
        onClose={() => setShowDatePicker(false)}
        selectedDate={selectedDate || undefined}
        onDateSelect={handleDateSelect}
        onTimeSelect={handleTimeSelect}
        selectedTime={selectedTime || undefined}
        anchorRef={dateChipRef}
      />
      <div ref={categoryChipRef} style={{ display: 'inline-flex' }}>
        <Chip
          label={getCategoryLabel(task.category) || t('chips.category')}
          icon={<Hash size={16} weight="regular" />}
          size="medium"
          interactive
          active={showCategoryPicker || !!task.category}
          onClick={() => setShowCategoryPicker(prev => !prev)}
          onClear={task.category ? handleCategoryClear : undefined}
        />
      </div>
      
      {/* Category Picker */}
      <CategoryPicker
        isOpen={showCategoryPicker}
        onClose={() => setShowCategoryPicker(false)}
        categories={mergedTaskCategories}
        selectedCategory={task.category || undefined}
        onSelectCategory={handleCategorySelect}
        onCreateCategory={handleCreateCategory}
        anchorRef={categoryChipRef}
      />
      
      <div ref={priorityChipRef} style={{ display: 'inline-flex' }}>
        <Chip
          label={task.priority ? getPriorityLabel(task.priority) : t('chips.priority')}
          icon={<Fire size={16} weight="regular" />}
          size="medium"
          interactive
          active={showPriorityPicker || !!task.priority}
          onClick={() => setShowPriorityPicker(prev => !prev)}
          onClear={task.priority ? handlePriorityClear : undefined}
        />
      </div>
      
      {/* Priority Picker */}
      <PriorityPicker
        isOpen={showPriorityPicker}
        onClose={() => setShowPriorityPicker(false)}
        selectedPriority={task.priority as Priority | undefined}
        onPrioritySelect={handlePrioritySelect}
        anchorRef={priorityChipRef}
      />

      <div ref={frequencyChipRef} style={{ display: 'inline-flex' }}>
        <Chip
          label={formatFrequencyChip(currentFrequency.recurrenceType, currentFrequency.recurrenceConfig) || t('chips.recurrence')}
          icon={<Repeat size={16} weight="regular" />}
          size="medium"
          interactive
          active={showFrequencyPicker || currentFrequency.recurrenceType !== 'none'}
          onClick={() => setShowFrequencyPicker((prev) => !prev)}
          onClear={currentFrequency.recurrenceType !== 'none' ? handleFrequencyClear : undefined}
        />
      </div>

      {/* Frequency Picker */}
      <FrequencyPicker
        isOpen={showFrequencyPicker}
        onClose={() => setShowFrequencyPicker(false)}
        anchorRef={frequencyChipRef}
        value={currentFrequency}
        onChange={handleFrequencyChange}
        baseDate={selectedDate || undefined}
      />

      <div ref={reminderChipRef} style={{ display: 'inline-flex' }}>
        <Chip
          label={formatRemindersChipLabel(reminders)}
          icon={<Bell size={16} weight="regular" />}
          size="medium"
          interactive
          active={reminders.length > 0 || showReminderPicker}
          onClick={() => setShowReminderPicker((prev) => !prev)}
          onClear={reminders.length > 0 ? handleRemindersClear : undefined}
        />
      </div>

      <ReminderPicker
        isOpen={showReminderPicker}
        onClose={() => setShowReminderPicker(false)}
        anchorRef={reminderChipRef}
        reminders={reminders}
        onChange={handleRemindersChange}
        taskDueDate={selectedDate}
        taskDueTime={selectedTime}
      />
    </div>
  );

  const versionsDialog = (
    <TaskDescriptionVersionsDialog
      isOpen={showVersions}
      onClose={() => setShowVersions(false)}
      versions={versions}
      restoringId={restoringId}
      onRestore={restoreVersion}
    />
  );

  if (variant === 'expanded') {
    const menuItems = [
      ...(onOpenChat && showCloseButton ? [{ label: t('sidebar.openAssistant'), onSelect: onOpenChat }] : []),
    ];

    // Same layout as the note page (NoteDetailView): full-width top bar over a
    // centered document column, all in one scroll area with faded edges.
    return (
      <div
        ref={pageRef}
        className={styles.page}
        role="complementary"
        aria-label={t('sidebar.ariaLabel')}
        data-peek-root
      >
        <div className={styles.topBar}>
          <TaskPeekToolbar
            variant="full"
            onClose={showCloseButton ? onClose : undefined}
            onToggleSize={onCollapse}
            peekMode={peekMode}
            onPeekModeChange={onPeekModeChange}
            onPrevious={onPrevious}
            onNext={onNext}
            showNavigation={showNavigation}
          />
          <div className={styles.topBarActions}>
            <TaskDetailsFooter task={task} />
            {versions.length > 0 && (
              <Tooltip label={t('descriptionVersions.open')} position="bottom">
                <Button
                  variant="secondary"
                  size="medium"
                  icon={ClockCounterClockwise}
                  iconPosition="icon-only"
                  aria-label={t('descriptionVersions.openAria')}
                  onClick={() => setShowVersions(true)}
                />
              </Tooltip>
            )}
            {onDelete && (
              <Tooltip label={t('actions.delete', { ns: 'common' })} position="bottom">
                <Button
                  variant="secondary"
                  size="medium"
                  icon={Trash}
                  iconPosition="icon-only"
                  aria-label={t('sidebar.deleteTask')}
                  onClick={handleDeleteClick}
                />
              </Tooltip>
            )}
            {menuItems.length > 0 && (
              <NoteActionsMenu triggerVariant="secondary" triggerSize="medium" items={menuItems} />
            )}
          </div>
        </div>

        <div className={styles.column}>
          <div className={styles.pageHeader}>
            <TaskCheckbox
              checked={task.completed}
              onChange={handleToggleCompletionClick}
              ariaLabel={task.completed ? t('checkbox.markIncomplete') : t('checkbox.markComplete')}
              celebrate
              size="large"
            />
            <textarea
              ref={titleAreaRef}
              className={styles.pageTitleInput}
              rows={1}
              value={titleDraft}
              aria-label={t('sidebar.titleLabel')}
              onFocus={() => setIsEditingTitle(true)}
              onChange={(e) => setTitleDraft(e.target.value.replace(/[\r\n]+/g, ' '))}
              onBlur={() => {
                if (skipTitleBlurSaveRef.current) {
                  skipTitleBlurSaveRef.current = false;
                  return;
                }
                void handleTitleSave();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  skipTitleBlurSaveRef.current = true;
                  handleTitleCancel();
                  e.currentTarget.blur();
                }
              }}
            />
          </div>

          {chips}

          <RichTextEditor
            content={description}
            onChange={handleDescriptionChange}
            onBlur={handleDescriptionSave}
            placeholder={t('sidebar.descriptionPlaceholder')}
            variant="document"
            ariaLabel={t('sidebar.descriptionLabel')}
          />
        </div>
        {versionsDialog}
      </div>
    );
  }

  return (
    <div 
      className={styles.sidebar}
      role="complementary"
      aria-label={t('sidebar.ariaLabel')}
      data-peek-root
    >
      {/* Peek toolbar (close, page size, default open, prev / next) + the assistant */}
      <div className={styles.peekBar}>
        <TaskPeekToolbar
          variant="side"
          onClose={onClose}
          onToggleSize={onExpand}
          peekMode={peekMode}
          onPeekModeChange={onPeekModeChange}
          onPrevious={onPrevious}
          onNext={onNext}
          showNavigation={showNavigation}
        />
        {onOpenChat && (
          <Tooltip label={t('sidebar.openAssistant')} position="bottom" showDelay={300}>
            <Button
              variant="ghost"
              size="small"
              icon={Sparkle}
              iconPosition="icon-only"
              onClick={onOpenChat}
              aria-label={t('sidebar.openAssistant')}
            />
          </Tooltip>
        )}
      </div>

      {/* Header + chips grouped as in Figma task details */}
      <div className={styles.topSection}>
      {/* Header: Checkbox + Title + Action Buttons (same flex row) */}
      <div className={headerClasses}>
        <div className={styles.titleContainer}>
          <TaskCheckbox
            checked={task.completed}
            onChange={handleToggleCompletionClick}
            ariaLabel={task.completed ? t('checkbox.markIncomplete') : t('checkbox.markComplete')}
            celebrate
            size="large"
          />
          {isEditingTitle ? (
            <input
              ref={titleInputRef}
              className={styles.titleInput}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                if (skipTitleBlurSaveRef.current) {
                  skipTitleBlurSaveRef.current = false;
                  return;
                }
                void handleTitleSave();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleTitleSave();
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  skipTitleBlurSaveRef.current = true;
                  handleTitleCancel();
                }
              }}
              aria-label={t('sidebar.titleLabel')}
            />
          ) : (
            <div
              className={styles.titleButton}
              onClick={handleTitleClick}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleTitleClick();
                }
              }}
              role="button"
              tabIndex={0}
              aria-label={t('sidebar.editTitle')}
            >
              <h2 ref={titleRef} className={styles.title}>{title || task.title}</h2>
            </div>
          )}
        </div>
      </div>

      {chips}
      </div>

      {/* Description - Rich Text Editor */}
      <div className={styles.textareaContainer}>
        <RichTextEditor
          content={description}
          onChange={handleDescriptionChange}
          onBlur={handleDescriptionSave}
          placeholder={t('sidebar.descriptionPlaceholder')}
          metaEnd={
            <TaskDetailsFooter
              task={task}
              onDelete={onDelete ? handleDeleteClick : undefined}
              onShowVersions={versions.length > 0 ? () => setShowVersions(true) : undefined}
            />
          }
        />
      </div>
      {versionsDialog}
    </div>
  );
}

