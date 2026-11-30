/**
 * TaskCheckbox Component - Jarvi Web
 * 
 * Custom checkbox for tasks following Figma design
 * - 24x24px, rounded-[8px]
 * - Unchecked: border gray, transparent bg
 * - Checked: bg purple, white check icon
 */

import React from 'react';
import { Check } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import styles from './TaskCheckbox.module.css';

export interface TaskCheckboxProps {
  /** Whether the checkbox is checked */
  checked: boolean;
  /** Change handler */
  onChange: () => void;
  /** Accessible label (default: taskDetails:checkbox.toggle) */
  ariaLabel?: string;
  /** Additional CSS classes */
  className?: string;
  /** Size variant */
  size?: 'default' | 'medium' | 'large';
  /** Shown but not toggleable */
  disabled?: boolean;
}

export function TaskCheckbox({
  checked,
  onChange,
  ariaLabel,
  className = '',
  size = 'default',
  disabled = false,
}: TaskCheckboxProps) {
  const { t } = useTranslation('taskDetails');
  const checkboxClasses = [
    styles.checkbox,
    size === 'medium' && styles.medium,
    size === 'large' && styles.large,
    checked && styles.checked,
    className,
  ].filter(Boolean).join(' ');

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) onChange();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (!disabled) onChange();
    }
  };

  return (
    <button
      type="button"
      className={checkboxClasses}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      aria-label={ariaLabel ?? t('checkbox.toggle')}
      aria-checked={checked ? 'true' : 'false'}
      role="checkbox"
      disabled={disabled}
    >
      {checked && (
        <span className={styles.icon}>
          <Check weight="bold" />
        </span>
      )}
    </button>
  );
}


