/**
 * TaskDetailsSidebar Component - Jarvi Web
 * 
 * Sidebar for viewing and editing task details
 * Following JarviDS design system from Figma
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Calendar, ClockCounterClockwise, Hash, Fire, Sparkle, Bell, Repeat, Trash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../../../contexts/AuthContext';
import type { RecurrenceType, TaskReminderDraft } from '@jarvi/shared';
import { useAutoSizeTextarea } from '../../../../hooks/useAutoSizeTextarea';
import { isComposing } from '../../../../lib/keyboard';
import { Task, useTasks } from '../../../../contexts/TaskContext';
import { calendarExportKey } from '../../../../contexts/taskRealtime';
import { useCategories, type Category } from '../../../../contexts/CategoryContext';
import { useMergedTaskCategories } from '../../../../hooks/useMergedTaskCategories';
import { CalendarExportSwitch } from '../CalendarExportSwitch';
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

export function TaskDetailsSidebar(props: TaskDetailsSidebarProps) {
  // Keep drafts across refreshes of this task, never across task switches.
  return <TaskDetails key={props.task?.id} {...props} />;
}

function TaskDetails({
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
  const { token, user } = useAuth();
  // Serialize only this task's preference, even across panel remounts.
  const client = useQueryClient();
  const mutationKey = [...calendarExportKey(user?.id), task?.id];
  const pendingExports = { mutationKey, status: 'pending' as const };
  const choices = useMutationState({
    filters: pendingExports,
    select: mutation => mutation.state.variables as boolean,
  });
  const calendarExport = useMutation({
    mutationKey,
    scope: { id: `calendar-export:${task?.id}` },
    mutationFn: async (value: boolean) => {
      if (!task || !token || task.user_id !== user?.id || localStorage.getItem('jarvi_token') !== token) return;
      await onUpdateTask(task.id, { calendar_export: value });
    },
    onError: () => {
      if (token && localStorage.getItem('jarvi_token') === token) toast.error(i18n.t('apps:googleCalendar.errors.settings'));
    },
  });
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editedTitle, setEditedTitle] = useState<string | null>(null);
  const titleDraft = editedTitle ?? task?.title ?? '';
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null);
  const description = descriptionDraft ?? task?.description ?? '';
  const pendingDescription = useRef<{ id: string; value: string; saving: boolean } | null>(null);
  const descSaveTimerRef = useRef<number | null>(null);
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
  const selectedDate = useMemo(() => parseDateString(task?.due_date), [task?.due_date]);
  const selectedTime = task?.time ?? '';
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showPriorityPicker, setShowPriorityPicker] = useState(false);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [showFrequencyPicker, setShowFrequencyPicker] = useState(false);
  const [showReminderPicker, setShowReminderPicker] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleAreaRef = useAutoSizeTextarea(titleDraft);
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

  // Save only text that was actually typed. A refresh can change every other
  // field while the editor is focused or the debounce is still pending.
  const handleDescriptionSave = useCallback(async () => {
    const draft = pendingDescription.current;
    if (!draft || draft.saving) return;
    draft.saving = true;
    if (descSaveTimerRef.current !== null) {
      window.clearTimeout(descSaveTimerRef.current);
      descSaveTimerRef.current = null;
    }
    try {
      await onUpdateTaskRef.current(draft.id, { description: draft.value });
      if (pendingDescription.current === draft) {
        pendingDescription.current = null;
        setDescriptionDraft(null);
      }
    } catch (error) {
      console.error('Failed to update task description:', error);
      draft.saving = false;
    }
  }, []);

  useEffect(() => () => { void handleDescriptionSave(); }, [handleDescriptionSave]);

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
  }, [task?.title, updateTitleLayout]);

  useEffect(() => {
    const el = titleRef.current;
    if (!el || isEditingTitle) return;

    const observer = new ResizeObserver(() => updateTitleLayout());
    observer.observe(el);
    return () => observer.disconnect();
  }, [isEditingTitle, task?.id, updateTitleLayout]);

  const handleDescriptionChange = useCallback((value: string) => {
    if (!task) return;
    const draft = value === (task.description ?? '') ? null : { id: task.id, value, saving: false };
    pendingDescription.current = draft;
    setDescriptionDraft(draft?.value ?? null);
    if (descSaveTimerRef.current !== null) window.clearTimeout(descSaveTimerRef.current);
    descSaveTimerRef.current = draft ? window.setTimeout(handleDescriptionSave, 1500) : null;
  }, [task, handleDescriptionSave]);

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
      if (e.key === 'Escape' && !e.isComposing) {
        // The versions dialog is on top: Escape closes it, not the task.
        if (showVersions) return;
        if (isEditingTitle) {
          e.preventDefault();
          skipTitleBlurSaveRef.current = true;
          setIsEditingTitle(false);
          setEditedTitle(null);
          return;
        }
        if (variant === 'expanded' && !showCloseButton) return;
        onClose();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, onClose, isEditingTitle, variant, showCloseButton, showVersions]);

  const handleTitleClick = () => {
    skipTitleBlurSaveRef.current = false;
    setIsEditingTitle(true);
  };

  const handleTitleCancel = () => {
    setIsEditingTitle(false);
    setEditedTitle(null);
  };

  const handleTitleSave = async () => {
    const title = editedTitle?.trim();
    handleTitleCancel();
    if (!task || !title || title === task.title) return;
    try {
      await onUpdateTask(task.id, { title });
    } catch (error) {
      console.error('Failed to update task title:', error);
    }
  };

  const handleTitleBlur = () => {
    if (skipTitleBlurSaveRef.current) {
      skipTitleBlurSaveRef.current = false;
      return;
    }
    void handleTitleSave();
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      // Keep Escape away from the panel and sheet while the IME handles it.
      e.stopPropagation();
      if (isComposing(e)) return;
      e.preventDefault();
      skipTitleBlurSaveRef.current = true;
      handleTitleCancel();
      e.currentTarget.blur();
    } else if (e.key === 'Enter' && !isComposing(e)) {
      e.preventDefault();
      e.currentTarget.blur();
    }
  };

  // Handle completion toggle
  const handleToggleCompletionClick = async () => {
    if (!task) return;
    await onToggleCompletion(task.id);
  };

  const handleDateClear = async () => {
    if (!task) return;
    try {
      await onUpdateTask(task.id, { dueDate: '', time: '' });
    } catch (error) {
      console.error('Failed to clear task date:', error);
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

  const handleDateSelect = async (date: Date | null) => {
    if (!task) return;
    if (!date) return handleDateClear();
    try {
      await onUpdateTask(task.id, { dueDate: date.toISOString().split('T')[0] });
    } catch (error) {
      console.error('Failed to update task date:', error);
    }
  };

  const handleTimeSelect = async (time: string | null) => {
    if (!task) return;
    try {
      await onUpdateTask(task.id, { time: time ?? '' });
    } catch (error) {
      console.error('Failed to update task time:', error);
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
      await onUpdateTask(task.id, { priority });
    } catch (error) {
      console.error('Failed to update task priority:', error);
    }
  };

  // Handle priority clear (remove priority)
  const handlePriorityClear = async () => {
    if (!task) return;

    try {
      await onUpdateTask(task.id, { priority: null });
    } catch (error) {
      console.error('Failed to clear task priority:', error);
    }
  };

  // Handle category selection
  const handleCategorySelect = async (cat: Category) => {
    if (!task) return;

    try {
      await onUpdateTask(task.id, { category: cat.name });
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
        await onUpdateTask(task.id, { category: newCategory.name });
      }
    } catch (error: any) {
      console.error('Failed to create category:', error);
    }
  };

  // Handle category clear
  const handleCategoryClear = async () => {
    if (!task) return;

    try {
      await onUpdateTask(task.id, { category: null });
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
    try {
      await onUpdateTask(task.id, {
        ...(needsDefaultDate && { dueDate: today.toISOString().split('T')[0] }),
        recurrence_type: next.recurrenceType,
        recurrence_config: next.recurrenceConfig ? JSON.stringify(next.recurrenceConfig) : null,
        recurrence_until:
          next.recurrenceConfig?.until.type === 'onDate' ? next.recurrenceConfig.until.date ?? null : null,
      });
    } catch (error) {
      console.error('Failed to update task frequency:', error);
    }
  };

  // Handle frequency clear (remove recurrence)
  const handleFrequencyClear = async () => {
    if (!task) return;

    try {
      await onUpdateTask(task.id, {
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
  const calendarSwitch = selectedDate && task.source !== 'google_calendar' && (
    <CalendarExportSwitch
      checked={choices[choices.length - 1] ?? Boolean(task.calendar_export ?? true)}
      onChange={value => {
        // The second click can arrive before React renders the first one.
        const latest = client.getMutationCache().findAll(pendingExports).pop()?.state.variables;
        calendarExport.mutate(typeof latest === 'boolean' ? !latest : value);
      }}
    />
  );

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
              onChange={(e) => setEditedTitle(e.target.value.replace(/[\r\n]+/g, ' '))}
              onBlur={handleTitleBlur}
              onKeyDown={handleTitleKeyDown}
            />
          </div>

          {chips}
          {calendarSwitch}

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
              onChange={(e) => setEditedTitle(e.target.value)}
              onBlur={handleTitleBlur}
              onKeyDown={handleTitleKeyDown}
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
              <h2 ref={titleRef} className={styles.title}>{task.title}</h2>
            </div>
          )}
        </div>
      </div>

      {chips}
      {calendarSwitch}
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

