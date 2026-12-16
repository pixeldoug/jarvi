/**
 * TaskDatePicker Component - Jarvi Web
 * 
 * Date picker popover for task creation/editing
 * Specific to the tasks context (ControlBar, TaskItem, etc.)
 * Based on Figma node 40000060:5329 and 40000409:8350
 */

import { useRef, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Flag, SunHorizon, Couch, Prohibit, Clock, XCircle, ClockCounterClockwise } from '@phosphor-icons/react';
import { isComposing } from '../../../../lib/keyboard';
import { Calendar } from '../../../ui/Calendar';
import { Button } from '../../../ui/Button';
import { ListItem } from '../../../ui/ListItem';
import { TextInput } from '../../../ui/TextInput';
import { useFormat } from '../../../../i18n';
import {
  generateTimeSlots,
  parseTimeInput,
  sanitizeTimeInput,
  timeInputValue,
} from '../../../../lib/timeSlots';
import styles from './TaskDatePicker.module.css';

export interface TaskDatePickerProps {
  /** Whether the popover is open */
  isOpen: boolean;
  /** Callback when the popover should close */
  onClose: () => void;
  /** Currently selected date */
  selectedDate?: Date;
  /** Callback when a date is selected */
  onDateSelect: (date: Date | null) => void;
  /** Callback when time is selected */
  onTimeSelect?: (time: string | null) => void;
  /** Currently selected time string (e.g., "14:00") */
  selectedTime?: string;
  /** Anchor element reference for positioning */
  anchorRef?: React.RefObject<HTMLElement>;
  /** Additional CSS classes */
  className?: string;
  /** Layout variant: vertical (default) or horizontal (shortcuts left, calendar right) */
  layout?: 'vertical' | 'horizontal';
  /**
   * `task` (default): due-date shortcuts, "Sem Data" and the time picker.
   * `day`: a required past-or-present day (e.g. a note's date) — Hoje / Ontem
   * shortcuts, no "Sem Data", no time.
   */
  mode?: 'task' | 'day';
}

type ShortcutType = 'today' | 'yesterday' | 'tomorrow' | 'nextWeek' | 'noDate';

interface ShortcutItem {
  id: ShortcutType;
  icon: React.ElementType;
  getDate: () => Date | null;
}

const SHORTCUTS: ShortcutItem[] = [
  {
    id: 'today',
    icon: Flag,
    getDate: () => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      return d;
    },
  },
  {
    id: 'tomorrow',
    icon: SunHorizon,
    getDate: () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      return d;
    },
  },
  {
    id: 'nextWeek',
    icon: Couch,
    getDate: () => {
      const d = new Date();
      d.setDate(d.getDate() + 7);
      d.setHours(0, 0, 0, 0);
      return d;
    },
  },
  {
    id: 'noDate',
    icon: Prohibit,
    getDate: () => null,
  },
];

const DAY_SHORTCUTS: ShortcutItem[] = [
  SHORTCUTS[0],
  {
    id: 'yesterday',
    icon: ClockCounterClockwise,
    getDate: () => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      d.setHours(0, 0, 0, 0);
      return d;
    },
  },
];

