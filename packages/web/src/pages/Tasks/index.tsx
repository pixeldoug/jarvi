/**
 * Tasks Page
 * 
 * Main tasks page with categorized sections and drag-and-drop support
 */

import { useState, useMemo, useCallback, memo, useEffect, useRef, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useFormat } from '../../i18n';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { MOBILE_BREAKPOINT } from '../../components/layout/MainLayout/MainLayout';
import { BottomSheet, SegmentedControl, type SegmentedControlItem } from '../../components/ui';
import { ArrowsInLineVertical, ArrowsOutLineVertical, FunnelSimple, Checks, Kanban, CalendarDots, CardsThree, Tray } from '@phosphor-icons/react';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../contexts/AuthContext';
import { useTasks, Task } from '../../contexts/TaskContext';
import type { ToolCallData, ChatAttachment, ChatMessageData } from '../../hooks/useChatStream';
import { consumeOnboardingChatSeed, buildOnboardingChatMessages } from '../../lib/onboardingChatSeed';
import {
  buildChoicePreviewMessages,
  isChoicePreviewRequested,
} from '../../lib/choiceUiInstrumentation';
import { mergeAttachmentsIntoDescription, buildAiTaskDescription } from '../../utils/chatAttachments';
import { taskDescriptionVersionsQueryKey } from '../../lib/taskDescriptionVersionsApi';
import { CalendarView, PendingTaskCard, TaskItem, TaskDetailsSidebar, PendingTaskDetailsSidebar, getCategoryLabel } from '../../components/features/tasks';
import type { PendingTask } from '../../hooks/usePendingTasks';
import { AIChatPanel } from '../../components/features/tasks/AIChatPanel';
import { MainLayout } from '../../components/layout';
import { Sidebar, ListType } from '../../components/layout/Sidebar';
import type { SettingsPage, TasksNavigationState } from '../../components/layout/Sidebar';
import type { TaskPeekMode } from '../../components/features/tasks/TaskDetailsSidebar';
import { Button, TaskCreationData, Collapsible, Tooltip } from '../../components/ui';
import { toast } from '../../components/ui/Sonner';
import { formatRecurrenceSchedule } from '../../lib/utils';
import { FilterMenu } from '../../components/features/tasks/FilterMenu/FilterMenu';
import { OverdueRecapScreen, useOverdueRecap } from '../../components/features/tasks/OverdueRecap';
import {
  applyTaskFilters,
  countActiveFilters,
  EMPTY_TASK_FILTERS,
  type TaskFilters,
} from '../../lib/taskFilters';
import { TaskEmptyState } from '../../components/features/tasks/EmptyState';
import { useMergedTaskCategories } from '../../hooks/useMergedTaskCategories';
import { usePendingTasks } from '../../hooks/usePendingTasks';
import { motion, AnimatePresence, animate } from 'motion/react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  Collision,
  CollisionDetection,
  DragEndEvent,
  DragMoveEvent,
  DragOverlay,
  DragStartEvent,
  MeasuringConfiguration,
  PointerSensorOptions,
  UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { useDroppable } from '@dnd-kit/core';
import styles from './Tasks.module.css';

/**
 * Weeks start on the locale's first weekday (`getWeekStartsOn`: Monday in
 * pt-BR, Sunday in en-US). `weekStartsOn` is 0 = Sunday … 6 = Saturday.
 */
function daysSinceWeekStart(date: Date, weekStartsOn: number): number {
  return (date.getDay() - weekStartsOn + 7) % 7;
}

/**
 * Calcula os limites da próxima semana do calendário.
 * "Semana que vem" = o próximo início de semana (segunda-feira em pt-BR)
 * até o fim dessa semana (inclusive).
 * Retorna strings no formato YYYY-MM-DD para comparação.
 */
function getNextWeekBounds(today: Date, weekStartsOn: number): { start: string; end: string } {
  // Se hoje é o primeiro dia da semana, o próximo início é em 7 dias
  const daysUntilNextWeekStart = 7 - daysSinceWeekStart(today, weekStartsOn);

  const nextWeekStart = new Date(today);
  nextWeekStart.setDate(today.getDate() + daysUntilNextWeekStart);

  // O início da semana seguinte, para comparação exclusiva (< endStr)
  const weekStartAfterNextWeek = new Date(nextWeekStart);
  weekStartAfterNextWeek.setDate(nextWeekStart.getDate() + 7);

  return {
    start: nextWeekStart.toISOString().split('T')[0],
    end: weekStartAfterNextWeek.toISOString().split('T')[0],
  };
}

/**
 * Calcula o intervalo de "esta semana" para tarefas futuras:
 * do dia depois de amanhã até antes do próximo início de semana.
 */
function getCurrentWeekUpcomingBounds(today: Date, weekStartsOn: number): { start: string; end: string } {
  const dayAfterTomorrow = new Date(today);
  dayAfterTomorrow.setDate(today.getDate() + 2);

  const { start: nextWeekStartStr } = getNextWeekBounds(today, weekStartsOn);

  return {
    start: dayAfterTomorrow.toISOString().split('T')[0],
    end: nextWeekStartStr,
  };
}

/**
 * Retorna o intervalo da semana atual (7 dias a partir do início da semana),
 * como strings YYYY-MM-DD para comparação.
 * O `end` é exclusivo (início da semana seguinte).
 */
function getCurrentWeekBounds(today: Date, weekStartsOn: number): { start: string; end: string } {
  const weekStart = new Date(today);
  weekStart.setDate(today.getDate() - daysSinceWeekStart(today, weekStartsOn));
  weekStart.setHours(0, 0, 0, 0);

  const nextWeekStart = new Date(weekStart);
  nextWeekStart.setDate(weekStart.getDate() + 7);

  return {
    start: weekStart.toISOString().split('T')[0],
    end: nextWeekStart.toISOString().split('T')[0],
  };
}

/**
 * Retorna os 7 dias da semana atual, a partir do início da semana,
 * como objetos Date normalizados à meia-noite local.
 */
function getCurrentWeekDays(today: Date, weekStartsOn: number): Date[] {
  const { start } = getCurrentWeekBounds(today, weekStartsOn);
  const weekStart = new Date(`${start}T00:00:00`);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    return d;
  });
}

function getLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}


// ── Module-level constants (stable, never recreated) ─────────────────────────

/** Default open/collapsed state for every section in the all-view. */
/** How a task opens from the list (the peek toolbar's switch), kept per browser */
const TASK_PEEK_MODE_KEY = 'jarvi_task_peek_mode';

function readTaskPeekMode(): TaskPeekMode {
  try {
    return localStorage.getItem(TASK_PEEK_MODE_KEY) === 'full' ? 'full' : 'side';
  } catch {
    return 'side';
  }
}

/** The list's sections in screen order, for the peek toolbar's prev / next */
const PEEK_NAVIGATION_SECTIONS = [
  ['vencidas', 'vencidas'],
  ['hoje', 'hoje'],
  ['amanha', 'amanha'],
  ['estaSemana', 'esta-semana'],
  ['proximaSemana', 'proxima-semana'],
  ['maisTarde', 'mais-tarde'],
  ['semData', 'sem-data'],
  ['completadas', 'completadas'],
] as const;

type GroupKey = (typeof PEEK_NAVIGATION_SECTIONS)[number][0];

/** List group id (`sectionId`) → its key in `categorizedTasks` */
const GROUP_KEY_BY_SECTION_ID: Record<string, GroupKey> = Object.fromEntries(
  PEEK_NAVIGATION_SECTIONS.map(([key, sectionId]) => [sectionId, key]),
);

/** Manually ordered tasks first (drag and drop), then the rest in date order */
function byManualOrder(tasks: Task[]): Task[] {
  const order = (task: Task) => task.sort_order ?? Number.MAX_VALUE;
  return [...tasks].sort((a, b) => order(a) - order(b));
}

/** "Hoje" keeps its completed tasks at the end */
function completedLast(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => Number(a.completed) - Number(b.completed));
}

/** Where a dragged task lands: in `sectionId`, right before `beforeTaskId` (null = at the end) */
type DropTarget = { sectionId: string; beforeTaskId: string | null };

/**
 * How far from a group the pointer may go and still drop in it: beside it,
 * the drag handles' gutter; above or below, the gap between groups. Farther
 * away, releasing cancels the drag.
 */
const DROP_GUTTER_PX = 48;

/**
 * The drop target follows the pointer, not the dragged card: the group under
 * the pointer (or the nearest one above or below it), then a spot in its rows.
 * Within its own group the task takes the place of the row the pointer enters
 * (above it when moving up, below it when moving down); coming from another
 * group, it goes before the first row whose middle is below the pointer.
 *
 * Within its group the row under the pointer is reported as `over`, so the
 * sortable list moves the task there live (verticalListSortingStrategy places
 * it exactly like this target). Rects are measured without the rows' own
 * transforms, so they stay those of the list before the drag.
 */
const pointerDropCollision: CollisionDetection = ({
  active,
  collisionRect,
  droppableContainers,
  droppableRects,
  pointerCoordinates,
}) => {
  const point = pointerCoordinates ?? {
    x: collisionRect.left + collisionRect.width / 2,
    y: collisionRect.top + collisionRect.height / 2,
  };

  let group: { id: UniqueIdentifier; distance: number } | null = null;
  for (const container of droppableContainers) {
    if (!container.data.current?.isGroup) continue;
    const rect = droppableRects.get(container.id);
    if (!rect || point.x < rect.left - DROP_GUTTER_PX || point.x > rect.right + DROP_GUTTER_PX) continue;
    const distance = Math.max(rect.top - point.y, point.y - rect.bottom, 0);
    if (distance > DROP_GUTTER_PX) continue;
    if (!group || distance < group.distance) group = { id: container.id, distance };
  }
  if (!group) return [];

  const rows = droppableContainers
    .filter((container) => container.data.current?.task && container.data.current.section === group.id)
    .flatMap((container) => {
      const rect = droppableRects.get(container.id);
      return rect ? [{ id: String(container.id), top: rect.top, bottom: rect.bottom }] : [];
    })
    .sort((a, b) => a.top - b.top);
  const origin = rows.findIndex((row) => row.id === active.id);

  let insertAt: number;
  let overRowId: string | null = null;
  if (origin === -1) {
    insertAt = rows.findIndex((row) => (row.top + row.bottom) / 2 > point.y);
    if (insertAt === -1) insertAt = rows.length;
  } else {
    // The row under the pointer, each row owning half of the gaps around it
    let over = rows.length - 1;
    for (let i = 0; i < rows.length - 1; i++) {
      if (point.y < (rows[i].bottom + rows[i + 1].top) / 2) {
        over = i;
        break;
      }
    }
    insertAt = over < origin ? over : over + 1;
    overRowId = rows[over].id;
  }
  const before = rows.slice(insertAt).find((row) => row.id !== active.id);

  return [{ id: overRowId ?? group.id, data: { sectionId: String(group.id), beforeTaskId: before?.id ?? null } }];
};

function readDropTarget(collisions: Collision[] | null): DropTarget | null {
  const first = collisions?.[0];
  if (!first?.data) return null;
  return { sectionId: first.data.sectionId, beforeTaskId: first.data.beforeTaskId ?? null };
}

/** The group's task ids, in order, once `task` is dropped at `target` */
function dropOrder(groupKey: GroupKey, groupTasks: Task[], task: Task, target: DropTarget): string[] {
  const placed = groupTasks.filter((t) => t.id !== task.id);
  const index = target.beforeTaskId ? placed.findIndex((t) => t.id === target.beforeTaskId) : -1;
  placed.splice(index === -1 ? placed.length : index, 0, task);
  return (groupKey === 'hoje' ? completedLast(placed) : placed).map((t) => t.id);
}

const isOnDragHandle = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('[data-drag-handle]');

/** Controls inside a row keep their own press (typing, ticking, picking a date or category) */
const ROW_CONTROLS =
  'input, textarea, button, select, a[href], [role="button"], [contenteditable="true"], ' +
  '[data-date-chip], [data-category-chip], [data-frequency-chip]';

/**
 * A press anywhere on a row can pick the task up: on its handle at once, with
 * any pointer; elsewhere by holding the mouse button (a quick click still
 * opens the task). Touch only drags from the handle: a press on the row
 * scrolls the list.
 */
class TaskRowPointerSensor extends PointerSensor {
  static activators = [{
    eventName: 'onPointerDown' as const,
    handler: (event: React.PointerEvent, options: PointerSensorOptions) => {
      const { target, pointerType } = event.nativeEvent;
      const onRow =
        pointerType === 'mouse' && target instanceof Element && !target.closest(ROW_CONTROLS);
      return (isOnDragHandle(target) || onRow) && PointerSensor.activators[0].handler(event, options);
    },
  }];
}

