import { router } from 'expo-router';
import { useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Pressable, RefreshControl, SectionList, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { errorMessage } from '@/api/client';
import { usePromptBarSpace } from '@/features/navigation/prompt-bar';
import { ScreenHeader } from '@/features/navigation/screen-header';
import { categoryLabel } from '@/features/tasks/category-label';
import { COLLAPSED_BY_DEFAULT, sectionsForView, type SectionId } from '@/features/tasks/sections';
import { TaskRow, displayTitle } from '@/features/tasks/task-row';
import { useTaskView } from '@/features/tasks/task-view-context';
import { useCategoryNames, useDeleteTask, useLists, useTasks } from '@/features/tasks/use-tasks';
import { useToggleWithFeedback } from '@/features/tasks/use-toggle-with-feedback';
import { ViewPicker } from '@/features/tasks/view-picker';
import { useLocale } from '@/i18n';
import { useToday } from '@/lib/use-today';
import { useTheme } from '@/theme/theme-provider';
import { spacing } from '@/theme/tokens';
import { useMenu, type ViewInstance } from '@/ui/dropdown-menu';
import {
  ArrowsInLineVerticalIcon,
  ArrowsOutLineVerticalIcon,
  CalendarBlankIcon,
  CaretDownIcon,
  CaretRightIcon,
  ChatCircleIcon,
  DotsThreeIcon,
  FunnelSimpleIcon,
  PencilSimpleIcon,
  PlusIcon,
  SparkleIcon,
  TrashIcon,
} from '@/ui/icons';
import { NavButton } from '@/ui/nav-button';
import { EmptyState, ErrorState, LoadingState } from '@/ui/states';
import { Text } from '@/ui/text';
import { useToast } from '@/ui/toast';
import type { Task } from '@/types/models';

export default function TasksScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation(['tasks', 'common']);
  const locale = useLocale();
  const tasks = useTasks();
  const lists = useLists();
  const categories = useCategoryNames();
  const toggle = useToggleWithFeedback();
  const { remove, restore } = useDeleteTask();
  const { view, setView } = useTaskView();
  const toast = useToast();
  const showMenu = useMenu();
  const optionsButton = useRef<ViewInstance>(null);
  const bottomSpace = usePromptBarSpace();
  const [collapsed, setCollapsed] = useState<ReadonlySet<SectionId>>(COLLAPSED_BY_DEFAULT);
  const [filtersShown, setFiltersShown] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const today = useToday();

  const sections = useMemo(() => sectionsForView(tasks.data ?? [], view, today), [tasks.data, view, today]);
  // Smart views are a single list with no header to expand; only date-sectioned views collapse.
  const collapsible = view.kind === 'all' || view.kind === 'category' || view.kind === 'list';
  const allCollapsed = sections.length > 0 && sections.every((section) => collapsed.has(section.id));
  const visibleSections = useMemo(
    () =>
      sections.map((section) => ({
        ...section,
        count: section.data.length,
        data: collapsible && collapsed.has(section.id) ? [] : section.data,
      })),
    [sections, collapsed, collapsible],
  );

  const openTask = (task: Task) => router.push({ pathname: '/tarefa/[id]', params: { id: task.id } });

  const toggleSection = (id: SectionId) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([tasks.refetch(), lists.refetch()]);
    setRefreshing(false);
  };

  const confirmDelete = (task: Task) =>
    Alert.alert(t('detail.deleteConfirmTitle'), displayTitle(task.title), [
      { text: t('common:actions.cancel'), style: 'cancel' },
      {
        text: t('common:actions.delete'),
        style: 'destructive',
        onPress: () => {
          remove.mutate(task);
          toast({
            message: t('detail.deleted'),
            actionLabel: t('common:actions.undo'),
            onAction: () => restore.mutate(task),
          });
        },
      },
    ]);

  const showOptions = () =>
    showMenu(optionsButton, [
      {
        key: 'newTask',
        label: t('options.newTask'),
        icon: (color, size) => <PlusIcon size={size} color={color} />,
        onPress: () => router.push('/nova-tarefa'),
      },
      ...(collapsible
        ? [
            allCollapsed
              ? {
                  key: 'expand',
                  label: t('options.expandAll'),
                  icon: (color: string, size: number) => <ArrowsOutLineVerticalIcon size={size} color={color} />,
                  onPress: () => setCollapsed(new Set()),
                }
              : {
                  key: 'collapse',
                  label: t('options.collapseAll'),
                  icon: (color: string, size: number) => <ArrowsInLineVerticalIcon size={size} color={color} />,
                  onPress: () => setCollapsed(new Set(sections.map((section) => section.id))),
                },
          ]
        : []),
      {
        key: 'filter',
        label: t('options.filter'),
        icon: (color, size) => <FunnelSimpleIcon size={size} color={color} />,
        selected: filtersShown,
        onPress: () => {
          // Hiding the filters must not leave one applied with no way to see it.
          if (filtersShown) setView({ kind: 'all' });
          setFiltersShown(!filtersShown);
        },
      },
    ]);

  const showTaskMenu = (task: Task, button: RefObject<ViewInstance | null>) =>
    showMenu(button, [
      {
        key: 'ask',
        label: t('taskMenu.askJarvi'),
        icon: (color, size) => <ChatCircleIcon size={size} color={color} />,
        onPress: () => router.push({ pathname: '/tarefa/[id]/chat', params: { id: task.id } }),
      },
      {
        key: 'reschedule',
        label: t('taskMenu.reschedule'),
        icon: (color, size) => <CalendarBlankIcon size={size} color={color} />,
        onPress: () => router.push({ pathname: '/tarefa/[id]', params: { id: task.id, campo: 'date' } }),
      },
      {
        key: 'rename',
        label: t('taskMenu.editTitle'),
        icon: (color, size) => <PencilSimpleIcon size={size} color={color} />,
        onPress: () => router.push({ pathname: '/tarefa/[id]', params: { id: task.id, campo: 'title' } }),
      },
      {
        key: 'delete',
        label: t('common:actions.delete'),
        icon: (color, size) => <TrashIcon size={size} color={color} />,
        destructive: true,
        separatorBefore: true,
        onPress: () => confirmDelete(task),
      },
    ]);

  const header = (
    <View>
      <ScreenHeader
        title={view.kind === 'category' ? categoryLabel(view.name, { locale }) : t('screen.title')}
        action={
          <NavButton
            ref={optionsButton}
            icon={<DotsThreeIcon size={22} color={colors.contentPrimary} weight="bold" />}
            accessibilityLabel={t('options.label')}
            onPress={showOptions}
          />
        }
      />
      {filtersShown ? (
        <ViewPicker view={view} onChange={setView} categories={categories} lists={lists.data ?? []} />
      ) : null}
    </View>
  );

  let body;
  if (tasks.isPending) {
    body = (
      <>
        {header}
        <LoadingState />
      </>
    );
  } else if (tasks.isError && !tasks.data) {
    body = (
      <>
        {header}
        <ErrorState message={errorMessage(tasks.error)} onRetry={() => void tasks.refetch()} />
      </>
    );
  } else {
    body = (
      <SectionList
        sections={visibleSections}
        keyExtractor={(task) => task.id}
        renderItem={({ item }) => (
          <TaskRow task={item} today={today} onToggle={toggle} onOpen={openTask} onMenu={showTaskMenu} />
        )}
        renderSectionHeader={({ section }) => {
          if (!collapsible) return null;
          const title = t(`sections.${section.titleKey}`);
          const closed = collapsed.has(section.id);
          const Caret = closed ? CaretRightIcon : CaretDownIcon;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: !closed }}
              accessibilityLabel={t('screen.sectionA11y', { title, count: section.count })}
              onPress={() => toggleSection(section.id)}
              style={styles.sectionHeader}
            >
              <View style={styles.caret}>
                <Caret size={16} color={colors.contentPrimary} weight="bold" />
              </View>
              <Text variant="heading-sm">
                {title}
                {closed ? (
                  <Text variant="heading-sm" color="contentSecondary">
                    {` (${section.count})`}
                  </Text>
                ) : null}
              </Text>
              <View style={[styles.sectionLine, { backgroundColor: colors.borderPrimary }]} />
            </Pressable>
          );
        }}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <EmptyState
            icon={<SparkleIcon size={32} color={colors.contentInfo} />}
            title={t(`empty.${view.kind}.title`)}
            description={t(`empty.${view.kind}.description`)}
          />
        }
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: bottomSpace }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.contentInfo} />}
      />
    );
  }

  return (
    <SafeAreaView edges={['top']} style={[styles.root, { backgroundColor: colors.surfacePrimary }]}>
      {body}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: 20,
    paddingRight: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  caret: {
    width: 22,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
});
