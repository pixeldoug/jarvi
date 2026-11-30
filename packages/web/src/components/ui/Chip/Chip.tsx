/**
 * Chip Component - Jarvi Web
 * 
 * Small badge for displaying metadata like time, date, category
 * Following JarviDS design system from Figma
 */

import { ReactNode } from 'react';
import { X } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import styles from './Chip.module.css';

export interface ChipProps {
  /** Text label to display */
  label: string;
  /** Optional icon to show before label */
  icon?: ReactNode;
  /** Size variant */
  size?: 'small' | 'medium';
  /** Visual style variant */
  chipStyle?: 'outline' | 'filled';
  /** Whether the chip is in active state */
  active?: boolean;
  /** Whether the chip is disabled */
  disabled?: boolean;
  /** Whether the chip is interactive (clickable) */
  interactive?: boolean;
  /** When true, renders only the icon in a square button (width === height), hiding the label */
  iconOnly?: boolean;
  /** Click handler */
  onClick?: () => void;
  /** Optional node after the label (e.g. a disclosure caret) */
  trailing?: ReactNode;
  /** Clear handler - shows X button when defined */
  onClear?: () => void;
  /** Additional CSS classes */
  className?: string;
  'aria-expanded'?: boolean;
  'aria-controls'?: string;
}

export function Chip({
  label,
  icon,
  size = 'small',
  chipStyle = 'outline',
  active = false,
  disabled = false,
  interactive = false,
  iconOnly = false,
  onClick,
  trailing,
  onClear,
  className = '',
  'aria-expanded': ariaExpanded,
  'aria-controls': ariaControls,
}: ChipProps) {
  const { t } = useTranslation('ui');
  const chipClasses = [
    styles.chip,
    size === 'small' ? styles.chipSmall : styles.chipMedium,
    chipStyle === 'filled' && styles.filled,
    interactive && styles.interactive,
    active && styles.active,
    disabled && styles.disabled,
    onClear && styles.hasClear,
    iconOnly && styles.iconOnly,
    className,
  ].filter(Boolean).join(' ');

  const handleClick = () => {
    if (!disabled && onClick) {
      onClick();
    }
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!disabled && onClear) {
      onClear();
    }
  };

  return (
    <div 
      className={chipClasses}
      onClick={interactive ? handleClick : undefined}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive && !disabled ? 0 : undefined}
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : undefined}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
    >
      {icon && <span className={styles.icon}>{icon}</span>}
      {!iconOnly && <span className={styles.label}>{label}</span>}
      {trailing && !iconOnly && (
        <span className={styles.trailing}>{trailing}</span>
      )}
      {onClear && (
        <span 
          className={styles.clearButton}
          onClick={handleClear}
          role="button"
          aria-label={t('chip.clear')}
          tabIndex={0}
        >
          <X size={12} weight="regular" />
        </span>
      )}
    </div>
  );
}

