import { router, usePathname } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChat } from '@/features/chat/chat-provider';
import { useChats, useOpenChat } from '@/features/chat/use-chats';
import { categoryLabel } from '@/features/tasks/category-label';
import { useTaskView } from '@/features/tasks/task-view-context';
import { useCategoryNames } from '@/features/tasks/use-tasks';
import { useLocale } from '@/i18n';
import { useTheme } from '@/theme/theme-provider';
import { elevation, radius, spacing } from '@/theme/tokens';
import {
  ChatCircleIcon,
  ChecksIcon,
  CirclesFourIcon,
  GearIcon,
  HashIcon,
  MagnifyingGlassIcon,
  NoteIcon,
  PlusIcon,
} from '@/ui/icons';
import { NavButton } from '@/ui/nav-button';
import { Text } from '@/ui/text';
import { useDrawer } from './app-drawer';

/** Conversations listed in the menu; the rest are found through Buscar. */
const RECENT_CHATS = 5;
const ICON_SIZE = 24;
const FOOTER_HEIGHT = 44;

/** The side menu (web sidebar): the main screens, categories, recent chats, settings and search. */
export function DrawerMenu() {
  const { t } = useTranslation(['ui', 'chat', 'common']);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const locale = useLocale();
  const drawer = useDrawer();
  const pathname = usePathname();
  const { view, setView } = useTaskView();
  const categories = useCategoryNames();
  const chats = useChats();
  const chat = useChat();
  const { open: openChat, openingId } = useOpenChat();

  const onTasks = pathname === '/';
  // Task and note conversations too: this list is the only way back to them.
  const recentChats = (chats.data ?? []).slice(0, RECENT_CHATS);
  const footerBottom = Math.max(insets.bottom, spacing.lg) + spacing.xs;

  const showTasks = (next: typeof view) => {
    setView(next);
    drawer.close();
    router.navigate('/');
  };
  const push = (href: '/ajustes' | '/ajustes/categorias' | '/buscar' | '/jarvi') => {
    drawer.close();
    router.push(href);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <Text variant="heading-lg" accessibilityRole="header" style={styles.brand}>
        {t('common:app.name')}
      </Text>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: footerBottom + FOOTER_HEIGHT + spacing.xl }}
      >
        <View style={styles.group}>
          <MenuRow
            label={t('tabs.tasks')}
            icon={(color) => <ChecksIcon size={ICON_SIZE} color={color} />}
            active={onTasks && view.kind !== 'category'}
            onPress={() => showTasks({ kind: 'all' })}
          />
          <MenuRow
            label={t('tabs.notes')}
            icon={(color) => <NoteIcon size={ICON_SIZE} color={color} />}
            active={pathname === '/notas'}
            onPress={() => {
              drawer.close();
              router.navigate('/notas');
            }}
          />
          <MenuRow
            label={t('tabs.apps')}
            icon={(color) => <CirclesFourIcon size={ICON_SIZE} color={color} />}
            active={pathname === '/apps'}
            onPress={() => {
              drawer.close();
              router.navigate('/apps');
            }}
          />
        </View>

        <Divider />
        <GroupLabel>{t('menu.categories')}</GroupLabel>
        <View style={styles.group}>
          {categories.map((name) => (
            <MenuRow
              key={name}
              label={categoryLabel(name, { locale })}
              icon={(color) => <HashIcon size={ICON_SIZE} color={color} />}
              active={onTasks && view.kind === 'category' && view.name === name}
              onPress={() => showTasks({ kind: 'category', name })}
            />
          ))}
          <MenuRow
            label={t('menu.newCategory')}
            icon={(color) => <PlusIcon size={ICON_SIZE} color={color} />}
            onPress={() => push('/ajustes/categorias')}
          />
        </View>

        <Divider />
        <GroupLabel>{t('menu.chats')}</GroupLabel>
        <View style={styles.group}>
          {recentChats.map((conversation) => (
            <MenuRow
              key={conversation.id}
              label={conversation.title || t('chat:screen.newConversation')}
              icon={(color) =>
                openingId === conversation.id ? (
                  <ActivityIndicator color={color} style={styles.spinner} />
                ) : (
                  <ChatCircleIcon size={ICON_SIZE} color={color} />
                )
              }
              onPress={() => void openChat(conversation.id).then((opened) => opened && drawer.close())}
            />
          ))}
          <MenuRow
            label={t('chat:screen.newConversation')}
            icon={(color) => <PlusIcon size={ICON_SIZE} color={color} />}
            onPress={() => {
              chat.reset();
              push('/jarvi');
            }}
          />
        </View>
      </ScrollView>

      <View style={[styles.footer, { bottom: footerBottom }]}>
        <NavButton
          icon={<GearIcon size={22} color={colors.contentPrimary} />}
          accessibilityLabel={t('tabs.settings')}
          onPress={() => push('/ajustes')}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('menu.search')}
          onPress={() => push('/buscar')}
          style={({ pressed }) => [
            styles.search,
            { backgroundColor: colors.surfaceCard, boxShadow: elevation.button, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <MagnifyingGlassIcon size={20} color={colors.contentTertiary} />
          <Text variant="body-md" color="contentTertiary">
            {t('menu.search')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function MenuRow({
  label,
  icon,
  active = false,
  onPress,
}: {
  label: string;
  icon: (color: string) => ReactNode;
  active?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        active && { backgroundColor: colors.surfaceAccentSubtle },
        pressed && !active && { backgroundColor: colors.surfaceSecondary },
      ]}
    >
      {icon(active ? colors.contentInfo : colors.contentPrimary)}
      <Text variant="body-lg" color={active ? 'contentInfo' : 'contentPrimary'} numberOfLines={1} style={styles.rowLabel}>
        {label}
      </Text>
    </Pressable>
  );
}

function GroupLabel({ children }: { children: string }) {
  return (
    <Text variant="label-sm" color="contentTertiary" style={styles.groupLabel}>
      {children.toLocaleUpperCase()}
    </Text>
  );
}

function Divider() {
  const { colors } = useTheme();
  return (
    <View style={styles.divider}>
      <View style={[styles.line, { backgroundColor: colors.separator }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  brand: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
  },
  group: {
    paddingHorizontal: spacing.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.round,
  },
  rowLabel: {
    flex: 1,
  },
  spinner: {
    width: ICON_SIZE,
    height: ICON_SIZE,
  },
  groupLabel: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm,
  },
  divider: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  line: {
    height: 1,
  },
  footer: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    flexDirection: 'row',
    gap: spacing.sm,
  },
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    height: FOOTER_HEIGHT,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.round,
  },
});
