import * as WebBrowser from 'expo-web-browser';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { APP_CATALOG, type AppEntry } from '@/features/apps/catalog';
import { useAppConnections } from '@/features/apps/use-app-connections';
import { usePromptBarSpace } from '@/features/navigation/prompt-bar';
import { ScreenHeader } from '@/features/navigation/screen-header';
import { WEB_APP_URL } from '@/lib/links';
import { formatE164 } from '@/lib/phone';
import { useTheme } from '@/theme/theme-provider';
import { radius, spacing } from '@/theme/tokens';
import { useMenu, type ViewInstance } from '@/ui/dropdown-menu';
import { DotsThreeVerticalIcon, GearIcon, PlugsIcon } from '@/ui/icons';
import { ListCard, ListCardIcon, ListCardLogo, ListCardText } from '@/ui/list-card';
import { Text } from '@/ui/text';

/** Connecting and managing an app happens on the web for now; the app shows what is connected. */
const openWebApps = () => void WebBrowser.openBrowserAsync(`${WEB_APP_URL}/apps`);

export default function AppsScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation('apps');
  const connections = useAppConnections();
  const bottomSpace = usePromptBarSpace();
  const [refreshing, setRefreshing] = useState(false);

  const isConnected = (app: AppEntry) =>
    app.id === 'whatsapp' ? connections.whatsappLinked : app.id === 'ai' ? connections.aiLinked : false;
  const connected = APP_CATALOG.filter(isConnected);
  const available = APP_CATALOG.filter((app) => !isConnected(app));

  const refresh = async () => {
    setRefreshing(true);
    await connections.refetch();
    setRefreshing(false);
  };

  const group = (label: string, apps: AppEntry[], areConnected: boolean) =>
    apps.length > 0 ? (
      <View style={styles.group}>
        <Text variant="label-md" color="contentSecondary" accessibilityRole="header" style={styles.groupLabel}>
          {label}
        </Text>
        <View style={styles.cards}>
          {apps.map((app) => (
            <AppCard
              key={app.id}
              app={app}
              connected={areConnected}
              phone={app.id === 'whatsapp' && areConnected ? connections.whatsappPhone : ''}
            />
          ))}
        </View>
      </View>
    ) : null;

  return (
    <SafeAreaView edges={['top']} style={[styles.root, { backgroundColor: colors.surfacePrimary }]}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: bottomSpace }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.contentInfo} />}
      >
        <ScreenHeader title={t('page.title')} />
        <View style={styles.groups}>
          {group(t('list.connected'), connected, true)}
          {group(t('list.available'), available, false)}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function AppCard({ app, connected, phone }: { app: AppEntry; connected: boolean; phone: string }) {
  const { colors } = useTheme();
  const { t } = useTranslation(['apps', 'common']);
  const showMenu = useMenu();
  const menuButton = useRef<ViewInstance>(null);
  const name = t(`catalog.${app.id}.name`);
  const description = phone ? t('list.connectedTo', { phone: formatE164(phone) }) : t(`catalog.${app.id}.description`);

  let action;
  if (!app.available) {
    action = <ListCardText>{t('common:status.comingSoon')}</ListCardText>;
  } else if (connected) {
    action = (
      <Pressable
        ref={menuButton}
        accessibilityRole="button"
        accessibilityLabel={t('list.moreOptions', { app: name })}
        hitSlop={6}
        onPress={() =>
          showMenu(menuButton, [
            {
              key: 'manage',
              label: t('list.manage'),
              icon: (color, size) => <GearIcon size={size} color={color} />,
              onPress: openWebApps,
            },
          ])
        }
        style={({ pressed }) => [styles.more, { opacity: pressed ? 0.5 : 1 }]}
      >
        <DotsThreeVerticalIcon size={20} color={colors.contentSecondary} weight="bold" />
      </Pressable>
    );
  } else {
    action = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('list.connectApp', { app: name })}
        accessibilityHint={t('list.opensWeb')}
        hitSlop={8}
        onPress={openWebApps}
        style={({ pressed }) => [
          styles.connect,
          { backgroundColor: colors.surfacePrimary, borderColor: colors.borderPrimary, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <Text variant="label-md">{t('common:actions.connect')}</Text>
      </Pressable>
    );
  }

  return (
    <ListCard
      icon={
        app.logo ? (
          <ListCardLogo>
            <Image source={app.logo} style={styles.logo} resizeMode="contain" accessibilityIgnoresInvertColors />
          </ListCardLogo>
        ) : (
          <ListCardIcon>
            <PlugsIcon size={20} color={colors.contentPrimary} />
          </ListCardIcon>
        )
      }
      title={name}
      description={description}
      descriptionLines={3}
      action={action}
    />
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  groups: {
    gap: spacing.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  group: {
    gap: spacing.md,
  },
  groupLabel: {
    paddingHorizontal: spacing.sm,
  },
  cards: {
    gap: spacing.sm,
  },
  logo: {
    width: 28,
    height: 28,
  },
  more: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  connect: {
    paddingHorizontal: spacing.md,
    paddingVertical: 5,
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    borderWidth: 1,
  },
});
