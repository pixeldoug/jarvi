/**
 * SettingsDialog Component - Jarvi Web
 *
 * Two-column settings modal: sidebar navigation + scrollable canvas.
 * Pages: Meu perfil / Pagamentos / Notificações / Memória / Categorias / Tarefas / Aparência
 *
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Node: 40001321-32878
 *
 * Apps is its own page (`/apps`); links here hand off to it via `onGoToApps`.
 */

import { useState, useEffect } from 'react';
import type { ElementType } from 'react';
import {
  X,
  User,
  CreditCard,
  Brain,
  Bell,
  Palette,
  Hash,
  Checks,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Dialog, ListItem } from '../../../ui';
import { i18n } from '../../../../i18n';
import { ProfilePage } from './pages/ProfilePage';
import { PaymentsPage } from './pages/PaymentsPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { MemoryPage } from './pages/MemoryPage';
import { AppearancePage } from './pages/AppearancePage';
import { CategoriesPage } from './pages/CategoriesPage';
import { TasksPage } from './pages/TasksPage';
import styles from './SettingsDialog.module.css';
import type { SettingsProfileOverlay } from './settingsOverlays';

export type { SettingsProfileOverlay } from './settingsOverlays';

// ============================================================================
// TYPES
// ============================================================================

export type SettingsPage =
  | 'profile'
  | 'payments'
  | 'notifications'
  | 'memory'
  | 'categories'
  | 'tasks'
  | 'appearance';

export interface SettingsSidebarItem {
  id: SettingsPage;
  /** Key in the `settings` namespace (`nav.<id>`). Resolve it with `t()` while rendering. */
  labelKey: `nav.${SettingsPage}`;
  /**
   * The label in the current language, read from i18n each time it is
   * accessed (a getter), so existing `item.label` readers stay correct after a
   * language switch as long as they read it while rendering.
   */
  readonly label: string;
  icon?: ElementType;
  iconWeight?: 'thin' | 'light' | 'regular' | 'bold' | 'fill' | 'duotone';
}

// ============================================================================
// SIDEBAR ITEMS
// ============================================================================

function sidebarItem(id: SettingsPage, icon: ElementType): SettingsSidebarItem {
  const labelKey = `nav.${id}` as const;
  return {
    id,
    icon,
    labelKey,
    get label() {
      return i18n.t(labelKey, { ns: 'settings' });
    },
  };
}

export const SIDEBAR_ITEMS: SettingsSidebarItem[] = [
  sidebarItem('profile', User),
  sidebarItem('payments', CreditCard),
  sidebarItem('notifications', Bell),
  sidebarItem('memory', Brain),
  sidebarItem('categories', Hash),
  sidebarItem('tasks', Checks),
  sidebarItem('appearance', Palette),
];

// Pages that render their own full header (title + extras)
export const PAGES_WITH_CUSTOM_HEADER = new Set<SettingsPage>(['categories']);

// ============================================================================
// PAGE CONTENT (shared between desktop dialog and mobile bottom sheet)
// ============================================================================

export function SettingsPageContent({
  page,
  onClose,
  hideHeader = false,
  onOpenProfileOverlay,
  onGoToApps,
}: {
  page: SettingsPage;
  onClose: () => void;
  /**
   * When true, pages that render their own title/header (categories) omit
   * it — used by the mobile bottom sheet, which shows the title in its own
   * sticky header instead.
   */
  hideHeader?: boolean;
  onOpenProfileOverlay?: (overlay: SettingsProfileOverlay) => void;
  onGoToApps?: () => void;
}) {
  switch (page) {
    case 'profile':    return <ProfilePage onOpenProfileOverlay={onOpenProfileOverlay} onGoToApps={onGoToApps} />;
    case 'payments':   return <PaymentsPage onClose={onClose} />;
    case 'notifications': return <NotificationsPage onGoToApps={onGoToApps} />;
    case 'memory':     return <MemoryPage />;
    case 'categories': return <CategoriesPage hideHeader={hideHeader} />;
    case 'tasks':      return <TasksPage />;
    case 'appearance': return <AppearancePage />;
    default:           return null;
  }
}

// ============================================================================
// COMPONENT
// ============================================================================

export interface SettingsDialogProps {
  /** Whether the dialog is open */
  isOpen: boolean;
  /** Callback when the dialog should close */
  onClose: () => void;
  /** Page to show when the dialog opens (defaults to 'profile') */
  initialPage?: SettingsPage;
  onOpenProfileOverlay?: (overlay: SettingsProfileOverlay) => void;
  /** Closes this dialog and opens an app on the Apps page */
  onGoToApps?: (appId: 'whatsapp') => void;
}

export function SettingsDialog({
  isOpen,
  onClose,
  initialPage = 'profile',
  onOpenProfileOverlay,
  onGoToApps,
}: SettingsDialogProps) {
  const { t } = useTranslation(['settings', 'common']);
  const [activePage, setActivePage] = useState<SettingsPage>(initialPage);

  useEffect(() => {
    if (isOpen) setActivePage(initialPage);
  }, [isOpen, initialPage]);

  const activeItem = SIDEBAR_ITEMS.find((item) => item.id === activePage);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      width="xl"
      showCloseButton={false}
      className={styles.dialogContainer}
      contentClassName={styles.dialogContent}
    >
      <div className={styles.wrapper}>
        {/* Close button lives outside the scrollable canvas so it stays fixed */}
        <button
          type="button"
          className={styles.closeButton}
          onClick={onClose}
          aria-label={t('common:actions.close')}
        >
          <X size={20} weight="regular" />
        </button>

        {/* Sidebar */}
        <aside className={styles.sidebar}>
          <h2 className={styles.sidebarTitle}>{t('settings:dialog.title')}</h2>
          <nav className={styles.sidebarNav}>
            {SIDEBAR_ITEMS.map((item) => (
              <ListItem
                key={item.id}
                label={t(item.labelKey, { ns: 'settings' })}
                icon={item.icon}
                iconWeight={item.iconWeight}
                active={activePage === item.id}
                onClick={() => setActivePage(item.id)}
              />
            ))}
          </nav>
        </aside>

        {/* Canvas */}
        <main className={styles.canvas}>
          {!PAGES_WITH_CUSTOM_HEADER.has(activePage) && (
            <h1 className={styles.pageHeader}>{activeItem ? t(activeItem.labelKey, { ns: 'settings' }) : null}</h1>
          )}

          <SettingsPageContent
            page={activePage}
            onClose={onClose}
            onOpenProfileOverlay={onOpenProfileOverlay}
            onGoToApps={onGoToApps ? () => onGoToApps('whatsapp') : undefined}
          />
        </main>
      </div>
    </Dialog>
  );
}

