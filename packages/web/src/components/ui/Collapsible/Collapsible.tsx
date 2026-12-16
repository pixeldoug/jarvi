/**
 * Collapsible Component - Jarvi Web
 * 
 * Collapsible section header with toggle, label, and divider
 * Following JarviDS design system from Figma
 */

import { useState, useRef, useEffect, useId, ReactNode } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import styles from './Collapsible.module.css';

export interface CollapsibleProps {
  /** Section label */
  label: string;
  /** Content to show when expanded */
  children: ReactNode;
  /** Initial open state */
  defaultOpen?: boolean;
  /** Controlled open state */
  isOpen?: boolean;
  /** Callback when open state changes */
  onOpenChange?: (isOpen: boolean) => void;
  /** Additional CSS classes */
  className?: string;
  /** Disable toggle interaction (e.g., when section is empty) */
  disabled?: boolean;
  /** Visually mutes the label to indicate the section belongs to a past day */
  isPast?: boolean;
  /** Task count shown as a badge when the section is collapsed */
  count?: number;
}

export function Collapsible({
  label,
  children,
  defaultOpen = true,
  isOpen: controlledIsOpen,
  onOpenChange,
  className = '',
  disabled = false,
  isPast = false,
  count,
}: CollapsibleProps) {
  const { t } = useTranslation('ui');
  const [uncontrolledIsOpen, setUncontrolledIsOpen] = useState(defaultOpen);
  const [isStuck, setIsStuck] = useState(false);
  const contentId = useId();
  const sentinelRef = useRef<HTMLDivElement>(null);
  
  // Support both controlled and uncontrolled modes
  const isControlled = controlledIsOpen !== undefined;
  const isOpen = isControlled ? controlledIsOpen : uncontrolledIsOpen;

  // Detect when header becomes stuck to top
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        // When sentinel is not visible, header is stuck
        setIsStuck(!entry.isIntersecting);
      },
      { threshold: 0 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  const handleToggle = () => {
    const newState = !isOpen;
    
    if (!isControlled) {
      setUncontrolledIsOpen(newState);
    }
    
    onOpenChange?.(newState);
  };

  const collapsibleClasses = [styles.collapsible, className].filter(Boolean).join(' ');
  const iconClasses = [
    styles.toggleIcon,
    !isOpen && styles.toggleIconClosed,
    disabled && styles.toggleIconDisabled,
  ].filter(Boolean).join(' ');
  const buttonClasses = [
    styles.toggleButton,
    disabled && styles.toggleButtonDisabled,
  ].filter(Boolean).join(' ');
  const labelClasses = [
    styles.label,
    disabled && styles.labelDisabled,
    !disabled && isPast && styles.labelPast,
  ].filter(Boolean).join(' ');
  const contentClasses = [
    styles.content,
    isOpen ? styles.contentOpen : styles.contentClosed,
  ].filter(Boolean).join(' ');
  const headerClasses = [
    styles.header,
    isStuck && styles.headerStuck,
  ].filter(Boolean).join(' ');

  return (
    <div className={collapsibleClasses}>
      {/* Sentinel to detect sticky state */}
      <div ref={sentinelRef} className={styles.sentinel} />
      
      {/* Header */}
      <div className={headerClasses}>
        <div className={styles.headerContent}>
          <button
            type="button"
            className={buttonClasses}
            onClick={disabled ? undefined : handleToggle}
            aria-expanded={isOpen}
            aria-controls={contentId}
            aria-label={isOpen ? t('collapsible.collapse', { label }) : t('collapsible.expand', { label })}
            disabled={disabled}
          >
            <span className={iconClasses}>
              <CaretDown weight="bold" />
            </span>
          </button>
          <h3 className={labelClasses}>
            {label}
            {!isOpen && !disabled && count != null && count > 0 && (
              <span className={styles.countInline}> ({count})</span>
            )}
          </h3>
        </div>
        <hr className={styles.divider} />
      </div>

      {/* React 18 forwards inert as a presence attribute with an empty string. */}
      <div id={contentId} className={contentClasses} {...(isOpen ? {} : { inert: '' })}>
        {children}
      </div>
    </div>
  );
}



