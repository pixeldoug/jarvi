/**
 * Time list popover for custom reminder — matches TaskDatePicker time UI
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { XCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { isComposing } from '../../../../lib/keyboard';
import { Dropdown, ListItem, TextInput } from '../../../ui';
import { useFormat } from '../../../../i18n';
import {
  generateTimeSlots,
  parseTimeInput,
  sanitizeTimeInput,
  timeInputValue,
} from '../../../../lib/timeSlots';
import timePickerStyles from '../TaskDatePicker/TaskDatePicker.module.css';

export interface ReminderCustomTimePickerProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  selectedTime?: string | null;
  onTimeSelect: (time: string) => void;
}

export function ReminderCustomTimePicker({
  isOpen,
  onClose,
  anchorRef,
  selectedTime,
  onTimeSelect,
}: ReminderCustomTimePickerProps) {
  const { t } = useTranslation('dates');
  const { locale, formatTime } = useFormat();
  const listRef = useRef<HTMLDivElement>(null);
  const [manualTime, setManualTime] = useState(() => timeInputValue(selectedTime));
  const timeSlots = useMemo(() => generateTimeSlots(), []);

  useEffect(() => {
    setManualTime(timeInputValue(selectedTime, locale));
  }, [selectedTime, locale]);

  useEffect(() => {
    if (!isOpen) return;

    const initialTime = selectedTime || '09:00';
    const selectedTimeItem = listRef.current?.querySelector(
      `[data-time-value="${initialTime}"]`,
    ) as HTMLButtonElement | null;

    selectedTimeItem?.scrollIntoView({
      block: selectedTime ? 'center' : 'start',
      behavior: 'auto',
    });
  }, [isOpen, selectedTime]);

  const handleManualTimeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setManualTime(sanitizeTimeInput(e.target.value, locale));
  };

  const commitManualTime = () => {
    const formattedTime = parseTimeInput(manualTime);
    if (!formattedTime) return;
    onTimeSelect(formattedTime);
    onClose();
  };

  const handleManualTimeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commitManualTime();
    } else if (e.key === 'Escape') {
      onClose();
    }
  };

  const handleClearTime = () => {
    setManualTime('');
  };

  return (
    <Dropdown
      isOpen={isOpen}
      onClose={onClose}
      anchorRef={anchorRef}
      width={269}
      align="right"
      position="auto-top"
      forceTheme="dark"
      gap={4}
      disableOutsideIgnoreCheck
      zIndex={1100}
      className={timePickerStyles.reminderTimeDropdown}
    >
      <div className={timePickerStyles.reminderTimePicker}>
        <div className={timePickerStyles.timePickerHeader}>
          <span className={timePickerStyles.timePickerTitle}>{t('timePicker.title')}</span>
        </div>
        <div ref={listRef} className={timePickerStyles.timePickerList}>
          {timeSlots.map((time) => (
            <ListItem
              key={time}
              label={formatTime(time)}
              onClick={() => {
                onTimeSelect(time);
                onClose();
              }}
              buttonProps={{
                role: 'option',
                'aria-selected': time === selectedTime,
                'data-time-value': time,
              }}
            />
          ))}
        </div>
        <div className={timePickerStyles.timePickerFooter}>
          <TextInput
            label={t('timePicker.title')}
            placeholder={t('timePicker.placeholder')}
            value={manualTime}
            onChange={handleManualTimeChange}
            onBlur={commitManualTime}
            onKeyDown={handleManualTimeKeyDown}
            showLabel={false}
            actionIcon={manualTime ? XCircle : undefined}
            onActionClick={handleClearTime}
            actionAriaLabel={t('timePicker.clear')}
            className={timePickerStyles.timePickerInput}
          />
        </div>
      </div>
    </Dropdown>
  );
}