const TASK_ROW_POINTER_OPTIONS: PointerSensorOptions = {
  activationConstraint: { delay: 200, tolerance: 5 },
  bypassActivationConstraint: ({ event }) => isOnDragHandle(event.target),
};

/** Rows measured mid-animation (a drop just before, a refetch) are corrected while dragging */
const DROP_MEASURING: MeasuringConfiguration = { droppable: { frequency: 100 } };

/** Marks the copy of a task dragged in from another group among a group's rows */
const DROP_PLACEHOLDER = Symbol('drop-placeholder');

const ALL_SECTIONS_OPEN: Record<string, boolean> = {
  integracoes: true,
  vencidas: false,
  hoje: true,
  amanha: true,
  'esta-semana': false,
  'proxima-semana': true,
  'mais-tarde': false,
  'algum-dia': false,
  'sem-data': true,
  completadas: false,
};

type TasksViewMode = 'list' | 'week' | 'month';

/** Lista / Semana / Mês switch: same compact SegmentedControl as the note tabs (labels resolved in render) */
const TASKS_VIEW_ITEMS = [
  { value: 'list', labelKey: 'page.views.list', icon: Checks },
  { value: 'week', labelKey: 'page.views.week', icon: Kanban },
  { value: 'month', labelKey: 'page.views.month', icon: CalendarDots },
] as const satisfies ReadonlyArray<{ value: TasksViewMode; labelKey: string; icon: SegmentedControlItem<TasksViewMode>['icon'] }>;

/** Header title of each list (all-view and calendar are "Tarefas") */
const LIST_NAME_KEYS = {
  all: 'page.listNames.all',
  important: 'page.listNames.important',
  today: 'page.listNames.today',
  tomorrow: 'page.listNames.tomorrow',
  week: 'page.listNames.week',
  // Calendar is a view of "Tarefas" (Lista / Calendário switch)
  later: 'page.listNames.all',
  noDate: 'page.listNames.noDate',
  overdue: 'page.listNames.overdue',
  recurring: 'page.listNames.recurring',
  completed: 'page.listNames.completed',
} as const satisfies Record<ListType, string>;

/** Every `ListType`, so router state from other pages can be validated. */
const LIST_TYPES: Record<ListType, true> = {
  all: true,
  important: true,
  today: true,
  tomorrow: true,
  week: true,
  later: true,
  noDate: true,
  overdue: true,
  recurring: true,
  completed: true,
};

const isListType = (value: unknown): value is ListType =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(LIST_TYPES, value);

const nonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null;

/**
 * Initial view requested by another page through router state (the Sidebar on
 * /notes or /apps navigates here with `{ tasksView | tasksCategory }`).
 * Mirrors the Sidebar handlers: a category implies the 'all' list.
 */
function readTasksNavigationState(locationState: unknown): {
  list: ListType;
  categoryName: string | null;
} {
  const state = (
    locationState && typeof locationState === 'object' ? locationState : {}
  ) as TasksNavigationState;
  const categoryName = nonEmptyString(state.tasksCategory);
  const list = !categoryName && isListType(state.tasksView) ? state.tasksView : 'all';
  return { list, categoryName };
}


// ─────────────────────────────────────────────────────────────────────────────

/** The full-screen task card leaving: back into the right panel (fade) or closed (slide) */
const CENTER_CARD_VARIANTS = {
  leaving: (toPanel: boolean) =>
    toPanel ? { opacity: 0, transition: { duration: 0.16 } } : { x: 60 },
};

