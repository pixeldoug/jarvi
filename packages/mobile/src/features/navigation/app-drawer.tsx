import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BackHandler,
  Keyboard,
  StyleSheet,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
} from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { useTheme } from '@/theme/theme-provider';
import { elevation, radius } from '@/theme/tokens';

/** Width of the menu in the design; narrower phones keep a strip of the page in view. */
const MENU_WIDTH = 326;
const PAGE_STRIP = 64;
/** How much of the page's content shows through while the menu is open. */
const PAGE_OPACITY = 0.45;
const TIMING = { duration: 280, easing: Easing.out(Easing.cubic) };

interface DrawerContextValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

const DrawerContext = createContext<DrawerContextValue | null>(null);

export function useDrawer(): DrawerContextValue {
  const context = use(DrawerContext);
  if (!context) throw new Error('useDrawer must be used within AppDrawer');
  return context;
}

interface AppDrawerProps {
  /** The side menu, drawn under the page. */
  menu: ReactNode;
  /** The page: it slides right, with rounded corners, to uncover the menu. */
  children: ReactNode;
}

/**
 * Side menu opened by the ☰ button. The page slides to the right over the
 * menu; tapping the page, swiping it back or the Android back button closes it.
 */
export function AppDrawer({ menu, children }: AppDrawerProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const window = useWindowDimensions();
  const menuWidth = Math.min(MENU_WIDTH, window.width - PAGE_STRIP);
  const [isOpen, setIsOpen] = useState(false);
  const progress = useSharedValue(0);

  const open = () => {
    Keyboard.dismiss();
    setIsOpen(true);
    progress.set(withTiming(1, TIMING));
  };
  const close = () => {
    setIsOpen(false);
    progress.set(withTiming(0, TIMING));
  };

  useEffect(() => {
    if (!isOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setIsOpen(false);
      progress.set(withTiming(0, TIMING));
      return true;
    });
    return () => subscription.remove();
  }, [isOpen, progress]);

  // Touches on the page while the menu is open: a tap closes it, a drag to the left pulls the page back.
  const touch = useRef({ x: 0, at: 0 });
  const dragOf = (event: GestureResponderEvent) => event.nativeEvent.pageX - touch.current.x;
  const settle = (event: GestureResponderEvent) => {
    const drag = dragOf(event);
    const tapped = Math.abs(drag) < 8;
    const flicked = drag < -24 && Date.now() - touch.current.at < 250;
    if (tapped || flicked || drag < -menuWidth / 3) close();
    else progress.set(withTiming(1, TIMING));
  };

  const pageStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: progress.get() * menuWidth }],
    borderRadius: progress.get() * radius.screen,
  }));
  const contentStyle = useAnimatedStyle(() => ({ opacity: 1 - progress.get() * (1 - PAGE_OPACITY) }));

  return (
    <DrawerContext value={{ isOpen, open, close }}>
      <View style={[styles.root, { backgroundColor: colors.surfaceGrouped }]}>
        <View
          style={[styles.menu, { width: menuWidth }]}
          accessibilityElementsHidden={!isOpen}
          importantForAccessibility={isOpen ? 'auto' : 'no-hide-descendants'}
          pointerEvents={isOpen ? 'auto' : 'none'}
        >
          {menu}
        </View>
        <Animated.View
          style={[styles.page, { backgroundColor: colors.surfacePrimary, boxShadow: elevation.page }, pageStyle]}
        >
          <Animated.View
            style={[styles.root, contentStyle]}
            accessibilityElementsHidden={isOpen}
            importantForAccessibility={isOpen ? 'no-hide-descendants' : 'auto'}
          >
            {children}
          </Animated.View>
          {isOpen ? (
            <View
              onStartShouldSetResponder={() => true}
              onResponderGrant={(event) => {
                touch.current = { x: event.nativeEvent.pageX, at: Date.now() };
              }}
              onResponderMove={(event) => progress.set(Math.min(1, Math.max(0, 1 + dragOf(event) / menuWidth)))}
              onResponderRelease={settle}
              onResponderTerminate={() => progress.set(withTiming(1, TIMING))}
              style={StyleSheet.absoluteFill}
              accessible
              accessibilityRole="button"
              accessibilityLabel={t('menu.close')}
              accessibilityActions={[{ name: 'activate' }]}
              onAccessibilityAction={close}
            />
          ) : null}
        </Animated.View>
      </View>
    </DrawerContext>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  menu: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
  },
  page: {
    flex: 1,
    overflow: 'hidden',
    borderCurve: 'continuous',
  },
});
