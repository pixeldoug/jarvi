/**
 * CommandPalette — global search (⌘K, or "Buscar" in the Sidebar).
 *
 * Opens on the recent tasks and notes, mixed by last edit; the Tudo / Tarefas
 * / Notas tabs narrow both the recents and the results. Typing filters across
 * the app (actions, pages, Minha Conta pages, apps, categories, notes and
 * tasks), and each result shows where it matched, in bold. ↑↓ move, ↵ opens,
 * esc closes. The Sidebar renders it and passes its own handlers, so opening a
 * task view or category behaves exactly like the Sidebar items.
 *
 * Running a result closes the palette first: whatever it opens (Minha Conta,
 * an app dialog) replaces it, never stacks on it (compliance: one overlay).
 */

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ElementType,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { Locale } from '@jarvi/shared';
import {
  Bug,
  ChatCircle,
  CheckCircle,
  Checks,
  Circle,
  CirclesFour,
  Gear,
  Hash,
  Lightbulb,
  Microphone,
  Moon,
  Plugs,
  Plus,
  Repeat,
  Sun,
  X,
} from '@phosphor-icons/react';
import { isComposing } from '../../../lib/keyboard';
import { Button, Dialog, Divider, ListItem, NewNoteIcon, NoteIcon, SegmentedControl } from '../../ui';
import { toast } from '../../ui/Sonner';
import { useTasks, type Task } from '../../../contexts/TaskContext';
import { useTheme } from '../../../contexts/ThemeContext';
import { useNoteMutations, useNotesList } from '../../../hooks/useNotes';
import type { NoteListItem } from '../../../lib/notesApi';
import { captureProductEvent } from '../../../lib/productAnalytics';
import { formatFrequencyChip } from '../../../lib/recurrence';
import { formatTaskDate, isToday, parseDateString } from '../../../lib/utils';
import { formatDate, formatTime, useLocale } from '../../../i18n';
import type { FeedbackKind } from '../../../lib/posthogFeedback';
import { APPS, appDescription, appName } from '../apps/AppConnectPages';
import { SIDEBAR_ITEMS, type SettingsPage } from '../account/SettingsDialog/SettingsDialog';
import { docToPlainText, noteDay } from '../notes/noteText';
import { getCategoryLabel } from '../tasks/CategoryPicker/categoryLabels';
import {
  findMatchRanges,
  matchScore,
  snippetAround,
  tokenizeQuery,
  type SearchFields,
} from './commandSearch';
import styles from './CommandPalette.module.css';

// ── Types ─────────────────────────────────────────────────────────────────────

type PaletteTab = 'all' | 'tasks' | 'notes';

/** Labels: `search:tabs.<value>`, resolved in render */
const TAB_VALUES: readonly PaletteTab[] = ['all', 'tasks', 'notes'];

type GroupId =
  | 'actions'
  | 'recent'
  | 'navigation'
  | 'notes'
  | 'tasks'
  | 'categories'
  | 'apps'
  | 'settings';

/** Tie-break between groups while searching in Tudo */
const GROUP_ORDER: GroupId[] = [
  'actions',
  'recent',
  'navigation',
  'notes',
  'tasks',
  'categories',
  'apps',
  'settings',
];

/** Results per group while searching in Tudo */
const GROUP_LIMITS: Partial<Record<GroupId, number>> = { notes: 8, tasks: 8, categories: 6 };
/** Results while searching in the Tarefas or Notas tab */
const TAB_RESULTS_MAX = 50;

const RECENT_ITEMS = 10;

interface PaletteItem {
  key: string;
  group: GroupId;
  label: string;
  icon?: ElementType;
  iconNode?: ReactNode;
  /** Right side of the row (date, "Em breve"…) */
  meta?: string;
  /** Second line while searching, when `search.body` has nothing to quote */
  description?: string;
  search: SearchFields;
  /** Added to the match score (completed tasks sink below pending ones) */
  boost?: number;
  run: () => void;
}