export function Tasks() {
  const { user } = useAuth();
  const { t } = useTranslation(['tasks', 'common']);
  const { weekStartsOn, formatDate } = useFormat();
  const location = useLocation();
  const navigate = useNavigate();
  // Read once on mount; later state changes (e.g. onboarding seed) don't reset the view.
  const [initialView] = useState(() => readTasksNavigationState(location.state));
  const [selectedList, setSelectedList] = useState<ListType>(initialView.list);
  const [selectedCategoryName, setSelectedCategoryName] = useState<string | null>(
    initialView.categoryName
  );
  // Ref forwarded to MainLayout's .mainBody — used as IntersectionObserver root
  const mainBodyRef = useRef<HTMLDivElement>(null);

  const [activeTask, setActiveTask] = useState<Task | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  /** Set for the render that commits a reorder: the rows are already in place */
  const [isCommittingReorder, setIsCommittingReorder] = useState(false);
  /**
   * A reorder just dropped, shown in the same render as the drop: the tasks
   * query only catches up a tick later, and the rows would flash back to
   * their old spots in between
   */
  const [droppedGroupOrder, setDroppedGroupOrder] = useState<{ groupKey: GroupKey; ids: string[] } | null>(null);
  const [movingTask, setMovingTask] = useState<{ taskId: string; fromSection: string; toSection: string } | null>(null);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [selectedPendingTask, setSelectedPendingTask] = useState<PendingTask | null>(null);
  const [expandedFromList, setExpandedFromList] = useState(false);
  /** Keeps task details in the center column after closing task-mode chat (split view). */
  const [taskPinnedInCenter, setTaskPinnedInCenter] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [chatMode, setChatMode] = useState<'task' | 'general'>('general');
  const [chatInitialMessage, setChatInitialMessage] = useState<string | undefined>(undefined);
  const [chatInitialAttachments, setChatInitialAttachments] = useState<ChatAttachment[] | undefined>(undefined);
  const [chatSeededMessages, setChatSeededMessages] = useState<ChatMessageData[] | undefined>(undefined);
  const [chatKey, setChatKey] = useState(0);
  const onboardingChatOpenedRef = useRef(false);
  const choicePreviewOpenedRef = useRef(false);
  const [onboardingChatReveal, setOnboardingChatReveal] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(ALL_SECTIONS_OPEN);
  const [weekSectionOpen, setWeekSectionOpen] = useState<Record<string, boolean>>({});
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [activeFilters, setActiveFilters] = useState<TaskFilters>(EMPTY_TASK_FILTERS);
  const filterAnchorRef = useRef<HTMLDivElement>(null);
  const [calendarView, setCalendarView] = useState<'week' | 'month'>('week');
  const [calendarAnchorDate, setCalendarAnchorDate] = useState(() => getLocalDateKey(new Date()));
  const [isCalendarInboxOpen, setIsCalendarInboxOpen] = useState(false);

  const showTaskInCenter =
    !!selectedTask &&
    (taskPinnedInCenter || expandedFromList || (isChatOpen && chatMode === 'task'));
  const hasRightPanelContent =
    isChatOpen || !!selectedPendingTask || (!!selectedTask && !showTaskInCenter);

  const isNarrowViewport = useMediaQuery('(max-width: 1440px)');
  const isCompactHeader =
    useMediaQuery('(max-width: 824px)') || (isNarrowViewport && hasRightPanelContent);
  const isMobile = useMediaQuery(MOBILE_BREAKPOINT);
  // Mobile-only: chat overlay opens on top of the task-details bottom sheet
  const [isMobileChatOverlayOpen, setIsMobileChatOverlayOpen] = useState(false);
  const openSettingsRef = useRef<((page: SettingsPage) => void) | null>(null);


  const queryClient = useQueryClient();
  const isFetchingTasks = useIsFetching({ queryKey: ['tasks'] }) > 0;
  const {
    tasks,
    isLoading, 
    error, 
    createTask,
    toggleTaskCompletion, 
    updateTask,
    deleteTask,
    undoDeleteTask,
    setTasksOrder,
  } = useTasks();

  const mergedTaskCategories = useMergedTaskCategories();
  const {
    pendingTasks,
    isLoading: isPendingTasksLoading,
    error: pendingTasksError,
    confirm: confirmPendingTask,
    reject: rejectPendingTask,
    update: updatePendingTask,
  } = usePendingTasks();

  useEffect(() => {
    // Keep selectedTask completion in sync with global tasks state
    if (!selectedTask) return;
    const taskInState = tasks.find(t => t.id === selectedTask.id);
    if (!taskInState) return;
    if (taskInState.completed !== selectedTask.completed) {
      setSelectedTask(prev => {
        if (!prev || prev.id !== selectedTask.id) return prev;
        return { ...prev, completed: taskInState.completed };
      });
    }
  }, [tasks, selectedTask]);

  // DnD sensors
  const sensors = useSensors(
    useSensor(TaskRowPointerSensor, TASK_ROW_POINTER_OPTIONS),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleUpdateTask = async (taskId: string, taskData: any) => {
    await updateTask(taskId, taskData, false);
    // Update selectedTask if it's the one being updated
    if (selectedTask?.id === taskId) {
      setSelectedTask(prev => {
        if (!prev) return null;
        return {
          ...prev,
          title: taskData.title ?? prev.title,
          description: taskData.description ?? prev.description,
          priority: taskData.priority !== undefined ? taskData.priority : prev.priority,
          category: taskData.category !== undefined ? taskData.category : prev.category,
          completed: taskData.completed ?? prev.completed,
          due_date: taskData.dueDate !== undefined ? taskData.dueDate : prev.due_date,
          time: taskData.time !== undefined ? taskData.time : prev.time,
          recurrence_type: taskData.recurrence_type !== undefined ? taskData.recurrence_type : prev.recurrence_type,
          recurrence_config: taskData.recurrence_config !== undefined ? taskData.recurrence_config : prev.recurrence_config,
          recurrence_until: taskData.recurrence_until !== undefined ? taskData.recurrence_until : prev.recurrence_until,
        };
      });
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    try {
      const deletedTask = await deleteTask(taskId, false);
      
      if (deletedTask) {
        // Close TaskDetailsSidebar if the deleted task is currently open
        if (selectedTask?.id === taskId) {
          setSelectedTask(null);
        }
        
        // Store reference to deleted task for use in callbacks
        const taskToRestore = deletedTask;
        
        // Show toast with undo button
        toast.success(t('page.toast.deleted'), {
          hasButton: true,
          action: {
            label: t('common:actions.undo'),
            onClick: async () => {
              try {
                // The restored task is a new one, with its own id
                const restoredTask = await undoDeleteTask(taskToRestore.id);
                if (restoredTask) {
                  // Show toast with view button
                  toast.success(t('page.toast.restored'), {
                    hasButton: true,
                    action: {
                      label: t('page.toast.view'),
                      onClick: () => {
                        setSelectedTask(restoredTask);
                      },
                    },
                  });
                }
              } catch (error) {
                console.error('Failed to restore task:', error);
              }
            },
          },
        });
      }
    } catch (error) {
      console.error('Failed to delete task:', error);
    }
  };

  const dismissChatForTaskPanel = useCallback(() => {
    setIsChatOpen(false);
    setChatInitialMessage(undefined);
    setChatInitialAttachments(undefined);
    setChatSeededMessages(undefined);
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
  }, []);

  const handleTaskClick = (task: Task) => {
    // Keep an open chat on the right; open task details in the center column
    // (over the list) instead of replacing the conversation panel.
    if (isChatOpen) {
      setExpandedFromList(false);
      setTaskPinnedInCenter(true);
    } else if (taskPeekMode === 'full') {
      // The peek toolbar's "Página inteira": tasks open as a full page
      setExpandedFromList(true);
    }
    setSelectedTask(task);
    setSelectedPendingTask(null);
  };

  const handleToggleCompletion = async (taskId: string) => {
    if (selectedTask?.id === taskId) {
      setSelectedTask(prev => (prev ? { ...prev, completed: !prev.completed } : prev));
    }

    const nextOccurrence = await toggleTaskCompletion(taskId);
    if (!nextOccurrence) return;

    const schedule = formatRecurrenceSchedule(nextOccurrence.due_date, nextOccurrence.time);
    const label = schedule
      ? t('page.toast.recurrenceNext', { schedule })
      : t('page.toast.recurrenceCreated');

    toast.success(label, {
      duration: 3500,
      hasButton: true,
      action: {
        label: t('page.toast.view'),
        onClick: () => handleTaskClick(nextOccurrence),
      },
    });
  };

  const handleDialogClose = () => {
    setSelectedTask(null);
    setSelectedPendingTask(null);
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
    setIsChatOpen(false);
  };

  const handlePendingTaskClick = (task: PendingTask) => {
    if (isChatOpen) dismissChatForTaskPanel();
    setSelectedPendingTask((prev) => (prev?.id === task.id ? null : task));
    setSelectedTask(null);
  };

  const handlePendingTaskSidebarClose = () => {
    setSelectedPendingTask(null);
  };

  const handleTaskDetailsCenterClose = useCallback(() => {
    setSelectedTask(null);
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
    if (chatMode === 'task') {
      setIsChatOpen(false);
    }
  }, [chatMode]);

  // Expanding a task's details to full screen (and back) morphs the card
  // between the right panel and the main card instead of sliding one out and
  // another in: the panel leaves at once (MainLayout `morph`), and the center
  // card is revealed from where the panel was (`revealCenterCard`).
  const [isDetailsMorphing, setIsDetailsMorphing] = useState(false);
  const detailsMorphTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rightDetailsPanelRef = useRef<HTMLDivElement>(null);
  /** The right panel's screen box when expanding, read once by the center card */
  const detailsExpandOriginRef = useRef<{ left: number; right: number } | null>(null);

  const startDetailsMorph = useCallback(() => {
    setIsDetailsMorphing(true);
    if (detailsMorphTimerRef.current) clearTimeout(detailsMorphTimerRef.current);
    detailsMorphTimerRef.current = setTimeout(() => setIsDetailsMorphing(false), 450);
  }, []);

  useEffect(() => () => {
    if (detailsMorphTimerRef.current) clearTimeout(detailsMorphTimerRef.current);
  }, []);

  const handleExpandTaskDetails = useCallback(() => {
    const panel = rightDetailsPanelRef.current?.getBoundingClientRect();
    detailsExpandOriginRef.current = panel ? { left: panel.left, right: panel.right } : null;
    startDetailsMorph();
    setExpandedFromList(true);
    setTaskPinnedInCenter(false);
  }, [startDetailsMorph]);

  const handleCollapseTaskDetails = useCallback(() => {
    startDetailsMorph();
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
  }, [startDetailsMorph]);

  const [taskPeekMode, setTaskPeekMode] = useState<TaskPeekMode>(readTaskPeekMode);

  /** The peek toolbar's switch: the default for the next tasks, and this one moves now */
  const handlePeekModeChange = useCallback((mode: TaskPeekMode) => {
    setTaskPeekMode(mode);
    try {
      localStorage.setItem(TASK_PEEK_MODE_KEY, mode);
    } catch {
      // Kept for this page load only
    }
    if (isChatOpen) return;
    if (mode === 'full' && !expandedFromList) handleExpandTaskDetails();
    if (mode === 'side' && expandedFromList) handleCollapseTaskDetails();
  }, [isChatOpen, expandedFromList, handleExpandTaskDetails, handleCollapseTaskDetails]);

  /**
   * The center card mounts at its full size; a clip shaped like the panel it
   * came from opens up to the whole card, so it grows out of the panel without
   * scaling (and squashing) its content.
   */
  const revealCenterCard = useCallback((card: HTMLDivElement | null) => {
    const origin = detailsExpandOriginRef.current;
    if (!card || !origin) return;
    detailsExpandOriginRef.current = null;
    const box = card.getBoundingClientRect();
    const left = Math.min(Math.max(origin.left - box.left, 0), box.width);
    const right = Math.min(Math.max(box.right - origin.right, 0), box.width - left);
    void animate(
      card,
      { clipPath: [`inset(0px ${right}px 0px ${left}px round 18px)`, 'inset(0px 0px 0px 0px round 18px)'] },
      { duration: 0.36, ease: [0.4, 0, 0.2, 1] },
    );
  }, []);

  const handleOpenChatFromTask = useCallback(() => {
    if (isMobile) {
      // On mobile: open chat as a second overlay on top of task details
      setChatMode('task');
      setIsMobileChatOverlayOpen(true);
    } else {
      setExpandedFromList(false);
      setTaskPinnedInCenter(true);
      setChatMode('task');
      setIsChatOpen(true);
    }
  }, [isMobile]);

  // Row right-click menu → "Perguntar pra Jarvi": the task-mode chat about
  // that task, as from its details (a fresh panel for the new task).
  const handleAskJarviAboutTask = useCallback((task: Task) => {
    setSelectedTask(task);
    setSelectedPendingTask(null);
    setChatKey((k) => k + 1);
    handleOpenChatFromTask();
  }, [handleOpenChatFromTask]);

  const handleCloseMobileChatOverlay = useCallback(() => {
    setIsMobileChatOverlayOpen(false);
  }, []);

  const handleOpenChatGeneral = useCallback((text?: string, attachments?: ChatAttachment[]) => {
    setChatMode('general');
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
    setChatSeededMessages(undefined);
    if (text || (attachments && attachments.length > 0)) {
      // Force a fresh panel so the initial message is always sent cleanly
      setChatKey((k) => k + 1);
      setChatInitialMessage(text);
      setChatInitialAttachments(attachments && attachments.length > 0 ? attachments : undefined);
    }
    setIsChatOpen(true);
  }, []);

  const handleCloseChat = useCallback(() => {
    setIsChatOpen(false);
    setOnboardingChatReveal(false);
    setChatInitialMessage(undefined);
    setChatInitialAttachments(undefined);
    setChatSeededMessages(undefined);
  }, []);

  useEffect(() => {
    if (!user?.id || onboardingChatOpenedRef.current) return;
    const seed = consumeOnboardingChatSeed(user.id, location.state);
    if (!seed) return;
    onboardingChatOpenedRef.current = true;
    setOnboardingChatReveal(true);
    setChatMode('general');
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
    setChatInitialMessage(undefined);
    setChatInitialAttachments(undefined);
    setChatSeededMessages(buildOnboardingChatMessages(seed));
    setChatKey((k) => k + 1);
    setIsChatOpen(true);
    setOpenSections((prev) => ({ ...prev, 'sem-data': true }));
    void queryClient.invalidateQueries({ queryKey: ['tasks'] });
  }, [user?.id, location.state, queryClient]);

  // `{ openTaskId }` router state (a note's "Tarefa" marker): once tasks are
  // loaded, open that task's details like a row click, then drop the state so
  // a refresh doesn't reopen it. A task created moments ago may still be on
  // its way (tasks refetching): wait for it. Unknown id → nothing opens.
  // Handled once per navigation, not per id: picking the same task again
  // (e.g. from search, after closing it) opens it again.
  const openTaskIdFromState = nonEmptyString(
    (location.state as TasksNavigationState | null)?.openTaskId,
  );
  const handledOpenTaskNavigationRef = useRef<string | null>(null);
  useEffect(() => {
    if (!openTaskIdFromState || isLoading) return;
    if (handledOpenTaskNavigationRef.current === location.key) return;
    const task = tasks.find((t) => t.id === openTaskIdFromState);
    if (!task && isFetchingTasks) return;
    handledOpenTaskNavigationRef.current = location.key;
    if (task) handleTaskClick(task);
    const { openTaskId: _handled, ...rest } = location.state as TasksNavigationState;
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: Object.keys(rest).length > 0 ? rest : null,
    });
  }, [openTaskIdFromState, location.key, isLoading, isFetchingTasks, tasks]);

  // Recap das tarefas vencidas: opens on its own (once a day) only over an
  // idle page — not over the onboarding chat, a deep link, or a task or chat
  // the user already has open.
  const overdueRecap = useOverdueRecap({
    canAutoOpen:
      !onboardingChatOpenedRef.current &&
      !choicePreviewOpenedRef.current &&
      !openTaskIdFromState &&
      !isChatOpen &&
      !selectedTask &&
      !selectedPendingTask &&
      !isMobileChatOverlayOpen,
  });

  const handleOpenOverdueRecap = () => {
    // The task panel listens for Escape too; it would close under the Recap.
    setSelectedTask(null);
    setSelectedPendingTask(null);
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
    overdueRecap.open('button');
  };

  useEffect(() => {
    if (choicePreviewOpenedRef.current || onboardingChatOpenedRef.current) return;
    if (!isChoicePreviewRequested()) return;
    choicePreviewOpenedRef.current = true;
    setChatMode('general');
    setExpandedFromList(false);
    setTaskPinnedInCenter(false);
    setChatInitialMessage(undefined);
    setChatInitialAttachments(undefined);
    setChatSeededMessages(buildChoicePreviewMessages());
    setChatKey((k) => k + 1);
    setIsChatOpen(true);
  }, [location.search]);

  // Closes whichever panel is currently shown in the right slot. Used by the
  // mobile bottom sheet (backdrop click / drag-to-close).
  const handleRightPanelClose = useCallback(() => {
    if (isChatOpen) {
      handleCloseChat();
    } else if (selectedPendingTask) {
      handlePendingTaskSidebarClose();
    } else if (selectedTask) {
      handleDialogClose();
    }
  }, [isChatOpen, selectedPendingTask, selectedTask, handleCloseChat]);

  const handleChatTaskCardClick = useCallback((taskId: string) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (chatMode === 'task') {
      // Task-scoped chat: the panel's taskId is derived from selectedTask, so
      // switching it here would silently re-target the ongoing conversation.
      // Exit the chat first, as before, when the card points to another task.
      dismissChatForTaskPanel();
    } else {
      // General chat: keep it open on the right and show the referenced task
      // in the center column (split view), same as the task-mode chat layout.
      setExpandedFromList(false);
      setTaskPinnedInCenter(true);
    }
    setSelectedTask(task);
    setSelectedPendingTask(null);
  }, [tasks, chatMode, dismissChatForTaskPanel]);

  const handleChatCategoryCardClick = useCallback((categoryName: string) => {
    setSelectedCategoryName(categoryName);
  }, []);

  // Persist files sent in a task-mode chat into the task's description so they
  // become part of the task context (visible in the task details).
  const handleChatAttachToTask = useCallback((chatAttachments: ChatAttachment[]) => {
    if (!selectedTask || chatAttachments.length === 0) return;
    const description = mergeAttachmentsIntoDescription(selectedTask.description, chatAttachments);
    void handleUpdateTask(selectedTask.id, { description });
  }, [selectedTask]);

  // Files sent in a general-mode chat message, held until the AI's tool calls
  // for that turn arrive — so they can be attached to a task it creates.
  const pendingChatAttachmentsRef = useRef<ChatAttachment[]>([]);
  const handleChatAttachmentsSent = useCallback((chatAttachments: ChatAttachment[]) => {
    pendingChatAttachmentsRef.current = chatAttachments;
  }, []);

  const handleChatTaskMutated = useCallback((toolCalls: ToolCallData[]) => {
    toolCalls.forEach((tc) => {
      if (!tc.result?.success || !tc.result.data) return;
      const d = tc.result.data;

      switch (tc.toolName) {
        case 'create_task': {
          const rawDescription = (d.description as string | undefined) ?? '';
          const attachmentsForTask = pendingChatAttachmentsRef.current;
          // Structure the AI's Markdown description into a rich doc and/or embed
          // the files the user sent in this turn, so the task carries them.
          const shouldStructure = attachmentsForTask.length > 0 || rawDescription.trim() !== '';
          const finalDescription = shouldStructure
            ? buildAiTaskDescription(rawDescription, attachmentsForTask)
            : (rawDescription || undefined);

          const newTask: Task = {
            id: d.id as string,
            user_id: '',
            title: d.title as string,
            description: finalDescription,
            completed: false,
            priority: (d.priority as Task['priority']) || 'medium',
            category: (d.category as string | undefined) ?? undefined,
            due_date: d.due_date != null ? (d.due_date as string) : undefined,
            time: d.time != null ? (d.time as string) : undefined,
            important: false,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          queryClient.setQueryData<Task[]>(['tasks'], (old) => [...(old ?? []), newTask]);

          // The task already exists on the backend (create_task inserted the
          // raw description); persist the structured doc + attachments over it.
          if (shouldStructure && finalDescription) {
            void updateTask(newTask.id, { description: finalDescription }, false).catch((err) =>
              console.error('Failed to persist AI task description/attachments:', err),
            );
          }
          pendingChatAttachmentsRef.current = [];
          break;
        }
        case 'update_task': {
          const updatedId = d.id as string;
          // The AI may have replaced the description: its kept versions changed.
          void queryClient.invalidateQueries({ queryKey: taskDescriptionVersionsQueryKey(updatedId) });
          const attachmentsForUpdate = pendingChatAttachmentsRef.current;
          let description = d.description as string | undefined;
          if (description !== undefined && attachmentsForUpdate.length > 0) {
            description = mergeAttachmentsIntoDescription(description, attachmentsForUpdate);
          }
          const patch = {
            title: d.title as string | undefined,
            description,
            priority: d.priority as Task['priority'] | undefined,
            category: d.category as string | undefined,
            due_date: d.due_date as string | undefined,
            time: d.time as string | undefined,
            completed: d.completed as boolean | undefined,
          };
          queryClient.setQueryData<Task[]>(['tasks'], (old) =>
            (old ?? []).map((t) =>
              t.id === updatedId
                ? {
                    ...t,
                    ...(patch.title !== undefined && { title: patch.title }),
                    ...(patch.description !== undefined && { description: patch.description }),
                    ...(patch.priority !== undefined && { priority: patch.priority }),
                    ...(patch.category !== undefined && { category: patch.category }),
                    ...(patch.due_date !== undefined && { due_date: patch.due_date }),
                    ...(patch.time !== undefined && { time: patch.time }),
                    ...(patch.completed !== undefined && { completed: patch.completed }),
                  }
                : t,
            ),
          );
          setSelectedTask((prev) => {
            if (!prev || prev.id !== updatedId) return prev;
            return {
              ...prev,
              ...(patch.title !== undefined && { title: patch.title }),
              ...(patch.description !== undefined && { description: patch.description }),
              ...(patch.priority !== undefined && { priority: patch.priority }),
              ...(patch.category !== undefined && { category: patch.category }),
              ...(patch.due_date !== undefined && { due_date: patch.due_date }),
              ...(patch.time !== undefined && { time: patch.time }),
              ...(patch.completed !== undefined && { completed: patch.completed }),
            };
          });
          if (attachmentsForUpdate.length > 0 && description) {
            void updateTask(updatedId, { description }, false).catch((err) =>
              console.error('Failed to persist AI task attachments after update:', err),
            );
            pendingChatAttachmentsRef.current = [];
          }
          break;
        }
        case 'complete_task':
          queryClient.setQueryData<Task[]>(['tasks'], (old) =>
            (old ?? []).map((t) =>
              t.id === (d.id as string) ? { ...t, completed: true } : t,
            ),
          );
          break;
        case 'delete_task':
          queryClient.setQueryData<Task[]>(['tasks'], (old) =>
            (old ?? []).filter((t) => t.id !== (d.id as string)),
          );
          break;
        case 'create_category':
        case 'update_category':
        case 'delete_category':
          queryClient.invalidateQueries({ queryKey: ['categories'] });
          break;
        default:
          break;
      }
    });

    // Always follow up with a refetch to ensure consistency with the server
    queryClient.invalidateQueries({ queryKey: ['tasks'] });
  }, [queryClient, updateTask]);

  const handleOpenDatePicker = (task: any) => {
    // Placeholder - can add date picker later
    console.log('Open date picker for:', task);
  };

  const handleConfirmPendingTask = useCallback(async (pendingTaskId: string) => {
    try {
      await confirmPendingTask(pendingTaskId);
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
    } catch (error) {
      console.error('Failed to confirm pending task:', error);
      toast.error(t('page.toast.pendingConfirmFailed'));
    }
  }, [confirmPendingTask, queryClient, t]);

  const handleRejectPendingTask = useCallback(async (pendingTaskId: string) => {
    try {
      await rejectPendingTask(pendingTaskId);
    } catch (error) {
      console.error('Failed to reject pending task:', error);
      toast.error(t('page.toast.pendingRejectFailed'));
    }
  }, [rejectPendingTask, t]);

  const handleUpdatePendingTask = useCallback(async (
    pendingTaskId: string,
    updates: {
      title?: string;
      description?: string | null;
      priority?: 'low' | 'medium' | 'high' | null;
      dueDate?: string | null;
      time?: string | null;
      category?: string | null;
    }
  ) => {
    try {
      await updatePendingTask(pendingTaskId, updates);
      toast.success(t('page.toast.pendingUpdated'));
    } catch (error) {
      console.error('Failed to update pending task:', error);
      toast.error(t('page.toast.pendingUpdateFailed'));
    }
  }, [updatePendingTask, t]);

  // Handler for ControlBar task creation
  const handleControlBarCreateTask = async (taskData: TaskCreationData): Promise<Task | undefined> => {
    try {
      const createdTask = await createTask({
        title: taskData.title,
        description: taskData.description || '',
        priority: taskData.priority, // Allow undefined - don't default to 'medium'
        category: taskData.category || '',
        dueDate: taskData.dueDate || '',
        important: false,
        time: taskData.time || '',
        recurrence_type: taskData.recurrence_type,
        recurrence_config: taskData.recurrence_config,
        recurrence_until: taskData.recurrence_until,
        reminders: taskData.reminders,
      });
      return createdTask;
    } catch (error) {
      console.error('Failed to create task:', error);
      return undefined;
    }
  };

  // QuickTaskCreator handler - NOT USED IN MVP INITIAL
  // Uncomment when QuickTaskCreator is re-enabled
  // const handleQuickCreate = useCallback(async (title: string, sectionId: string) => {
  //   const today = new Date();
  //   today.setHours(0, 0, 0, 0);
  //   
  //   let dueDate: string | undefined;
  //   
  //   switch (sectionId) {
  //     case 'vencidas': {
  //       const yesterday = new Date(today);
  //       yesterday.setDate(yesterday.getDate() - 1);
  //       dueDate = yesterday.toISOString().split('T')[0];
  //       break;
  //     }
  //     case 'hoje':
  //       dueDate = today.toISOString().split('T')[0];
  //       break;
  //     case 'amanha': {
  //       const tomorrow = new Date(today);
  //       tomorrow.setDate(tomorrow.getDate() + 1);
  //       dueDate = tomorrow.toISOString().split('T')[0];
  //       break;
  //     }
  //     case 'semana-que-vem': {
  //       const nextWeek = new Date(today);
  //       nextWeek.setDate(today.getDate() + 7);
  //       dueDate = nextWeek.toISOString().split('T')[0];
  //       break;
  //     }
  //     case 'sem-data':
  //       dueDate = undefined;
  //       break;
  //     case 'eventos-futuros': {
  //       const future = new Date(today);
  //       future.setDate(today.getDate() + 15);
  //       dueDate = future.toISOString().split('T')[0];
  //       break;
  //     }
  //     default:
  //       dueDate = undefined;
  //   }
  //   
  //   try {
  //     await createTask({
  //       title,
  //       description: '',
  //       priority: 'medium',
  //       category: '',
  //       dueDate,
  //       important: false,
  //       time: '',
  //     });
  //   } catch (error) {
  //     console.error('Erro ao criar tarefa:', error);
  //   }
  // }, [createTask]);

  // Get list name for header
  const getListName = (listType: ListType): string =>
    t(LIST_NAME_KEYS[listType] ?? 'page.listNames.all');

  // Apply the category filter (keeps the same main view structure)
  const scopedTasks = useMemo(
    () => (selectedCategoryName ? tasks.filter((t) => t.category === selectedCategoryName) : tasks),
    [tasks, selectedCategoryName],
  );

  // Then the "Filtrar" menu
  const visibleTasks = useMemo(
    () => applyTaskFilters(scopedTasks, activeFilters),
    [scopedTasks, activeFilters],
  );

  // Filter tasks based on selected list
  const filteredTasks = useMemo(() => {
    if (selectedList === 'all') {
      return visibleTasks;
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = today.toISOString().split('T')[0];

    return visibleTasks.filter(task => {
      switch (selectedList) {
        case 'important':
          return task.important === true && !task.completed;
        case 'overdue': {
          if (!task.due_date || task.completed) return false;
          return task.due_date.split('T')[0] < todayStr;
        }
        case 'today':
          if (!task.due_date || task.completed) return false;
          return task.due_date.split('T')[0] === todayStr;
        case 'tomorrow': {
          const tomorrow = new Date(today);
          tomorrow.setDate(today.getDate() + 1);
          if (!task.due_date || task.completed) return false;
          return task.due_date.split('T')[0] === tomorrow.toISOString().split('T')[0];
        }
        case 'week': {
          // "Esta semana" = os 7 dias da semana atual (inclui dias passados para exibição agrupada)
          if (!task.due_date) return false;
          const { start: weekStart, end: weekEnd } = getCurrentWeekBounds(today, weekStartsOn);
          return task.due_date.split('T')[0] >= weekStart && task.due_date.split('T')[0] < weekEnd;
        }
        case 'later':
          return !!task.due_date;
        case 'noDate':
          return !task.due_date && !task.completed;
        case 'recurring':
          return !!task.recurrence_type && task.recurrence_type !== 'none' && !task.completed;
        case 'completed':
          return task.completed;
        default:
          return true;
      }
    });
  }, [visibleTasks, selectedList, weekStartsOn]);

  // The calendar has no Filtrar: it ignores the list's filters (custom list /
  // category scope still applies)
  const calendarDatedTasks = useMemo(
    () => scopedTasks.filter((task) => !!task.due_date),
    [scopedTasks],
  );

  const calendarUndatedTasks = useMemo(
    () => scopedTasks.filter((task) => !task.due_date && !task.completed),
    [scopedTasks],
  );

  // Week view: tasks grouped by each day of the current week (from the locale's first weekday)
  const weekViewData = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = today.toISOString().split('T')[0];

    return getCurrentWeekDays(today, weekStartsOn).map((day) => {
      const dateStr = day.toISOString().split('T')[0];
      // pt "Ter, 3" · en "Tue 3"
      const label = formatDate(day, 'weekdayDay');
      const isPast = dateStr < todayStr;

      const dayTasks = byManualOrder(filteredTasks.filter(
        (t) => t.due_date && t.due_date.split('T')[0] === dateStr,
      ));

      return { dateStr, label, isPast, tasks: dayTasks };
    });
  }, [filteredTasks, weekStartsOn, formatDate]);

  // Categorization based on due dates (following Figma structure)
  const categorizedTasks = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = today.toISOString().split('T')[0];
    
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    const tomorrowStr = tomorrow.toISOString().split('T')[0];

    const { start: nextWeekStartStr, end: nextWeekEndStr } = getNextWeekBounds(today, weekStartsOn);
    const { start: currentWeekStartStr, end: currentWeekEndStr } = getCurrentWeekUpcomingBounds(today, weekStartsOn);

    const categories = {
      vencidas: [] as Task[],
      hoje: [] as Task[],
      amanha: [] as Task[],
      estaSemana: [] as Task[],
      semData: [] as Task[],
      proximaSemana: [] as Task[],
      maisTarde: [] as Task[],
      algumDia: [] as Task[],
      completadas: [] as Task[],
    };

    visibleTasks.forEach(task => {
      // Skip task if it's being moved (will be added to target section)
      if (movingTask && movingTask.taskId === task.id) {
        return;
      }

      // Check if task is completed and has today's date - keep it in "hoje" section
      if (task.completed && task.due_date) {
        const taskDateStr = task.due_date.split('T')[0];
        if (taskDateStr === todayStr) {
          // Keep completed tasks with today's date in "hoje" section
          categories.hoje.push(task);
          return;
        }
      }

      // Separate other completed tasks
      if (task.completed) {
        categories.completadas.push(task);
        return;
      }

      // Categorize incomplete tasks by due date
      if (!task.due_date) {
        categories.semData.push(task);
        return;
      }

      const taskDateStr = task.due_date.split('T')[0];
      
      if (taskDateStr < todayStr) {
        categories.vencidas.push(task);
      } else if (taskDateStr === todayStr) {
        categories.hoje.push(task);
      } else if (taskDateStr === tomorrowStr) {
        categories.amanha.push(task);
      } else if (taskDateStr >= currentWeekStartStr && taskDateStr < currentWeekEndStr) {
        categories.estaSemana.push(task);
      } else if (taskDateStr >= nextWeekStartStr && taskDateStr < nextWeekEndStr) {
        categories.proximaSemana.push(task);
      } else if (taskDateStr >= nextWeekEndStr) {
        categories.maisTarde.push(task);
      }
    });

    // If a task is being moved, add it to the target section temporarily
    if (movingTask) {
      const movingTaskObj = visibleTasks.find(t => t.id === movingTask.taskId);
      if (movingTaskObj) {
        // Map section IDs to category keys
        const sectionMap: Record<string, keyof typeof categories> = {
          'vencidas': 'vencidas',
          'hoje': 'hoje',
          'amanha': 'amanha',
          'esta-semana': 'estaSemana',
          'sem-data': 'semData',
          'proxima-semana': 'proximaSemana',
          'mais-tarde': 'maisTarde',
          'algum-dia': 'algumDia',
          'completadas': 'completadas',
        };
        
        const targetKey = sectionMap[movingTask.toSection];
        if (targetKey) {
          categories[targetKey].push(movingTaskObj);
        }
      }
    }

    // Each group in its manual order (drag and drop), the rest by date
    for (const key of Object.keys(categories) as Array<keyof typeof categories>) {
      categories[key] = byManualOrder(categories[key]);
    }
    // "Hoje": incomplete tasks first, completed tasks at the end
    categories.hoje = completedLast(categories.hoje);

    if (droppedGroupOrder) {
      const rank = new Map(droppedGroupOrder.ids.map((id, index) => [id, index]));
      const at = (task: Task) => rank.get(task.id) ?? Number.MAX_VALUE;
      categories[droppedGroupOrder.groupKey] = [...categories[droppedGroupOrder.groupKey]].sort(
        (a, b) => at(a) - at(b),
      );
    }

    return categories;
  }, [visibleTasks, movingTask, droppedGroupOrder, weekStartsOn]);

  // The tasks now carry the dropped order themselves
  useEffect(() => {
    setDroppedGroupOrder(null);
  }, [tasks]);

  // The peek toolbar's prev / next walk the tasks the current view shows, in
  // screen order, picked like the render below picks the view: the week's
  // days, the calendar (no order: no arrows), a flat list (a list or a
  // category), or the grouped "Tarefas". Closed groups are skipped, unless the
  // open task sits in one.
  const peekNavigation = useMemo(() => {
    const groups: Array<{ open: boolean; tasks: Task[] }> | null =
      selectedList === 'week'
        ? weekViewData.map((day) => ({ open: weekSectionOpen[day.dateStr] ?? true, tasks: day.tasks }))
        : selectedList === 'later'
          ? null
          : selectedList !== 'all' || selectedCategoryName
            ? [{
                open: true,
                tasks: selectedCategoryName ? visibleTasks.filter((task) => !task.completed) : filteredTasks,
              }]
            : PEEK_NAVIGATION_SECTIONS.map(([key, sectionId]) => ({
                open: !!openSections[sectionId],
                tasks: categorizedTasks[key],
              }));
    const id = selectedTask?.id;
    if (!groups || !id) return { available: !!groups, previous: undefined, next: undefined };
    const inOrder = (onlyOpen: boolean) =>
      groups.flatMap((group) => (onlyOpen && !group.open ? [] : group.tasks));
    let order = inOrder(true);
    if (!order.some((task) => task.id === id)) order = inOrder(false);
    const index = order.findIndex((task) => task.id === id);
    const open = (task: Task | undefined) =>
      index >= 0 && task
        ? () => {
            setSelectedTask(task);
            setSelectedPendingTask(null);
          }
        : undefined;
    return { available: true, previous: open(order[index - 1]), next: open(order[index + 1]) };
  }, [
    selectedTask?.id,
    selectedList,
    selectedCategoryName,
    weekViewData,
    weekSectionOpen,
    visibleTasks,
    filteredTasks,
    categorizedTasks,
    openSections,
  ]);

  const sidebarCategories = useMemo(
    () =>
      mergedTaskCategories
        .map((category) => ({
          id: category.id,
          name: category.name,
          count: category.count,
        })),
    [mergedTaskCategories]
  );

  const popoverCategories = useMemo(
    () =>
      mergedTaskCategories.map((category) => ({
        id: category.id,
        name: category.name,
      })),
    [mergedTaskCategories]
  );

  const sidebarTaskCounts = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = today.toISOString().split('T')[0];

    const { start: nextWeekStartStr } = getNextWeekBounds(today, weekStartsOn);

    let todayCount = 0;
    let week = 0;   // Esta semana: today → end of this calendar week
    let later = 0;  // Mais pra frente: next week+
    let noDate = 0;
    let all = 0;

    tasks.forEach((task) => {
      if (task.completed) return;
      all += 1;

      if (!task.due_date) {
        noDate += 1;
        return;
      }

      const dateStr = task.due_date.split('T')[0];

      if (dateStr === todayStr) {
        todayCount += 1;
      } else if (dateStr > todayStr && dateStr < nextWeekStartStr) {
        week += 1;
      } else if (dateStr >= nextWeekStartStr) {
        later += 1;
      }
      // overdue tasks (dateStr < todayStr) are shown in the all-view but not
      // counted for the new simplified sidebar items.
    });

    return { all, today: todayCount, week, later, noDate };
  }, [tasks, weekStartsOn]);

  const handleListSelect = (listType: ListType) => {
    // Returning to the all-view: restore every section to its default open state
    if (listType === 'all') {
      setOpenSections(ALL_SECTIONS_OPEN);
      // Chat forces the sidebar collapsed; closing it restores the pinned state.
      if (isChatOpen) dismissChatForTaskPanel();
    }
    setSelectedList(listType);
    setSelectedCategoryName(null);
    setSelectedTask(null);
  };

  const handleCategorySelect = (categoryName: string) => {
    const isDeselecting = selectedCategoryName === categoryName;
    if (isDeselecting) setOpenSections(ALL_SECTIONS_OPEN);
    setSelectedList('all');
    setSelectedCategoryName((prev) => (prev === categoryName ? null : categoryName));
    setSelectedTask(null);
  };

  const allSectionsExpanded = Object.entries(openSections)
    .filter(([key]) => key !== 'completadas')
    .every(([, value]) => value);

  const handleToggleAllSections = () => {
    const nextValue = !allSectionsExpanded;
    setOpenSections(prev =>
      Object.fromEntries(Object.keys(prev).map(k => [k, k === 'completadas' ? false : nextValue]))
    );
  };

  // The stored name stays the selection key; only the title is translated.
  const pageTitle = selectedCategoryName ? getCategoryLabel(selectedCategoryName) : getListName(selectedList);

  // When a category is active, pre-fill it in the ControlBar task creation form.
  const contextTaskCategory: string | undefined = selectedCategoryName ?? undefined;
  const toggleSectionsLabel = allSectionsExpanded ? t('page.header.collapseAll') : t('page.header.expandAll');
  const activeFilterCount = countActiveFilters(activeFilters);
  const hasFilters = activeFilterCount > 0;
  const filterLabel = hasFilters
    ? t('page.header.filterWithCount', { total: activeFilterCount })
    : t('page.header.filter');

  // Vencidas and Concluídas start collapsed: picking that status opens its section
  const handleFiltersChange = (next: TaskFilters) => {
    const picked = (status: TaskFilters['status'][number]) =>
      next.status.includes(status) && !activeFilters.status.includes(status);
    if (picked('overdue') || picked('completed')) {
      setOpenSections((prev) => ({
        ...prev,
        vencidas: prev.vencidas || picked('overdue'),
        completadas: prev.completadas || picked('completed'),
      }));
    }
    setActiveFilters(next);
  };

  const filterButton = (
    <div ref={filterAnchorRef} style={{ display: 'inline-flex' }}>
      <Tooltip label={filterLabel} position="bottom" disabled={!isCompactHeader}>
        <Button
          type="button"
          variant="secondary"
          size="medium"
          icon={FunnelSimple}
          iconPosition={isCompactHeader ? 'icon-only' : 'left'}
          active={hasFilters || isFilterOpen}
          onClick={() => setIsFilterOpen((prev) => !prev)}
          aria-label={isCompactHeader ? filterLabel : undefined}
        >
          {!isCompactHeader && filterLabel}
        </Button>
      </Tooltip>
    </div>
  );

  // Only on the two main views (no category picked), and not over an open
  // task page (it would sit on top of the task's own top bar)
  const isMainTasksView =
    !selectedCategoryName &&
    (selectedList === 'all' || selectedList === 'later');
  const tasksViewSwitch = isMainTasksView && !showTaskInCenter ? (
    <SegmentedControl
      items={TASKS_VIEW_ITEMS.map(({ value, labelKey, icon }) => ({ value, label: t(labelKey), icon }))}
      value={selectedList === 'later' ? calendarView : 'list'}
      onChange={(mode) => {
        if (mode === 'list') {
          handleListSelect('all');
          return;
        }
        setCalendarView(mode);
        if (selectedList !== 'later') handleListSelect('later');
      }}
      aria-label={t('page.views.ariaLabel')}
      display="compact"
    />
  ) : null;

  // Month view only (the week view already lists the tasks with no date): opens
  // the panel beside the grid, to drag undated tasks onto a day
  const calendarInboxButton = selectedList === 'later' && calendarView === 'month' && !isMobile ? (
    <Tooltip label={t('common:time.noDate')} position="bottom">
      <Button
        type="button"
        variant="secondary"
        size="small"
        icon={Tray}
        iconPosition="icon-only"
        active={isCalendarInboxOpen}
        aria-pressed={isCalendarInboxOpen}
        aria-label={t('common:time.noDate')}
        onClick={() => setIsCalendarInboxOpen((open) => !open)}
      />
    </Tooltip>
  ) : null;

  const overdueRecapButton = overdueRecap.count > 0 ? (
    <Tooltip label={t('page.header.reviewOverdue')} position="bottom" disabled={!isCompactHeader}>
      <Button
        type="button"
        variant="ghost"
        size="medium"
        icon={CardsThree}
        iconPosition={isCompactHeader ? 'icon-only' : 'left'}
        onClick={handleOpenOverdueRecap}
        aria-label={isCompactHeader ? t('page.header.reviewOverdue') : undefined}
      >
        {!isCompactHeader && t('page.header.recap')}
      </Button>
    </Tooltip>
  ) : null;

  const tableControls = (
    <>
      <Tooltip label={toggleSectionsLabel} position="bottom">
        <Button
          type="button"
          variant="ghost"
          size="medium"
          icon={allSectionsExpanded ? ArrowsInLineVertical : ArrowsOutLineVertical}
          iconPosition="icon-only"
          aria-label={toggleSectionsLabel}
          onClick={handleToggleAllSections}
        />
      </Tooltip>
      {overdueRecapButton}
      {filterButton}
    </>
  );

  const headerActions = tableControls;

  const sidebarNode = (
    <>
      <Sidebar
        selectedList={selectedList}
        selectedCategory={selectedCategoryName}
        onListSelect={handleListSelect}
        onCategorySelect={handleCategorySelect}
        taskCounts={sidebarTaskCounts}
        categories={sidebarCategories}
        openSettingsRef={openSettingsRef}
        // Also while a task is expanded to full screen (the toggle can still open it)
        forceCollapsed={hasRightPanelContent || showTaskInCenter}
      />
      <FilterMenu
        isOpen={isFilterOpen}
        onClose={() => setIsFilterOpen(false)}
        anchorRef={filterAnchorRef}
        tasks={scopedTasks}
        filters={activeFilters}
        onFiltersChange={handleFiltersChange}
        categories={popoverCategories.map((c) => c.name)}
      />
    </>
  );

  // ============================================================================
  // DND HANDLERS
  // ============================================================================

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const { active } = event;
    const task = tasks.find(t => t.id === active.id);
    setActiveTask(task || null);
    // Picked up: it lands where it is until the pointer moves (line shown at once)
    const section = active.data.current?.section as string | undefined;
    setDropTarget(section ? { sectionId: section, beforeTaskId: null } : null);
  }, [tasks]);

  const handleDragMove = useCallback((event: DragMoveEvent) => {
    const next = readDropTarget(event.collisions);
    setDropTarget(prev =>
      prev?.sectionId === next?.sectionId && prev?.beforeTaskId === next?.beforeTaskId ? prev : next,
    );
  }, []);

  const handleDragCancel = useCallback(() => {
    setActiveTask(null);
    setDropTarget(null);
  }, []);

  /**
   * Where the dragged task would land, shown as a faint copy topped by the
   * line: its own row inside its group (the sortable list moves it), or a
   * copy inserted in another group, whose rows make room for it while its own
   * row leaves its group. An empty group lights up its empty state instead.
   */
  const dropSlot = useMemo(() => {
    if (!activeTask || !dropTarget) return null;
    const groupKey = GROUP_KEY_BY_SECTION_ID[dropTarget.sectionId];
    if (!groupKey) return null;
    const groupTasks = categorizedTasks[groupKey];
    const slot = { sectionId: dropTarget.sectionId, task: activeTask };
    if (groupTasks.some((task) => task.id === activeTask.id)) {
      return { ...slot, inOwnGroup: true, placeholderIndex: null };
    }
    if (groupTasks.length === 0) return { ...slot, inOwnGroup: false, placeholderIndex: null };
    const ids = dropOrder(groupKey, groupTasks, activeTask, dropTarget);
    return { ...slot, inOwnGroup: false, placeholderIndex: ids.indexOf(activeTask.id) };
  }, [activeTask, dropTarget, categorizedTasks]);

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    const { active } = event;
    const target = readDropTarget(event.collisions);
    const draggedTask = active.data.current?.task as Task | undefined;
    const currentSection = active.data.current?.section as string | undefined;

    setActiveTask(null);
    setDropTarget(null);

    const groupKey = target ? GROUP_KEY_BY_SECTION_ID[target.sectionId] : undefined;
    if (!target || !groupKey || !draggedTask) return;

    const groupTasks = categorizedTasks[groupKey];
    const orderedIds = dropOrder(groupKey, groupTasks, draggedTask, target);

    // Reordering within the same group
    if (currentSection === target.sectionId) {
      const unchanged = orderedIds.every((id, i) => id === groupTasks[i]?.id);
      if (!unchanged) {
        // The rows already slid there while dragging: no layout animation
        // replaying the move from the old spots
        setIsCommittingReorder(true);
        requestAnimationFrame(() => requestAnimationFrame(() => setIsCommittingReorder(false)));
        setDroppedGroupOrder({ groupKey, ids: orderedIds });
        setTasksOrder(orderedIds).catch((error) => console.error('Erro ao reordenar tarefas:', error));
      }
      return;
    }

    const overSection = target.sectionId;

    // Set moving state to trigger animation
    setMovingTask({
      taskId: draggedTask.id,
      fromSection: currentSection || '',
      toSection: overSection,
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = today.toISOString().split('T')[0];
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = tomorrow.toISOString().split('T')[0];
    const { start: nextWeekStartStr, end: nextWeekEndStr } = getNextWeekBounds(today, weekStartsOn);
    const { start: currentWeekStartStr, end: currentWeekEndStr } = getCurrentWeekUpcomingBounds(today, weekStartsOn);
    
    let newDueDate: string | undefined;
    switch (overSection) {
      case 'vencidas':
        // Keep original date if it's in the past, otherwise set to yesterday
        if (draggedTask.due_date) {
          const taskDateStr = draggedTask.due_date.split('T')[0];
          newDueDate = taskDateStr < todayStr ? taskDateStr : todayStr;
        } else {
          const yesterday = new Date(today);
          yesterday.setDate(yesterday.getDate() - 1);
          newDueDate = yesterday.toISOString().split('T')[0];
        }
        break;
      case 'hoje':
        newDueDate = todayStr;
        break;
      case 'amanha':
        newDueDate = tomorrowStr;
        break;
      case 'esta-semana':
        // Use the first available day after tomorrow still inside current week
        newDueDate = currentWeekStartStr < currentWeekEndStr ? currentWeekStartStr : tomorrowStr;
        break;
      case 'sem-data':
        // '' clears the date (undefined would leave it unchanged)
        newDueDate = '';
        break;
      case 'proxima-semana':
        newDueDate = nextWeekStartStr;
        break;
      case 'mais-tarde':
        newDueDate = nextWeekEndStr;
        break;
      default:
        setMovingTask(null);
        return;
    }

    try {
      // The task's new date at its place in the group, then the group's new
      // order, saved once that update is in (an earlier write can't land last)
      const dateSaved = updateTask(draggedTask.id, {
        title: draggedTask.title,
        description: draggedTask.description,
        priority: draggedTask.priority,
        category: draggedTask.category,
        completed: draggedTask.completed,
        dueDate: newDueDate,
        sortOrder: orderedIds.indexOf(draggedTask.id),
      }, false);
      setTasksOrder(orderedIds, { after: dateSaved }).catch((error) =>
        console.error('Erro ao reordenar tarefas:', error),
      );
      await dateSaved;
      
      // Clear moving state after animation completes (wait for both update and animation)
      // The task will now appear in the correct section naturally after the update
      setTimeout(() => {
        setMovingTask(null);
      }, 400);
    } catch (error) {
      console.error('Erro ao atualizar tarefa:', error);
      setMovingTask(null);
    }
  }, [categorizedTasks, updateTask, setTasksOrder, weekStartsOn]);

  /** Disable Framer layout on list items while the right panel is open — otherwise
   *  items slide when the main column shrinks to make room for the sidebar. */
  const taskLayoutAnimationsEnabled = !hasRightPanelContent;

  // ============================================================================
  // DROPPABLE SECTION COMPONENT
  // ============================================================================

  const DroppableSection = useMemo<React.FC<{ 
    title: string;
    tasks: Task[];
    emptyMessage: string;
    sectionId: string;
    defaultOpen?: boolean;
    isOpen?: boolean;
    onOpenChange?: (isOpen: boolean) => void;
    onToggleCompletion: (taskId: string) => Promise<void>;
    onUpdateTask: (taskId: string, taskData: any) => Promise<void>;
    onOpenDatePicker: (task: Task) => void;
    onClick?: (task: Task) => void;
    onDelete?: (taskId: string) => void;
    onAskJarvi?: (task: Task) => void;
    dropSlot: { sectionId: string; task: Task; inOwnGroup: boolean; placeholderIndex: number | null } | null;
    movingTask: { taskId: string; fromSection: string; toSection: string } | null;
    /** Rows don't animate their layout (a drag and drop reorder is landing) */
    freezeRowLayout?: boolean;
    selectedTaskId?: string | null;
    hideCategoryChip?: boolean;
    showDayOfWeek?: boolean;
    // onQuickCreate?: (title: string, sectionId: string) => Promise<void>; // NOT USED IN MVP INITIAL
  }>>(() => memo(({ 
    title, 
    tasks: sectionTasks, 
    emptyMessage, 
    sectionId, 
    defaultOpen = true,
    isOpen: controlledIsOpen,
    onOpenChange,
    onToggleCompletion,
    onUpdateTask,
    onOpenDatePicker,
    onClick,
    onDelete,
    onAskJarvi,
    dropSlot,
    movingTask,
    freezeRowLayout = false,
    selectedTaskId,
    hideCategoryChip = false,
    showDayOfWeek = false,
    // onQuickCreate, // NOT USED IN MVP INITIAL
  }) => {
    const { t: tSection } = useTranslation('tasks');
    // The whole group, header included, takes drops (see pointerDropCollision)
    const { setNodeRef, over } = useDroppable({
      id: sectionId,
      data: {
        section: sectionId,
        isGroup: true,
      },
    });

    // `over` is this group, or one of its rows while reordering inside it
    const isOver = over?.data.current?.section === sectionId;

    // The dragged task's landing spot in this group (see dropSlot)
    const slotHere = dropSlot?.sectionId === sectionId ? dropSlot : null;
    const isOwnDropSlot = !!slotHere?.inOwnGroup;
    // The dragged task's row while it would land in another group: hidden
    // (still mounted, the drag needs its node)
    const draggedOutId = dropSlot && !dropSlot.inOwnGroup ? dropSlot.task.id : null;
    const rowsWithDropPlaceholder: Array<Task | typeof DROP_PLACEHOLDER> =
      slotHere && slotHere.placeholderIndex !== null
        ? [
            ...sectionTasks.slice(0, slotHere.placeholderIndex),
            DROP_PLACEHOLDER,
            ...sectionTasks.slice(slotHere.placeholderIndex),
          ]
        : sectionTasks;

    const isTargetSection = movingTask?.toSection === sectionId;
    const isSourceSection = movingTask?.fromSection === sectionId;

    const content = (
      <div 
        className={`${styles.sectionContent} ${isOver ? styles.sectionOver : ''} ${sectionTasks.length === 0 ? styles.sectionEmpty : ''}`}
      >
        {sectionTasks.length > 0 ? (
          <SortableContext items={sectionTasks.map(t => t.id)} strategy={verticalListSortingStrategy}>
            <AnimatePresence mode="popLayout">
              {rowsWithDropPlaceholder.map((task) => {
                if (task === DROP_PLACEHOLDER) {
                  return slotHere && (
                    <motion.div
                      key="drop-placeholder"
                      layout={taskLayoutAnimationsEnabled}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, transition: { duration: 0 } }}
                      transition={{ duration: 0.15 }}
                    >
                      <TaskItem
                        task={slotHere.task}
                        section={sectionId}
                        onToggleCompletion={onToggleCompletion}
                        onUpdateTask={onUpdateTask}
                        onOpenDatePicker={onOpenDatePicker}
                        insertionLine="before"
                        hideCategoryChip={hideCategoryChip}
                        showDayOfWeek={showDayOfWeek}
                        isDropPlaceholder
                      />
                    </motion.div>
                  );
                }
                const isMoving = movingTask?.taskId === task.id;
                const isNewlyMoved = isMoving && isTargetSection;
                const isLeaving = isMoving && isSourceSection;
                
                return (
                  <motion.div
                    key={task.id}
                    initial={isNewlyMoved ? { 
                      opacity: 0, 
                      scale: 0.9,
                      y: -15,
                    } : undefined}
                    animate={isNewlyMoved ? { 
                      opacity: 1, 
                      scale: 1,
                      y: 0,
                    } : isLeaving ? {
                      opacity: 0,
                      scale: 0.9,
                      y: -10,
                    } : {
                      opacity: 1,
                      scale: 1,
                      y: 0,
                    }}
                    exit={isLeaving ? {
                      opacity: 0,
                      scale: 0.9,
                      y: -10,
                    } : undefined}
                    transition={{
                      duration: 0.25,
                      ease: [0.4, 0, 0.2, 1],
                    }}
                    layout={taskLayoutAnimationsEnabled && !freezeRowLayout}
                    className={draggedOutId === task.id ? styles.draggedOutRow : undefined}
                  >
                    <TaskItem
                      task={task}
                      section={sectionId}
                      onToggleCompletion={onToggleCompletion}
                      onUpdateTask={onUpdateTask}
                      onOpenDatePicker={onOpenDatePicker}
                      onClick={onClick}
                      onDelete={onDelete}
                      onAskJarvi={onAskJarvi}
                      insertionLine={isOwnDropSlot && dropSlot?.task.id === task.id ? 'before' : null}
                      isActive={selectedTaskId === task.id}
                      hideCategoryChip={hideCategoryChip}
                      showDayOfWeek={showDayOfWeek}
                    />
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </SortableContext>
        ) : (
          <div className={`${styles.emptyState} ${isOver ? styles.emptyStateOver : ''}`}>
            {isOver ? tSection('page.dropHere') : emptyMessage}
          </div>
        )}
        {/* QuickTaskCreator - NOT USED IN MVP INITIAL */}
        {/* {sectionId !== 'completadas' && onQuickCreate && (
          <QuickTaskCreator
            sectionId={sectionId}
            onQuickCreate={onQuickCreate}
            hasTasks={sectionTasks.length > 0}
          />
        )} */}
      </div>
    );

    return (
      <div ref={setNodeRef}>
        <Collapsible 
          label={title} 
          defaultOpen={defaultOpen}
          isOpen={controlledIsOpen}
          onOpenChange={onOpenChange}
          disabled={sectionTasks.length === 0}
          count={sectionTasks.length}
        >
          {content}
        </Collapsible>
      </div>
    );
  }), [taskLayoutAnimationsEnabled]);

  /** Snapshot kept through exit animation so the panel can slide out before unmounting. */
  const [centerPanelTask, setCenterPanelTask] = useState<Task | null>(null);

  useEffect(() => {
    if (showTaskInCenter && selectedTask) {
      setCenterPanelTask(selectedTask);
    }
  }, [showTaskInCenter, selectedTask]);

  const isCenterPanelActive = showTaskInCenter || centerPanelTask !== null;

  // Compute right sidebar content based on chat/task selection state.
  // Wrapped in AnimatePresence so swapping between task details and chat
  // plays a coordinated slide: details exits left, chat enters from right.
  const panelTransition = { duration: 0.32, ease: [0.4, 0, 0.2, 1] } as const;
  const onboardingChatTransition = { duration: 0.45, ease: [0.4, 0, 0.2, 1] } as const;

  const computedRightSidebar = hasRightPanelContent ? (
    <AnimatePresence mode="wait" initial={false}>
      {isChatOpen ? (
        <motion.div
          key="chat-panel"
          style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}
          initial={onboardingChatReveal ? { opacity: 0 } : { opacity: 0, x: 60 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 60 }}
          transition={onboardingChatReveal ? onboardingChatTransition : panelTransition}
        >
          <AIChatPanel
            key={chatKey}
            mode={chatMode}
            taskId={chatMode === 'task' ? selectedTask?.id : undefined}
            taskTitle={chatMode === 'task' ? selectedTask?.title : undefined}
            onClose={handleCloseChat}
            onTaskMutated={handleChatTaskMutated}
            initialMessage={chatMode === 'general' ? chatInitialMessage : undefined}
            initialAttachments={chatMode === 'general' ? chatInitialAttachments : undefined}
            seededMessages={chatMode === 'general' ? chatSeededMessages : undefined}
            onTaskCardClick={handleChatTaskCardClick}
            onCategoryCardClick={handleChatCategoryCardClick}
            onAttachToTask={handleChatAttachToTask}
            onAttachmentsSent={handleChatAttachmentsSent}
          />
        </motion.div>
      ) : selectedPendingTask ? (
        <motion.div
          key="pending-task-details-panel"
          style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}
          initial={{ opacity: 0, x: 60 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -60 }}
          transition={panelTransition}
        >
          <PendingTaskDetailsSidebar
            task={selectedPendingTask}
            onClose={handlePendingTaskSidebarClose}
            onConfirm={handleConfirmPendingTask}
            onReject={handleRejectPendingTask}
          />
        </motion.div>
      ) : selectedTask ? (
        <motion.div
          key="task-details-panel"
          ref={rightDetailsPanelRef}
          style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}
          initial={{ opacity: 0, x: 60 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -60 }}
          transition={panelTransition}
        >
          <TaskDetailsSidebar
            isOpen={true}
            task={selectedTask}
            onClose={handleDialogClose}
            onUpdateTask={handleUpdateTask}
            onToggleCompletion={handleToggleCompletion}
            onDelete={handleDeleteTask}
            onOpenChat={handleOpenChatFromTask}
            onExpand={handleExpandTaskDetails}
            peekMode={taskPeekMode}
            onPeekModeChange={handlePeekModeChange}
            showNavigation={peekNavigation.available}
            onPrevious={peekNavigation.previous}
            onNext={peekNavigation.next}
          />
        </motion.div>
      ) : null}
    </AnimatePresence>
  ) : undefined;

  // Two-layer "stack of cards" host for the task center view.
  // Layer 0 (base) — the list, always mounted; recedes (scale + dim) like a
  // card pushed back in a deck. Layer 1 (card) — task details as its own
  // floating card (surface + shadow, see Tasks.module.css) sliding over it.
  // Only each layer's wrapper moves — inner content never animates on its own.
  const renderCenterPanelHost = (
    content: ReactNode,
    options?: { fullHeight?: boolean },
  ) => (
    <div
      className={[
        styles.centerPanelHost,
        options?.fullHeight && styles.centerPanelHostFullHeight,
        isCenterPanelActive && styles.centerPanelHostLocked,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <motion.div
        className={[
          styles.baseLayer,
          (isCenterPanelActive || options?.fullHeight) && styles.baseLayerLocked,
        ]
          .filter(Boolean)
          .join(' ')}
        animate={{
          scale: showTaskInCenter ? 0.97 : 1,
          opacity: showTaskInCenter ? 0.55 : 1,
        }}
        transition={panelTransition}
      >
        {content}
      </motion.div>

      {/* `custom`: a card going back to the right panel fades (the panel takes
          over); otherwise it slides out */}
      <AnimatePresence
        initial={false}
        custom={isDetailsMorphing}
        onExitComplete={() => setCenterPanelTask(null)}
      >
        {showTaskInCenter && centerPanelTask && (
          <motion.div
            key="task-details-center"
            ref={revealCenterCard}
            className={styles.centerPanelCard}
            custom={isDetailsMorphing}
            variants={CENTER_CARD_VARIANTS}
            initial={isDetailsMorphing ? false : { x: 60 }}
            animate={{ x: 0 }}
            exit="leaving"
            transition={panelTransition}
          >
            <TaskDetailsSidebar
              isOpen={true}
              task={centerPanelTask}
              onClose={handleTaskDetailsCenterClose}
              onUpdateTask={handleUpdateTask}
              onToggleCompletion={handleToggleCompletion}
              onDelete={handleDeleteTask}
              onOpenChat={handleOpenChatFromTask}
              onCollapse={!(isChatOpen && chatMode === 'task') ? handleCollapseTaskDetails : undefined}
              variant="expanded"
              // Hide back only for task-mode chat split; with general chat open,
              // keep a way to return to the list without closing the conversation.
              showCloseButton={!(isChatOpen && chatMode === 'task')}
              // With a chat open the task sits in the center to share the screen:
              // no default-open switch; the task-mode chat is bound to this task
              peekMode={taskPeekMode}
              onPeekModeChange={isChatOpen ? undefined : handlePeekModeChange}
              showNavigation={peekNavigation.available && !(isChatOpen && chatMode === 'task')}
              onPrevious={peekNavigation.previous}
              onNext={peekNavigation.next}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  // Mobile: second BottomSheet for task-context chat, overlaid on top of task details.
  // Uses createPortal internally, so it can live here and be included in every return branch.
  // Page-level, not in the sidebar slot: React events bubble out of the
  // portal, and a swipe on a task would also drive the mobile drawer's swipe.
  const overdueRecapDialog = <OverdueRecapScreen session={overdueRecap.session} onClose={overdueRecap.close} />;

  const mobileChatOverlay = (
    <BottomSheet
      isOpen={isMobileChatOverlayOpen}
      onClose={handleCloseMobileChatOverlay}
      hideHeader
      flush
    >
      <AIChatPanel
        key={`mobile-task-chat-${selectedTask?.id ?? 'none'}`}
        mode="task"
        taskId={selectedTask?.id}
        taskTitle={selectedTask?.title}
        onClose={handleCloseMobileChatOverlay}
        onTaskMutated={handleChatTaskMutated}
        onTaskCardClick={handleChatTaskCardClick}
        onCategoryCardClick={handleChatCategoryCardClick}
        onAttachToTask={handleChatAttachToTask}
        onAttachmentsSent={handleChatAttachmentsSent}
      />
    </BottomSheet>
  );

  if (isLoading) {
    return (<>
      <MainLayout
        sidebar={sidebarNode}
        title={pageTitle}
        titleVariant="heading"
        headerActions={headerActions}
        pinnedAction={tasksViewSwitch}
        onCreateTask={handleControlBarCreateTask}
        rightSidebar={computedRightSidebar}
        rightSidebarAsSheet={hasRightPanelContent}
        rightSidebarTransition={isDetailsMorphing ? 'morph' : 'slide'}
        onRightSidebarClose={handleRightPanelClose}
        onOpenChat={handleOpenChatGeneral}
        onSubmitPrompt={handleOpenChatGeneral}
        hideControlBar={isChatOpen}
        hideHeader
        fullHeightContent={isCenterPanelActive}
        mainBodyRef={mainBodyRef}
        defaultTaskCategory={contextTaskCategory}
      >
        {renderCenterPanelHost(<div className={styles.loading}>{t('page.loading')}</div>)}
      </MainLayout>
      {mobileChatOverlay}
      {overdueRecapDialog}
    </>);
  }

  if (error) {
    return (<>
      <MainLayout
        sidebar={sidebarNode}
        title={pageTitle}
        titleVariant="heading"
        headerActions={headerActions}
        pinnedAction={tasksViewSwitch}
        onCreateTask={handleControlBarCreateTask}
        rightSidebar={computedRightSidebar}
        rightSidebarAsSheet={hasRightPanelContent}
        rightSidebarTransition={isDetailsMorphing ? 'morph' : 'slide'}
        onRightSidebarClose={handleRightPanelClose}
        onOpenChat={handleOpenChatGeneral}
        onSubmitPrompt={handleOpenChatGeneral}
        hideControlBar={isChatOpen}
        hideHeader={true}
        fullHeightContent={isCenterPanelActive}
        mainBodyRef={mainBodyRef}
        defaultTaskCategory={contextTaskCategory}
      >
        {renderCenterPanelHost(<div className={styles.error}>{t('common:errors.withMessage', { message: error })}</div>)}
      </MainLayout>
      {mobileChatOverlay}
      {overdueRecapDialog}
    </>);
  }

  // "Esta semana" view: collapsible sections grouped by each day of the current week
  if (selectedList === 'week') {
    return (<>
      <MainLayout
        sidebar={sidebarNode}
        title={pageTitle}
        titleVariant="heading"
        headerActions={headerActions}
        pinnedAction={tasksViewSwitch}
        onCreateTask={handleControlBarCreateTask}
        rightSidebar={computedRightSidebar}
        rightSidebarAsSheet={hasRightPanelContent}
        rightSidebarTransition={isDetailsMorphing ? 'morph' : 'slide'}
        onRightSidebarClose={handleRightPanelClose}
        onOpenChat={handleOpenChatGeneral}
        onSubmitPrompt={handleOpenChatGeneral}
        hideControlBar={isChatOpen}
        hideHeader={isCenterPanelActive}
        fullHeightContent={isCenterPanelActive}
        mainBodyRef={mainBodyRef}
        defaultTaskCategory={contextTaskCategory}
      >
        {renderCenterPanelHost(
          <div className={styles.content}>
            {weekViewData.map(({ dateStr, label, isPast, tasks: dayTasks }) => {
              const isOpen = weekSectionOpen[dateStr] ?? true;
              return (
                <Collapsible
                  key={dateStr}
                  label={label}
                  defaultOpen={true}
                  isOpen={isOpen}
                  onOpenChange={(open) =>
                    setWeekSectionOpen((prev) => ({ ...prev, [dateStr]: open }))
                  }
                  isPast={isPast}
                  disabled={dayTasks.length === 0}
                >
                  <div className={styles.sectionContent}>
                    {dayTasks.map((task) => (
                      <TaskItem
                        key={task.id}
                        task={task}
                        section="week"
                        onToggleCompletion={handleToggleCompletion}
                        onUpdateTask={handleUpdateTask}
                        onOpenDatePicker={handleOpenDatePicker}
                        onClick={handleTaskClick}
                        onDelete={handleDeleteTask}
                        onAskJarvi={handleAskJarviAboutTask}
                        isActive={selectedTask?.id === task.id}
                        hideCategoryChip={!!selectedTask}
                      />
                    ))}
                  </div>
                </Collapsible>
              );
            })}
          </div>
        )}
      </MainLayout>
      {mobileChatOverlay}
      {overdueRecapDialog}
    </>);
  }

  // "Calendário" view: dated tasks across week/month, plus undated tasks in week view.
  if (selectedList === 'later') {
    return (<>
      <MainLayout
        sidebar={sidebarNode}
        title={pageTitle}
        titleVariant="heading"
        headerActions={headerActions}
        pinnedAction={tasksViewSwitch && (
          <div className={styles.pinnedActions}>
            {calendarInboxButton}
            {tasksViewSwitch}
          </div>
        )}
        onCreateTask={handleControlBarCreateTask}
        rightSidebar={computedRightSidebar}
        rightSidebarAsSheet={hasRightPanelContent}
        rightSidebarTransition={isDetailsMorphing ? 'morph' : 'slide'}
        onRightSidebarClose={handleRightPanelClose}
        onOpenChat={handleOpenChatGeneral}
        onSubmitPrompt={handleOpenChatGeneral}
        hideControlBar={isChatOpen}
        hideHeader={true}
        fullHeightContent
        mainBodyRef={mainBodyRef}
        defaultTaskCategory={contextTaskCategory}
      >
        {renderCenterPanelHost(
          <div className={styles.centerPanelCalendarContent}>
            <CalendarView
              tasks={calendarDatedTasks}
              undatedTasks={calendarUndatedTasks}
              view={calendarView}
              anchorDate={calendarAnchorDate}
              selectedTaskId={selectedTask?.id}
            onAnchorDateChange={setCalendarAnchorDate}
            onTaskClick={handleTaskClick}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onCreateTask={async (title, dueDate) => {
              await handleControlBarCreateTask({ title, description: '', dueDate });
            }}
            onDeleteTask={handleDeleteTask}
            inboxOpen={isCalendarInboxOpen && !isMobile}
          />
          </div>,
          { fullHeight: true },
        )}
      </MainLayout>
      {mobileChatOverlay}
      {overdueRecapDialog}
    </>);
  }

  // If a specific list or category is selected (not "all"), show simple list without Collapsible
  if (selectedList !== 'all' || selectedCategoryName) {
    const simpleViewSection = selectedCategoryName ? 'category' : selectedList;
    const incompleteSimpleViewTasks = selectedCategoryName
      ? visibleTasks.filter((task) => !task.completed)
      : filteredTasks;

    return (<>
      <MainLayout
        sidebar={sidebarNode}
        title={pageTitle}
        titleVariant="heading"
        headerActions={headerActions}
        pinnedAction={tasksViewSwitch}
        onCreateTask={handleControlBarCreateTask}
        rightSidebar={computedRightSidebar}
        rightSidebarAsSheet={hasRightPanelContent}
        rightSidebarTransition={isDetailsMorphing ? 'morph' : 'slide'}
        onRightSidebarClose={handleRightPanelClose}
        onOpenChat={handleOpenChatGeneral}
        onSubmitPrompt={handleOpenChatGeneral}
        hideControlBar={isChatOpen}
        hideHeader={isCenterPanelActive}
        fullHeightContent={isCenterPanelActive}
        mainBodyRef={mainBodyRef}
        defaultTaskCategory={contextTaskCategory}
      >
        {renderCenterPanelHost(<div className={styles.content}>
          <div className={styles.sectionContent}>
            {incompleteSimpleViewTasks.length > 0 ? (
              incompleteSimpleViewTasks.map((task) => (
                <TaskItem
                  key={task.id}
                  task={task}
                  section={simpleViewSection}
                  onToggleCompletion={handleToggleCompletion}
                  onUpdateTask={handleUpdateTask}
                  onOpenDatePicker={handleOpenDatePicker}
                  onClick={handleTaskClick}
                  onDelete={handleDeleteTask}
                  onAskJarvi={handleAskJarviAboutTask}
                  isActive={selectedTask?.id === task.id}
                  hideCategoryChip={!!selectedTask}
                />
              ))
            ) : (
              <TaskEmptyState
                className={styles.emptyStateFullInSection}
                title={t('common:status.emptyYet')}
                description={
                  selectedCategoryName
                    ? t('page.empty.categoryHint')
                    : t('page.empty.listEmpty')
                }
              />
            )}
          </div>
        </div>)}
      </MainLayout>
      {mobileChatOverlay}
      {overdueRecapDialog}
    </>);
  }

  // Default view: "all" selected - show categorized tasks with Collapsible
  return (<>
    <MainLayout
      sidebar={sidebarNode}
      title={pageTitle}
        titleVariant="heading"
        headerActions={headerActions}
        pinnedAction={tasksViewSwitch}
        onCreateTask={handleControlBarCreateTask}
        onOpenTaskDetails={handleTaskClick}
        rightSidebar={computedRightSidebar}
        rightSidebarAsSheet={hasRightPanelContent}
        rightSidebarTransition={isDetailsMorphing ? 'morph' : 'slide'}
        onRightSidebarClose={handleRightPanelClose}
        onOpenChat={handleOpenChatGeneral}
        onSubmitPrompt={handleOpenChatGeneral}
        hideControlBar={isChatOpen}
        hideHeader={isCenterPanelActive}
        fullHeightContent={isCenterPanelActive}
        mainBodyRef={mainBodyRef}
        defaultTaskCategory={contextTaskCategory}
      >
      {renderCenterPanelHost(<DndContext
        sensors={sensors}
        collisionDetection={pointerDropCollision}
        measuring={DROP_MEASURING}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <div className={styles.content}>
          {visibleTasks.length === 0 && hasFilters && (
            <TaskEmptyState
              className={styles.emptyStateFull}
              title={t('page.empty.filteredTitle')}
              description={t('page.empty.filteredDescription')}
            />
          )}
          {visibleTasks.length === 0 && !hasFilters && pendingTasks.length === 0 && !isPendingTasksLoading && (
            <TaskEmptyState
              className={styles.emptyStateFull}
              title={t('common:status.emptyYet')}
              description={t('page.empty.firstTask')}
            />
          )}
          {/* Integration suggestions aren't tasks: hidden while filtering */}
          {!hasFilters && (isPendingTasksLoading || pendingTasksError || pendingTasks.length > 0) && (
            <Collapsible
              label={
                pendingTasks.length > 0
                  ? t('page.integrations.titleWithCount', { total: pendingTasks.length })
                  : t('page.integrations.title')
              }
              defaultOpen={true}
              isOpen={openSections.integracoes}
              onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, integracoes: isOpen }))}
            >
              <div className={styles.sectionContent}>
                {isPendingTasksLoading && (
                  <p className={styles.pendingSectionMessage}>{t('page.integrations.loading')}</p>
                )}

                {pendingTasksError && (
                  <p className={styles.pendingSectionError}>{pendingTasksError}</p>
                )}

                {pendingTasks.length > 0 && (
                  <div className={styles.pendingTaskList}>
                    {pendingTasks.map((pendingTask) => (
                      <PendingTaskCard
                        key={pendingTask.id}
                        task={pendingTask}
                        onConfirm={handleConfirmPendingTask}
                        onReject={handleRejectPendingTask}
                        onUpdate={handleUpdatePendingTask}
                        onClick={handlePendingTaskClick}
                        isActive={selectedPendingTask?.id === pendingTask.id}
                      />
                    ))}
                  </div>
                )}
              </div>
            </Collapsible>
          )}

          {/* ── Section anchors: only rendered when there are tasks to show ── */}
          {visibleTasks.length > 0 && <>

          {/* Vencidas — oculta quando vazia */}
          {categorizedTasks.vencidas.length > 0 && (
          <DroppableSection
            title={t('page.sections.overdue.title')}
            tasks={categorizedTasks.vencidas}
            emptyMessage={t('page.sections.overdue.empty')}
            sectionId="vencidas"
            defaultOpen={true}
            isOpen={openSections.vencidas}
            onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, vencidas: isOpen }))}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onOpenDatePicker={handleOpenDatePicker}
            onClick={handleTaskClick}
            onDelete={handleDeleteTask}
            onAskJarvi={handleAskJarviAboutTask}
            dropSlot={dropSlot}
            movingTask={movingTask}
            freezeRowLayout={isCommittingReorder}
            selectedTaskId={selectedTask?.id}
            hideCategoryChip={!!selectedTask}
          />
          )}

          {/* Hoje — sempre visível (exceto vazia durante um filtro) */}
          {(!hasFilters || categorizedTasks.hoje.length > 0) && (
          <DroppableSection
            title={t('page.sections.today.title')}
            tasks={categorizedTasks.hoje}
            emptyMessage={t('page.sections.today.empty')}
            sectionId="hoje"
            defaultOpen={true}
            isOpen={openSections.hoje}
            onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, hoje: isOpen }))}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onOpenDatePicker={handleOpenDatePicker}
            onClick={handleTaskClick}
            onDelete={handleDeleteTask}
            onAskJarvi={handleAskJarviAboutTask}
            dropSlot={dropSlot}
            movingTask={movingTask}
            freezeRowLayout={isCommittingReorder}
            selectedTaskId={selectedTask?.id}
            hideCategoryChip={!!selectedTask}
          />
          )}

          {/* Amanhã — oculta quando vazia */}
          {categorizedTasks.amanha.length > 0 && (
          <DroppableSection
            title={t('page.sections.tomorrow.title')}
            tasks={categorizedTasks.amanha}
            emptyMessage={t('page.sections.tomorrow.empty')}
            sectionId="amanha"
            defaultOpen={true}
            isOpen={openSections.amanha}
            onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, amanha: isOpen }))}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onOpenDatePicker={handleOpenDatePicker}
            onClick={handleTaskClick}
            onDelete={handleDeleteTask}
            onAskJarvi={handleAskJarviAboutTask}
            dropSlot={dropSlot}
            movingTask={movingTask}
            freezeRowLayout={isCommittingReorder}
            selectedTaskId={selectedTask?.id}
            hideCategoryChip={!!selectedTask}
          />
          )}

          {/* Esta semana (restante) — oculta quando vazia */}
          {categorizedTasks.estaSemana.length > 0 && (
          <DroppableSection
            title={t('page.sections.thisWeek.title')}
            tasks={categorizedTasks.estaSemana}
            emptyMessage={t('page.sections.thisWeek.empty')}
            sectionId="esta-semana"
            defaultOpen={true}
            isOpen={openSections['esta-semana']}
            onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, 'esta-semana': isOpen }))}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onOpenDatePicker={handleOpenDatePicker}
            onClick={handleTaskClick}
            onDelete={handleDeleteTask}
            onAskJarvi={handleAskJarviAboutTask}
            dropSlot={dropSlot}
            movingTask={movingTask}
            freezeRowLayout={isCommittingReorder}
            selectedTaskId={selectedTask?.id}
            hideCategoryChip={!!selectedTask}
            showDayOfWeek={true}
          />
          )}

          {/* Próxima semana — oculta quando vazia */}
          {categorizedTasks.proximaSemana.length > 0 && (
          <DroppableSection
            title={t('page.sections.nextWeek.title')}
            tasks={categorizedTasks.proximaSemana}
            emptyMessage={t('page.sections.nextWeek.empty')}
            sectionId="proxima-semana"
            defaultOpen={true}
            isOpen={openSections['proxima-semana']}
            onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, 'proxima-semana': isOpen }))}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onOpenDatePicker={handleOpenDatePicker}
            onClick={handleTaskClick}
            onDelete={handleDeleteTask}
            onAskJarvi={handleAskJarviAboutTask}
            dropSlot={dropSlot}
            movingTask={movingTask}
            freezeRowLayout={isCommittingReorder}
            selectedTaskId={selectedTask?.id}
            hideCategoryChip={!!selectedTask}
          />
          )}

          {/* Mais tarde (após próxima semana) — oculta quando vazia */}
          {categorizedTasks.maisTarde.length > 0 && (
          <DroppableSection
            title={t('page.sections.later.title')}
            tasks={categorizedTasks.maisTarde}
            emptyMessage={t('page.sections.later.empty')}
            sectionId="mais-tarde"
            defaultOpen={false}
            isOpen={openSections['mais-tarde']}
            onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, 'mais-tarde': isOpen }))}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onOpenDatePicker={handleOpenDatePicker}
            onClick={handleTaskClick}
            onDelete={handleDeleteTask}
            onAskJarvi={handleAskJarviAboutTask}
            dropSlot={dropSlot}
            movingTask={movingTask}
            freezeRowLayout={isCommittingReorder}
            selectedTaskId={selectedTask?.id}
            hideCategoryChip={!!selectedTask}
          />
          )}

          {/* Sem data — oculta quando vazia */}
          {categorizedTasks.semData.length > 0 && (
          <DroppableSection
            title={t('page.sections.noDate.title')}
            tasks={categorizedTasks.semData}
            emptyMessage={t('page.sections.noDate.empty')}
            sectionId="sem-data"
            defaultOpen={true}
            isOpen={openSections['sem-data']}
            onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, 'sem-data': isOpen }))}
            onToggleCompletion={handleToggleCompletion}
            onUpdateTask={handleUpdateTask}
            onOpenDatePicker={handleOpenDatePicker}
            onClick={handleTaskClick}
            onDelete={handleDeleteTask}
            onAskJarvi={handleAskJarviAboutTask}
            dropSlot={dropSlot}
            movingTask={movingTask}
            freezeRowLayout={isCommittingReorder}
            selectedTaskId={selectedTask?.id}
            hideCategoryChip={!!selectedTask}
          />
          )}

          {/* Concluídas */}
          {categorizedTasks.completadas.length > 0 && (
            <DroppableSection
              title={t('page.sections.completed.title')}
              tasks={categorizedTasks.completadas}
              emptyMessage={t('page.sections.completed.empty')}
              sectionId="completadas"
              defaultOpen={false}
              isOpen={openSections.completadas}
              onOpenChange={(isOpen) => setOpenSections(prev => ({ ...prev, completadas: isOpen }))}
              onToggleCompletion={handleToggleCompletion}
              onUpdateTask={handleUpdateTask}
              onOpenDatePicker={handleOpenDatePicker}
              onClick={handleTaskClick}
              onDelete={handleDeleteTask}
              onAskJarvi={handleAskJarviAboutTask}
              dropSlot={dropSlot}
              movingTask={movingTask}
              freezeRowLayout={isCommittingReorder}
              selectedTaskId={selectedTask?.id}
              hideCategoryChip={!!selectedTask}
            />
          )}

          </>}
        </div>

        {/* In <body>: the list's layer has `will-change: transform`, which would
            offset the fixed overlay from the pointer. No drop animation: the
            task is already in its new place when the copy goes. */}
        {createPortal(<DragOverlay dropAnimation={null}>
          {activeTask ? (
            <TaskItem
              task={activeTask}
              section="drag-overlay"
              onToggleCompletion={handleToggleCompletion}
              onUpdateTask={handleUpdateTask}
              onOpenDatePicker={handleOpenDatePicker}
              hideCategoryChip={!!selectedTask}
              isDragOverlay
            />
          ) : null}
        </DragOverlay>, document.body)}
      </DndContext>)}
    </MainLayout>
    {mobileChatOverlay}
    {overdueRecapDialog}
  </>);
}

