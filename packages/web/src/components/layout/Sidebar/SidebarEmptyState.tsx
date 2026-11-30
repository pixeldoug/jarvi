/**
 * SidebarEmptyState Component
 *
 * Empty state displayed inside a Sidebar group (Categorias) when
 * there are no items yet.
 *
 * Figma: https://www.figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App?node-id=40001337-180505
 */

import { Ghost } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/Button/Button';
import styles from './SidebarEmptyState.module.css';

export interface SidebarEmptyStateProps {
  description: string;
  buttonLabel: string;
  onButtonClick?: () => void;
}

export function SidebarEmptyState({
  description,
  buttonLabel,
  onButtonClick,
}: SidebarEmptyStateProps) {
  const { t } = useTranslation();
  return (
    <div className={styles.container}>
      <div className={styles.content}>
        <div className={styles.header}>
          <Ghost size={20} weight="regular" />
          <p className={styles.title}>{t('status.emptyYet')}</p>
        </div>
        <p className={styles.description}>{description}</p>
      </div>

      <Button
        variant="secondary"
        size="small"
        fullWidth
        onClick={onButtonClick}
      >
        {buttonLabel}
      </Button>
    </div>
  );
}
