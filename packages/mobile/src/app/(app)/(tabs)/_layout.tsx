import { Tabs } from 'expo-router/js-tabs';

import { AppDrawer } from '@/features/navigation/app-drawer';
import { DrawerMenu } from '@/features/navigation/drawer-menu';
import { PromptBar } from '@/features/navigation/prompt-bar';
import { TaskViewProvider } from '@/features/tasks/task-view-context';
import { useTheme } from '@/theme/theme-provider';
import { MenuProvider } from '@/ui/dropdown-menu';

const hiddenTabBar = () => null;

/**
 * The main screens (Tarefas, Notas, Apps). There is no tab bar: the ☰ button
 * opens the side menu, and the prompt bar floats over the three of them.
 */
export default function MainLayout() {
  const { colors } = useTheme();
  return (
    <TaskViewProvider>
      <AppDrawer menu={<DrawerMenu />}>
        <MenuProvider>
          <Tabs
            tabBar={hiddenTabBar}
            screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.surfacePrimary } }}
          >
            <Tabs.Screen name="index" />
            <Tabs.Screen name="notas" />
            <Tabs.Screen name="apps" />
          </Tabs>
          <PromptBar />
        </MenuProvider>
      </AppDrawer>
    </TaskViewProvider>
  );
}