export function TaskDatePicker({
  isOpen,
  onClose,
  selectedDate,
  onDateSelect,
  onTimeSelect,
  selectedTime,
  anchorRef,
  className = '',
  layout = 'vertical',
  mode = 'task',
}: TaskDatePickerProps) {
  const { t } = useTranslation('dates');
  const { locale, formatDate, formatTime } = useFormat();
  const isDayMode = mode === 'day';
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [manualTime, setManualTime] = useState(() => timeInputValue(selectedTime));
  
  // Generate time slots
  const timeSlots = useMemo(() => generateTimeSlots(), []);

  // Lógica de posicionamento simples e robusta
  useEffect(() => {
    if (!isOpen || !anchorRef?.current) {
      setPosition(null);
      return;
    }

    const updatePosition = () => {
      if (!anchorRef?.current) return;

      const rect = anchorRef.current.getBoundingClientRect();
      const popoverWidth = layout === 'horizontal' ? 488 : 288;
      const popoverHeight = popoverRef.current?.offsetHeight || (layout === 'horizontal' ? 300 : 480);
      const gap = 8;
      const margin = 16;

      // Calcular posição acima do chip
      let top = rect.top - popoverHeight - gap;
      let left = rect.left;

      // Se não cabe acima, posicionar abaixo
      if (top < margin) {
        top = rect.bottom + gap;
      }

      // Ajustar horizontalmente se sair da tela
      if (left + popoverWidth > window.innerWidth - margin) {
        left = window.innerWidth - popoverWidth - margin;
      }
      if (left < margin) {
        left = margin;
      }

      // Garantir que não saia da tela verticalmente
      top = Math.max(margin, Math.min(top, window.innerHeight - popoverHeight - margin));

      setPosition({ top, left });
    };

    // Calcular imediatamente
    updatePosition();

    // Recalcular quando o popover tiver altura real
    const timeoutId = setTimeout(updatePosition, 10);

    // Recalcular em resize e scroll
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);

    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, anchorRef, layout]);

  // Handle click outside
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        anchorRef?.current &&
        !anchorRef.current.contains(e.target as Node)
      ) {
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
  }, [isOpen, onClose, anchorRef]);

  // Format the header title based on selected date and time
  const headerTitle = useMemo(() => {
    // Se não há data selecionada, mostrar "Selecionar data"
    if (!selectedDate) {
      return t('datePicker.selectDate');
    }
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    const selected = new Date(selectedDate);
    selected.setHours(0, 0, 0, 0);
    
    // Com horário: "Hoje 14:00" / "25 Jul 14:00" (en "Today, 2:00 PM")
    const withTime = (day: string) =>
      selectedTime
        ? t('datePicker.titleWithTime', { day, time: formatTime(selectedTime) || selectedTime })
        : day;

    if (selected.getTime() === today.getTime()) {
      return withTime(t('datePicker.shortcuts.today'));
    }

    if (selected.getTime() === tomorrow.getTime()) {
      return withTime(t('datePicker.shortcuts.tomorrow'));
    }

    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    if (isDayMode && selected.getTime() === yesterday.getTime()) {
      return t('datePicker.shortcuts.yesterday');
    }

    // Para outras datas: "25 Jul" (en "Jul 25")
    return withTime(formatDate(selectedDate, 'dayMonth'));
  }, [selectedDate, selectedTime, isDayMode, t, formatDate, formatTime]);

  // Check which shortcut is currently active
  const getActiveShortcut = (): ShortcutType | null => {
    // Se não há data selecionada, "Sem Data" está ativo
    if (!selectedDate) return isDayMode ? null : 'noDate';
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const selected = new Date(selectedDate);
    selected.setHours(0, 0, 0, 0);
    
    if (selected.getTime() === today.getTime()) return 'today';

    if (isDayMode) {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      return selected.getTime() === yesterday.getTime() ? 'yesterday' : null;
    }
    
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (selected.getTime() === tomorrow.getTime()) return 'tomorrow';
    
    const nextWeek = new Date(today);
    nextWeek.setDate(nextWeek.getDate() + 7);
    if (selected.getTime() === nextWeek.getTime()) return 'nextWeek';
    
    return null;
  };

  const activeShortcut = getActiveShortcut();

  const handleShortcutClick = (shortcut: ShortcutItem) => {
    const date = shortcut.getDate();
    onDateSelect(date);
    // Não fechar o popover - apenas resetar a data quando "Sem Data" é selecionado
    // O popover só fecha ao clicar fora
  };

  const handleCalendarSelect = (date: Date) => {
    onDateSelect(date);
  };

  const handleTimeButtonClick = () => {
    setShowTimePicker(prev => !prev);
  };

  const handleTimeSlotClick = (time: string) => {
    onTimeSelect?.(time);
    setShowTimePicker(false);
  };

  const handleManualTimeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setManualTime(sanitizeTimeInput(e.target.value, locale));
  };

  const handleManualTimeBlur = () => {
    const parsed = parseTimeInput(manualTime);
    if (parsed) {
      onTimeSelect?.(parsed);
    }
  };

  const handleManualTimeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      handleManualTimeBlur();
      setShowTimePicker(false);
    } else if (e.key === 'Escape') {
      setShowTimePicker(false);
    }
  };

  const handleClearTime = () => {
    setManualTime('');
    onTimeSelect?.(null);
  };

  // Update manual time when selectedTime changes
  useEffect(() => {
    setManualTime(timeInputValue(selectedTime, locale));
  }, [selectedTime, locale]);

  // Scroll selected time into view when time picker opens.
  // If no time is selected yet, default the initial viewport to 09:00.
  useEffect(() => {
    if (!showTimePicker) return;

    const initialTime = selectedTime || '09:00';

    const selectedTimeItem = popoverRef.current?.querySelector(
      `[data-time-value="${initialTime}"]`
    ) as HTMLButtonElement | null;

    selectedTimeItem?.scrollIntoView({
      block: selectedTime ? 'center' : 'start',
      behavior: 'auto',
    });
  }, [showTimePicker, selectedTime]);

  // Close time picker when main popover closes
  useEffect(() => {
    if (!isOpen) {
      setShowTimePicker(false);
    }
  }, [isOpen]);

  if (!isOpen || !position) return null;

  const popoverClasses = [
    styles.popover,
    layout === 'horizontal' ? styles.horizontal : '',
    className,
  ].filter(Boolean).join(' ');

  const shortcuts = (
    <div className={styles.shortcuts}>
      {(isDayMode ? DAY_SHORTCUTS : SHORTCUTS).map((shortcut) => {
        const isActive = shortcut.id === activeShortcut;
        return (
          <ListItem
            key={shortcut.id}
            label={t(`datePicker.shortcuts.${shortcut.id}`)}
            icon={shortcut.icon}
            onClick={() => handleShortcutClick(shortcut)}
            buttonProps={{
              role: 'option',
              'aria-selected': isActive,
            }}
          />
        );
      })}
    </div>
  );

  const footer = isDayMode ? null : (
    <div className={styles.footer}>
      <Button
        variant="secondary"
        size="small"
        icon={Clock}
        iconPosition="left"
        onClick={handleTimeButtonClick}
        className={styles.footerButton}
        active={showTimePicker}
      >
        {selectedTime
          ? t('datePicker.timeButton', { time: formatTime(selectedTime) || selectedTime })
          : t('datePicker.setTime')}
      </Button>
    </div>
  );

  const timePicker = !isDayMode && showTimePicker && (
    <div className={styles.timePickerDropdown}>
      <div className={styles.timePickerContent}>
        <div className={styles.timePickerHeader}>
          <span className={styles.timePickerTitle}>{t('timePicker.title')}</span>
        </div>
        <div className={styles.timePickerList}>
          {timeSlots.map((time) => {
            const isActive = time === selectedTime;
            return (
              <ListItem
                key={time}
                label={formatTime(time)}
                onClick={() => handleTimeSlotClick(time)}
                buttonProps={{
                  role: 'option',
                  'aria-selected': isActive,
                  'data-time-value': time,
                }}
              />
            );
          })}
        </div>
      </div>
      <div className={styles.timePickerFooter}>
        <TextInput
          label={t('timePicker.title')}
          placeholder={t('timePicker.placeholder')}
          value={manualTime}
          onChange={(e) => handleManualTimeChange(e)}
          onBlur={handleManualTimeBlur}
          onKeyDown={handleManualTimeKeyDown}
          showLabel={false}
          actionIcon={(selectedTime || manualTime) ? XCircle : undefined}
          onActionClick={handleClearTime}
          actionAriaLabel={t('timePicker.remove')}
          className={styles.timePickerInput}
        />
      </div>
    </div>
  );

  // Renderizar usando Portal diretamente no body
  return createPortal(
    <>
      {/* Backdrop */}
      <div className={styles.backdrop} onClick={onClose} />

      {/* Popover */}
      <div
        ref={popoverRef}
        className={popoverClasses}
        data-theme="dark"
        style={{
          position: 'fixed',
          top: `${position.top}px`,
          left: `${position.left}px`,
          zIndex: 1200,
        }}
      >
        {layout === 'horizontal' ? (
          <>
            {/* Left column: header + shortcuts + time button */}
            <div className={styles.leftColumn}>
              <div className={styles.header}>
                <span className={styles.headerTitle}>{headerTitle}</span>
              </div>
              <hr className={styles.divider} />
              {shortcuts}
              {footer && <hr className={styles.divider} />}
              {footer}
              {timePicker}
            </div>

            {/* Right column: calendar */}
            <div className={styles.rightColumn}>
              <div className={styles.calendarSection} data-theme="dark">
                <Calendar
                  selectedDate={selectedDate}
                  onDateSelect={handleCalendarSelect}
                  showOutsideDays={true}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Vertical layout (original) */}
            <div className={styles.header}>
              <span className={styles.headerTitle}>{headerTitle}</span>
            </div>
            <hr className={styles.divider} />
            <div className={styles.calendarSection} data-theme="dark">
              <Calendar
                selectedDate={selectedDate}
                onDateSelect={handleCalendarSelect}
                showOutsideDays={true}
              />
            </div>
            <hr className={styles.divider} />
            {shortcuts}
            {footer && <hr className={styles.divider} />}
            {footer}
            {timePicker}
          </>
        )}
      </div>
    </>,
    document.body
  );
}