interface PaletteGroup {
  id: GroupId;
  items: PaletteItem[];
}

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  categories: Array<{ id: string; name: string; count: number }>;
  /** The Sidebar's task view handler (page callback on /tasks, router state elsewhere) */
  onSelectList: (list: 'all' | 'recurring') => void;
  onSelectCategory: (name: string) => void;
  onOpenSettings: (page: SettingsPage) => void;
  onOpenFeedback: (kind: FeedbackKind) => void;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** `t` of the palette (search first, then common and layout) */
type PaletteT = TFunction<['search', 'common', 'layout']>;

/** What the item builders need to write their text in the current language */
interface PaletteText {
  t: PaletteT;
  locale: Locale;
}

/** "agora", "há 5 min", "há 3 h", "Ontem", then the day (en: "now", "5 min ago"…) */
function formatShortAgo(iso: string, { t, locale }: PaletteText, now = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return t('ago.now');
  if (minutes < 60) return t('ago.minutes', { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('ago.hours', { hours });
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (new Date(time).toDateString() === yesterday.toDateString()) return t('common:time.yesterday');
  return formatDate(iso, 'dayMonthAuto', locale);
}

/** "Hoje, 14:00", "Amanhã", else the date (en: "Today, 2:00 PM"…) */
function formatTaskDay(task: Task, { t, locale }: PaletteText): string | null {
  if (!task.due_date) return null;
  const rawTime = task.time?.trim() ?? '';
  const withTime = (day: string) =>
    rawTime
      ? t('common:time.dateWithTime', { date: day, time: formatTime(rawTime, 'clock', locale) || rawTime })
      : day;
  if (isToday(task.due_date)) return withTime(t('common:time.today'));
  const date = parseDateString(task.due_date);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (date && date.toDateString() === tomorrow.toDateString()) return withTime(t('common:time.tomorrow'));
  return formatTaskDate(task.due_date, task.time);
}

/** Task descriptions may be a TipTap doc, HTML or plain text. */
function descriptionToText(description: string | undefined): string {
  if (!description) return '';
  const trimmed = description.trim();
  if (trimmed.startsWith('{')) return docToPlainText(trimmed);
  return trimmed
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * One row per recurring series: its occurrences share the title, so only the
 * next pending one stays (tasks arrive sorted by date).
 */
function dedupeRecurringTasks(tasks: Task[]): Task[] {
  const seen = new Set<string>();
  const ordered = [...tasks].sort((a, b) => Number(a.completed) - Number(b.completed));
  return ordered.filter((task) => {
    const series = task.recurrence_parent_id ?? (task.recurrence_type && task.recurrence_type !== 'none' ? task.id : null);
    if (!series) return true;
    if (seen.has(series)) return false;
    seen.add(series);
    return true;
  });
}

const updatedAtMs = (row: { updated_at: string }): number => Date.parse(row.updated_at) || 0;
const byRecency = (a: { updated_at: string }, b: { updated_at: string }) => updatedAtMs(b) - updatedAtMs(a);

/** Recents show when it was last edited; results show the note's day. */
function noteItem(
  note: NoteListItem,
  group: 'notes' | 'recent',
  text: PaletteText,
  run: () => void,
): PaletteItem {
  const title = note.title.trim() || text.t('common:actions.newNote');
  const day = note.date_removed ? null : formatDate(noteDay(note), 'dayMonthAuto', text.locale);
  return {
    key: `${group}:note:${note.id}`,
    group,
    label: title,
    icon: note.has_transcript ? Microphone : NoteIcon,
    meta: group === 'recent' ? formatShortAgo(note.updated_at, text) : day ?? undefined,
    search: { title, keywords: note.category ?? undefined, body: note.preview },
    run,
  };
}

/**
 * Search keywords for a stored category: the label on screen plus the stored
 * name when they differ ("Work Trabalho"), so either one finds it.
 */
function categoryKeywords(name: string | null | undefined): string | undefined {
  if (!name) return undefined;
  const label = getCategoryLabel(name);
  return label === name ? name : `${label} ${name}`;
}

/** Recents show when it was last edited; results show when it is due. */
function taskItem(task: Task, group: 'tasks' | 'recent', text: PaletteText, run: () => void): PaletteItem {
  const frequency = formatFrequencyChip(task.recurrence_type, task.recurrence_config);
  const categoryLabel = getCategoryLabel(task.category);
  const details = [frequency, categoryLabel ? `# ${categoryLabel}` : null].filter(Boolean).join(' · ');
  return {
    key: `${group}:task:${task.id}`,
    group,
    label: task.title,
    icon: task.completed ? CheckCircle : Circle,
    meta:
      group === 'recent'
        ? formatShortAgo(task.updated_at, text)
        : task.completed
          ? text.t('task.completed')
          : formatTaskDay(task, text) ?? undefined,
    description: details || undefined,
    search: { title: task.title, keywords: categoryKeywords(task.category), body: descriptionToText(task.description) },
    boost: task.completed ? -10 : 0,
    run,
  };
}

/** A result's second line: where its body matched, or its description. */
function resultDescription(item: PaletteItem, tokens: string[]): string | undefined {
  const body = item.search.body?.trim();
  return body ? snippetAround(body, tokens) : item.description;
}

/** `text` with the query's words in bold. */
function highlight(text: string, tokens: string[]): ReactNode {
  const ranges = findMatchRanges(text, tokens);
  if (ranges.length === 0) return text;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(
      <mark key={start} className={styles.match}>
        {text.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function CommandPalette({ isOpen, onClose, ...props }: CommandPaletteProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      width="lg"
      showCloseButton={false}
      className={styles.dialog}
      contentClassName={styles.dialogContent}
      overlayClassName={styles.overlay}
    >
      {/* Mounted only while open: it starts on Tudo with an empty query */}
      <CommandPaletteBody onClose={onClose} {...props} />
    </Dialog>
  );
}

function CommandPaletteBody({
  onClose,
  categories,
  onSelectList,
  onSelectCategory,
  onOpenSettings,
  onOpenFeedback,
}: Omit<CommandPaletteProps, 'isOpen'>) {
  const { t } = useTranslation(['search', 'common', 'layout']);
  const locale = useLocale();
  const text = useMemo<PaletteText>(() => ({ t, locale }), [t, locale]);
  const navigate = useNavigate();
  const { tasks } = useTasks();
  const { isLight, toggleTheme } = useTheme();
  const { createNote } = useNoteMutations();
  const notesQuery = useNotesList();
  const notes = notesQuery.data;

  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<PaletteTab>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // ── Items ─────────────────────────────────────────────────────────────────

  const staticItems = useMemo(() => {
    const createNoteAndOpen = async () => {
      try {
        const created = await createNote();
        captureProductEvent('note_created', { source: 'command_palette' });
        navigate(`/notes/${created.id}`);
      } catch (error) {
        console.error('Failed to create note:', error);
        toast.error(t('toast.createNoteFailed'));
      }
    };

    const newNoteLabel = t('common:actions.newNote');
    const themeLabel = isLight ? t('actions.theme.enableDark') : t('actions.theme.enableLight');

    const actions: PaletteItem[] = [
      {
        key: 'action:new-note',
        group: 'actions',
        label: newNoteLabel,
        icon: NewNoteIcon,
        description: t('actions.newNote.description'),
        search: { title: newNoteLabel, keywords: t('actions.newNote.keywords') },
        run: () => void createNoteAndOpen(),
      },
      {
        key: 'action:new-category',
        group: 'actions',
        label: t('actions.newCategory.label'),
        icon: Plus,
        description: t('actions.newCategory.description'),
        search: { title: t('actions.newCategory.label'), keywords: t('actions.newCategory.keywords') },
        run: () => onOpenSettings('categories'),
      },
      {
        key: 'action:theme',
        group: 'actions',
        label: themeLabel,
        icon: isLight ? Moon : Sun,
        description: t('actions.theme.description'),
        search: { title: themeLabel, keywords: t('actions.theme.keywords') },
        run: toggleTheme,
      },
      {
        key: 'action:ideas',
        group: 'actions',
        label: t('actions.ideas.label'),
        icon: Lightbulb,
        description: t('actions.ideas.description'),
        search: { title: t('actions.ideas.label'), keywords: t('actions.ideas.keywords') },
        run: () => onOpenFeedback('ideas'),
      },
      {
        key: 'action:report',
        group: 'actions',
        label: t('actions.report.label'),
        icon: Bug,
        description: t('actions.report.description'),
        search: { title: t('actions.report.label'), keywords: t('actions.report.keywords') },
        run: () => onOpenFeedback('report'),
      },
    ];

    /** A page of the app: label, description and search synonyms from `search:nav.<id>` */
    const navItem = (
      id: 'tasks' | 'recurring' | 'notes' | 'chats' | 'apps' | 'account',
      icon: ElementType,
      run: () => void,
    ): PaletteItem => ({
      key: `nav:${id}`,
      group: 'navigation',
      label: t(`nav.${id}.label`),
      icon,
      description: t(`nav.${id}.description`),
      search: { title: t(`nav.${id}.label`), keywords: t(`nav.${id}.keywords`) },
      run,
    });

    const navigation: PaletteItem[] = [
      navItem('tasks', Checks, () => onSelectList('all')),
      navItem('recurring', Repeat, () => onSelectList('recurring')),
      navItem('notes', NoteIcon, () => navigate('/notes')),
      navItem('chats', ChatCircle, () => navigate('/chats')),
      navItem('apps', CirclesFour, () => navigate('/apps')),
      navItem('account', Gear, () => onOpenSettings('profile')),
    ];

    const settings: PaletteItem[] = SIDEBAR_ITEMS.map((page) => {
      const pageLabel = t(`layout:settingsPages.${page.id}`);
      return {
        key: `settings:${page.id}`,
        group: 'settings',
        label: pageLabel,
        icon: page.icon,
        description: t('settings.openPage', { page: pageLabel }),
        search: {
          title: pageLabel,
          keywords: `${t('settings.keywordsBase')} ${t(`settings.keywords.${page.id}`)}`,
        },
        run: () => onOpenSettings(page.id),
      };
    });

    const apps: PaletteItem[] = APPS.map((app) => ({
      key: `app:${app.id}`,
      group: 'apps',
      label: appName(app.id),
      ...(app.id === 'ai'
        ? { icon: Plugs }
        : { iconNode: <img src={app.icon} alt="" className={styles.appLogo} draggable={false} /> }),
      meta: app.available ? undefined : t('common:status.comingSoon'),
      search: {
        title: appName(app.id),
        keywords: `${t('apps.keywords')} ${app.id === 'ai' ? t('apps.aiKeywords') : ''}`,
        body: appDescription(app.id),
      },
      run: () => navigate(app.available ? `/apps?app=${app.id}` : '/apps'),
    }));

    return { actions, navigation, settings, apps };
  }, [t, createNote, navigate, isLight, toggleTheme, onOpenSettings, onOpenFeedback, onSelectList]);

  const categoryItems = useMemo<PaletteItem[]>(
    () =>
      categories.map((category) => {
        // Default categories show a translated label ("Work"); the stored
        // name stays a keyword so "Trabalho" still finds it.
        const label = getCategoryLabel(category.name);
        const keywords =
          label === category.name ? t('category.keywords') : `${category.name} ${t('category.keywords')}`;
        return {
          key: `category:${category.id}`,
          group: 'categories',
          label,
          icon: Hash,
          meta: category.count > 0 ? String(category.count) : undefined,
          description: t('category.pending', { count: category.count }),
          search: { title: label, keywords },
          // The stored name, not the label: the filter matches stored data.
          run: () => onSelectCategory(category.name),
        };
      }),
    [t, categories, onSelectCategory],
  );

  const noteItems = useMemo(
    () => (notes ?? []).map((note) => noteItem(note, 'notes', text, () => navigate(`/notes/${note.id}`))),
    [notes, text, navigate],
  );

  const taskItems = useMemo(
    () =>
      dedupeRecurringTasks(tasks).map((task) =>
        taskItem(task, 'tasks', text, () => navigate('/tasks', { state: { openTaskId: task.id } })),
      ),
    [tasks, text, navigate],
  );

  /** Last edited first; pending tasks only (finished ones are still found by searching). */
  const recentItems = useMemo<Record<PaletteTab, PaletteItem[]>>(() => {
    const noteRows = [...(notes ?? [])]
      .sort(byRecency)
      .slice(0, RECENT_ITEMS)
      .map((note) => ({
        at: updatedAtMs(note),
        item: noteItem(note, 'recent', text, () => navigate(`/notes/${note.id}`)),
      }));
    const taskRows = dedupeRecurringTasks(tasks)
      .filter((task) => !task.completed)
      .sort(byRecency)
      .slice(0, RECENT_ITEMS)
      .map((task) => ({
        at: updatedAtMs(task),
        item: taskItem(task, 'recent', text, () => navigate('/tasks', { state: { openTaskId: task.id } })),
      }));
    return {
      all: [...noteRows, ...taskRows]
        .sort((a, b) => b.at - a.at)
        .slice(0, RECENT_ITEMS)
        .map((row) => row.item),
      tasks: taskRows.map((row) => row.item),
      notes: noteRows.map((row) => row.item),
    };
  }, [notes, tasks, text, navigate]);

  // ── Results ───────────────────────────────────────────────────────────────

  const tokens = useMemo(() => tokenizeQuery(query), [query]);
  const isSearching = tokens.length > 0;

  const groups = useMemo<PaletteGroup[]>(() => {
    if (tokens.length === 0) {
      const items = recentItems[tab];
      return items.length > 0 ? [{ id: 'recent' as const, items }] : [];
    }

    const candidates =
      tab === 'tasks'
        ? taskItems
        : tab === 'notes'
          ? noteItems
          : [
              ...staticItems.actions,
              ...staticItems.navigation,
              ...noteItems,
              ...taskItems,
              ...categoryItems,
              ...staticItems.apps,
              ...staticItems.settings,
            ];

    const byGroup = new Map<GroupId, Array<{ item: PaletteItem; score: number; order: number }>>();
    candidates.forEach((item, order) => {
      const score = matchScore(tokens, item.search);
      if (score === null) return;
      const bucket = byGroup.get(item.group) ?? [];
      bucket.push({ item, score: score + (item.boost ?? 0), order });
      byGroup.set(item.group, bucket);
    });

    const ranked = [...byGroup.entries()].map(([id, matches]) => {
      matches.sort((a, b) => b.score - a.score || a.order - b.order);
      const limit = tab === 'all' ? GROUP_LIMITS[id] ?? matches.length : TAB_RESULTS_MAX;
      return { id, best: matches[0].score, items: matches.slice(0, limit).map((match) => match.item) };
    });

    // The group holding the best match comes first.
    ranked.sort((a, b) => b.best - a.best || GROUP_ORDER.indexOf(a.id) - GROUP_ORDER.indexOf(b.id));
    return ranked.map(({ id, items }) => ({ id, items }));
  }, [tokens, tab, recentItems, staticItems, noteItems, taskItems, categoryItems]);

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const safeIndex = Math.min(activeIndex, Math.max(flatItems.length - 1, 0));
  const activeItem = flatItems[safeIndex];

  useEffect(() => {
    setActiveIndex(0);
    listRef.current?.scrollTo({ top: 0 });
  }, [query, tab]);

  useEffect(() => {
    if (!activeItem) return;
    const element = document.getElementById(optionId(listboxId, activeItem.key));
    element?.scrollIntoView({ block: 'nearest' });
  }, [activeItem, listboxId]);

  const runItem = (item: PaletteItem) => {
    onClose();
    item.run();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(event)) return;
    const count = flatItems.length;
    if (event.key === 'ArrowDown' && count > 0) {
      event.preventDefault();
      setActiveIndex((safeIndex + 1) % count);
    } else if (event.key === 'ArrowUp' && count > 0) {
      event.preventDefault();
      setActiveIndex((safeIndex - 1 + count) % count);
    } else if (event.key === 'Enter' && activeItem) {
      event.preventDefault();
      runItem(activeItem);
    }
  };

  const changeTab = (next: PaletteTab) => {
    setTab(next);
    // Keep typing right away (arrow keys on the tabs move their own focus back)
    inputRef.current?.focus();
  };

  const clearQuery = () => {
    setQuery('');
    inputRef.current?.focus();
  };

  const notesLoading = notesQuery.isLoading && tab !== 'tasks';
  const emptyMessage = isSearching
    ? notesLoading
      ? t('empty.searching')
      : t('empty.noResults', { query: query.trim() })
    : notesLoading
      ? t('empty.loading')
      : tab === 'tasks'
        ? t('empty.noTasks')
        : tab === 'notes'
          ? t('empty.noNotes')
          : t('empty.recents');

  const tabItems = TAB_VALUES.map((value) => ({ value, label: t(`tabs.${value}`) }));

  // A tab of one kind needs no group headers while searching.
  const showGroupLabels = !isSearching || tab === 'all';

  let flatIndex = -1;

  return (
    <div className={styles.palette}>
      <div className={styles.searchRow}>
        <input
          ref={inputRef}
          className={styles.searchInput}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('input.placeholder')}
          aria-label={t('input.ariaLabel')}
          role="combobox"
          aria-expanded
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeItem ? optionId(listboxId, activeItem.key) : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        {query && (
          <>
            <Button variant="ghost" size="small" onClick={clearQuery}>
              {t('input.clear')}
            </Button>
            <Divider orientation="vertical" className={styles.headerDivider} />
          </>
        )}
        <Button
          variant="ghost"
          size="small"
          icon={X}
          iconPosition="icon-only"
          aria-label={t('common:actions.close')}
          onClick={onClose}
        />
      </div>

      <div className={styles.tabs}>
        <SegmentedControl items={tabItems} value={tab} onChange={changeTab} aria-label={t('filterByType')} />
      </div>

      <div ref={listRef} className={styles.results} id={listboxId} role="listbox" aria-label={t('results')}>
        {groups.map((group) => (
          <div key={group.id} role="group" aria-label={t(`groups.${group.id}`)} className={styles.group}>
            {showGroupLabels && (
              <div className={styles.groupLabel} aria-hidden>
                {t(`groups.${group.id}`)}
              </div>
            )}
            {group.items.map((item) => {
              flatIndex += 1;
              const index = flatIndex;
              const highlighted = index === safeIndex;
              const description = isSearching ? resultDescription(item, tokens) : undefined;
              return (
                <ListItem
                  key={item.key}
                  label={isSearching ? highlight(item.label, tokens) : item.label}
                  description={description ? highlight(description, tokens) : undefined}
                  icon={item.icon}
                  iconNode={item.iconNode}
                  trailing={item.meta ? <span className={styles.meta}>{item.meta}</span> : undefined}
                  className={`${styles.option} ${description ? styles.optionTwoLines : styles.optionOneLine}`}
                  onClick={() => runItem(item)}
                  buttonProps={{
                    id: optionId(listboxId, item.key),
                    role: 'option',
                    'aria-selected': highlighted,
                    tabIndex: -1,
                    'data-highlighted': highlighted || undefined,
                    // Keep the focus (and the caret) in the search field.
                    onMouseDown: (event) => event.preventDefault(),
                    onMouseMove: () => {
                      if (index !== safeIndex) setActiveIndex(index);
                    },
                  }}
                />
              );
            })}
          </div>
        ))}

        {flatItems.length === 0 && <p className={styles.empty}>{emptyMessage}</p>}
      </div>
    </div>
  );
}

function optionId(listboxId: string, key: string): string {
  return `${listboxId}-option-${key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}
