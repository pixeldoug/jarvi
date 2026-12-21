/**
 * Dropdown Component - Jarvi Web
 * 
 * A flexible, reusable dropdown component that can be positioned
 * relative to any trigger element and accepts any children content.
 * 
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-Web
 * Node: 40000504-20845
 */

import { useCallback, useRef, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './Dropdown.module.css';

export interface DropdownProps {
  /** Whether the dropdown is open */
  isOpen: boolean;
  /** Callback when the dropdown should close */
  onClose: () => void;
  /** Anchor element reference for positioning */
  anchorRef: React.RefObject<HTMLElement | null>;
  /** Dropdown content */
  children: ReactNode;
  /** Optional title in the header */
  title?: string;
  /** Optional button section rendered below content */
  buttonSection?: ReactNode;
  /** Dropdown width (number for px, string for any CSS value) */
  width?: number | string;
  /** Horizontal alignment relative to anchor */
  align?: 'left' | 'right' | 'center';
  /**
   * Vertical position preference.
   * - `auto`: prefers below the anchor, falls back above if there's no room.
   * - `auto-top`: prefers above the anchor (matching the chip pickers —
   *   TaskDatePicker/PriorityPicker/CategoryPicker), falls back below if
   *   there's no room. Combined with the content-resize repositioning
   *   below, this makes the dropdown grow upward as fields are added
   *   instead of drifting past the bottom of the viewport.
   */
  position?: 'top' | 'bottom' | 'auto' | 'auto-top';
  /**
   * Open beside the anchor instead (a submenu): to its right, or to its left
   * when there's no room, top-aligned with it. `align` and `position` are ignored.
   */
  beside?: boolean;
  /** Additional CSS classes */
  className?: string;
  /** Gap between anchor and dropdown */
  gap?: number;
  /** Extra horizontal offset applied after alignment (px) */
  offsetX?: number;
  /** Extra vertical offset applied after position calculation (px) */
  offsetY?: number;
  /** Force dropdown token theme */
  forceTheme?: 'light' | 'dark';
  /** Portal z-index (default 1000; use higher for nested dropdowns) */
  zIndex?: number;
  /**
   * When true, the outside-click handler closes even if the click target is
   * inside a [data-dialog-outside-click-ignore] ancestor. Use this for
   * dropdowns that live inside another overlay (e.g. a Select inside a popover)
   * so that clicking anywhere in the parent overlay still closes the nested one.
   */
  disableOutsideIgnoreCheck?: boolean;
  /** Dismiss before a surrounding dialog/sheet and return focus to the trigger. */
  captureEscape?: boolean;
}

interface Position {
  top: number;
  left: number;
}

export function Dropdown({
  isOpen,
  onClose,
  anchorRef,
  children,
  title,
  buttonSection,
  width = 256,
  align = 'left',
  position = 'auto',
  beside = false,
  className = '',
  gap = 8,
  offsetX = 0,
  offsetY = 0,
  forceTheme,
  zIndex = 1000,
  disableOutsideIgnoreCheck = false,
  captureEscape = false,
}: DropdownProps) {
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [calculatedPosition, setCalculatedPosition] = useState<Position | null>(null);

  const updatePosition = useCallback(() => {
    if (!anchorRef?.current) return;

    const anchorRect = anchorRef.current.getBoundingClientRect();
    const dropdownWidth = typeof width === 'number' ? width : dropdownRef.current?.offsetWidth || 256;
    const dropdownHeight = dropdownRef.current?.offsetHeight || 200;
    const margin = 16;

    // Calculate vertical position
    let top: number;

    if (beside) {
      top = anchorRect.top;
    } else if (position === 'auto-top') {
      // Prefer above the anchor (matching TaskDatePicker/PriorityPicker/
      // CategoryPicker's hand-rolled positioning), falling back below only
      // if there's no room above.
      top = anchorRect.top - dropdownHeight - gap;
      if (top < margin) {
        top = anchorRect.bottom + gap;
      }
    } else {
      const spaceBelow = window.innerHeight - anchorRect.bottom - margin;
      const spaceAbove = anchorRect.top - margin;

      if (position === 'bottom' || (position === 'auto' && spaceBelow >= dropdownHeight)) {
        // Position below
        top = anchorRect.bottom + gap;
      } else if (position === 'top' || (position === 'auto' && spaceAbove >= dropdownHeight)) {
        // Position above
        top = anchorRect.top - dropdownHeight - gap;
      } else {
        // Default to below if neither fits well
        top = anchorRect.bottom + gap;
      }
    }

    // Calculate horizontal position based on alignment
    let left: number;
    if (beside) {
      left = anchorRect.right + gap;
      if (left + dropdownWidth > window.innerWidth - margin) {
        left = anchorRect.left - dropdownWidth - gap;
      }
    } else if (align === 'right') {
      left = anchorRect.right - dropdownWidth;
    } else if (align === 'center') {
      left = anchorRect.left + (anchorRect.width - dropdownWidth) / 2;
    } else {
      left = anchorRect.left;
    }

    left += offsetX;
    top += offsetY;

    // Adjust horizontally if goes off screen
    if (left + dropdownWidth > window.innerWidth - margin) {
      left = window.innerWidth - dropdownWidth - margin;
    }
    if (left < margin) {
      left = margin;
    }

    // Ensure doesn't go off screen vertically
    top = Math.max(margin, Math.min(top, window.innerHeight - dropdownHeight - margin));

    setCalculatedPosition({ top, left });
  }, [anchorRef, width, align, position, beside, gap, offsetX, offsetY]);

  // Calculate dropdown position
  useEffect(() => {
    if (!isOpen || !anchorRef?.current) {
      setCalculatedPosition(null);
      return;
    }

    // Calculate immediately
    updatePosition();

    // Recalculate when dropdown has real dimensions
    const timeoutId = setTimeout(updatePosition, 10);

    // Recalculate on resize and scroll
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);

    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, anchorRef, updatePosition]);

  // Recalculate whenever the dropdown's own content resizes — e.g. a picker
  // revealing extra fields as the user makes a selection — so it grows in
  // whichever direction was already chosen (see `auto-top`) instead of
  // drifting past the viewport edge.
  const hasCalculatedPosition = calculatedPosition !== null;
  useEffect(() => {
    if (!isOpen || !hasCalculatedPosition || typeof ResizeObserver === 'undefined') return;
    const node = dropdownRef.current;
    if (!node) return;

    const observer = new ResizeObserver(() => updatePosition());
    observer.observe(node);

    return () => observer.disconnect();
  }, [isOpen, hasCalculatedPosition, updatePosition]);

  // Handle click outside
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Element;

      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(target) &&
        anchorRef?.current &&
        !anchorRef.current.contains(target)
      ) {
        // Don't close if the click landed inside a nested overlay (another
        // Dropdown, Dialog, etc.) that carries data-dialog-outside-click-ignore —
        // unless the caller explicitly opts out of this check.
        if (!disableOutsideIgnoreCheck && target.closest?.('[data-dialog-outside-click-ignore]')) {
          return;
        }
        onClose();
      }
    };

    // Add slight delay to prevent immediate close
    const timeoutId = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose, anchorRef, disableOutsideIgnoreCheck]);

  // Handle keyboard navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (captureEscape) {
          // A pointer-opened menu may leave focus outside both the trigger
          // and the portal. Consume the key before document bubble listeners.
          e.preventDefault();
          e.stopPropagation();
          anchorRef.current?.focus({ preventScroll: true });
        }
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown, captureEscape);
    return () => document.removeEventListener('keydown', handleKeyDown, captureEscape);
  }, [isOpen, onClose, captureEscape, anchorRef]);

  if (!isOpen || !calculatedPosition) return null;

  const dropdownClasses = [styles.dropdown, className].filter(Boolean).join(' ');
  const dropdownWidth = typeof width === 'number' ? `${width}px` : width;

  return createPortal(
    <>
      {/* Backdrop */}
      <div
        className={styles.backdrop}
        data-dialog-outside-click-ignore="true"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      
      {/* Dropdown */}
      <div
        ref={dropdownRef}
        className={dropdownClasses}
        data-dialog-outside-click-ignore="true"
        data-theme={forceTheme}
        style={{
          position: 'fixed',
          top: `${calculatedPosition.top}px`,
          left: `${calculatedPosition.left}px`,
          width: dropdownWidth,
          zIndex,
        }}
        role="menu"
        aria-orientation="vertical"
      >
        {/* Optional Header */}
        {title && (
          <div className={styles.header}>
            <p className={styles.title}>{title}</p>
          </div>
        )}

        {/* Content */}
        <div className={styles.content}>
          {children}
        </div>

        {/* Optional Button Section */}
        {buttonSection && (
          <div className={styles.buttonSection}>
            {buttonSection}
          </div>
        )}
      </div>
    </>,
    document.body
  );
}
