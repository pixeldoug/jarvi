import { createContext, use, useEffect, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme/theme-provider';
import { elevation, radius, spacing } from '@/theme/tokens';
import { CheckIcon } from './icons';
import { Text } from './text';

const MENU_WIDTH = 250;
const ITEM_HEIGHT = 44;
const SEPARATOR_HEIGHT = 12.5;
const GAP = spacing.sm;
const ICON_SIZE = 22;

export interface MenuItem {
  key: string;
  label: string;
  /** Gets the row's color and the icon size (22pt). */
  icon: (color: string, size: number) => ReactNode;
  onPress: () => void;
  /** Red row (delete). */
  destructive?: boolean;
  /** Shows a check mark at the end (an option that is on). */
  selected?: boolean;
  /** Draws a hairline above the row. */
  separatorBefore?: boolean;
}

/** Where the button that opened the menu sits in the window. */
interface MenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a `ref` on a `View` or `Pressable` holds. */
export type ViewInstance = ComponentRef<typeof View>;

type ShowMenu = (button: RefObject<ViewInstance | null>, items: MenuItem[]) => void;

const MenuContext = createContext<ShowMenu | null>(null);

/**
 * Hosts the dropdown menus of the screens inside it. It must fill the window:
 * a menu is placed with the window position of the button that opened it.
 * The menu is a view over the screens, not a native modal, so a row can open
 * an alert or another screen right away.
 */
export function MenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; items: MenuItem[] } | null>(null);
  const show: ShowMenu = (button, items) =>
    button.current?.measureInWindow((x, y, width, height) => setMenu({ anchor: { x, y, width, height }, items }));

  return (
    <MenuContext value={show}>
      <View style={styles.host}>
        {children}
        {menu ? <Menu anchor={menu.anchor} items={menu.items} onClose={() => setMenu(null)} /> : null}
      </View>
    </MenuContext>
  );
}

/**
 * Opens a menu under a button:
 *
 *   const showMenu = useMenu();
 *   const button = useRef<ViewInstance>(null);
 *   <NavButton ref={button} onPress={() => showMenu(button, items)} … />
 */
export function useMenu(): ShowMenu {
  const show = use(MenuContext);
  if (!show) throw new Error('useMenu must be used within MenuProvider');
  return show;
}

/**
 * In the shape of a native iOS menu: a rounded card under the button, aligned
 * to its right edge (above it when there is no room below). Tapping a row
 * closes the menu, then runs the row's action.
 */
function Menu({ anchor, items, onClose }: { anchor: MenuAnchor; items: MenuItem[]; onClose: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose]);

  const height =
    spacing.sm * 2 + items.length * ITEM_HEIGHT + items.filter((item) => item.separatorBefore).length * SEPARATOR_HEIGHT;
  const below = anchor.y + anchor.height + GAP;
  const fitsBelow = below + height <= window.height - insets.bottom - GAP;
  const position = {
    top: fitsBelow ? below : Math.max(insets.top + GAP, anchor.y - GAP - height),
    right: Math.max(spacing.lg, window.width - (anchor.x + anchor.width)),
  };

  return (
    <Animated.View
      entering={FadeIn.duration(140)}
      exiting={FadeOut.duration(100)}
      style={StyleSheet.absoluteFill}
      accessibilityViewIsModal
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={t('actions.close')}
      />
      <View
        accessibilityRole="menu"
        style={[
          styles.menu,
          position,
          { backgroundColor: colors.surfaceCard, borderColor: colors.separator, boxShadow: elevation.menu },
        ]}
      >
        {items.map((item) => {
          const color = item.destructive ? colors.contentNegative : colors.contentPrimary;
          return (
            <View key={item.key}>
              {item.separatorBefore ? (
                <View style={styles.separator}>
                  <View style={[styles.line, { backgroundColor: colors.separator }]} />
                </View>
              ) : null}
              <Pressable
                accessibilityRole="menuitem"
                accessibilityState={item.selected === undefined ? undefined : { selected: item.selected }}
                onPress={() => {
                  onClose();
                  item.onPress();
                }}
                style={({ pressed }) => [styles.item, pressed && { backgroundColor: colors.surfaceSecondary }]}
              >
                {item.icon(color, ICON_SIZE)}
                <Text variant="menu-item" style={[styles.label, { color }]} numberOfLines={1}>
                  {item.label}
                </Text>
                {item.selected ? <CheckIcon size={18} color={color} weight="bold" /> : null}
              </Pressable>
            </View>
          );
        })}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  menu: {
    position: 'absolute',
    width: MENU_WIDTH,
    paddingVertical: spacing.sm,
    borderRadius: radius.menu,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    height: ITEM_HEIGHT,
    paddingHorizontal: 18,
  },
  label: {
    flex: 1,
  },
  separator: {
    height: SEPARATOR_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  line: {
    height: StyleSheet.hairlineWidth,
  },
});
