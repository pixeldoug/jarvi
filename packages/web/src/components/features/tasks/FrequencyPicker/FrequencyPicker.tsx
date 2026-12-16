/**
 * FrequencyPicker Component - Jarvi Web
 *
 * Popover for configuring a task's recurrence ("Frequência" chip), opened
 * from ControlBar (task creation) and TaskDetailsSidebar (task editing).
 *
 * Unlike TaskDatePicker/PriorityPicker/CategoryPicker (hand-rolled portal +
 * click-outside), this is built on top of the shared `Dropdown` component —
 * same portal/positioning/click-outside/Esc behavior, but one that already
 * knows how to ignore clicks landing inside a NESTED overlay
 * (`data-dialog-outside-click-ignore`). This picker nests several row
 * triggers plus two more `Dropdown`s (compact calendar / exact time fields),
 * and a hand-rolled outside-click handler would close the whole popover the
 * moment a nested option is clicked. `FilterMenu` nests its submenu
 * `Dropdown` the same way.
 *
 * Layout follows the "Frequência" Dropdown design in Figma
 * (node 40001716:70617): a header, then fields grouped into cards, each
 * field rendered as a row with its label on the left and a ghost trigger
 * button (value + chevron) on the right, rather than a full-width bordered
 * select box.
 */

import { useEffect, useRef, useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  RecurrenceConfig,
  RecurrenceType,
  type CustomRecurrenceConfig,
} from '@jarvi/shared';
import { isComposing } from '../../../../lib/keyboard';
import { Calendar, Dropdown, ListItem, TextInput } from '../../../ui';
import type { SelectOption } from '../../../ui';
import { useFormat } from '../../../../i18n';
import { buildDefaultRecurrenceConfig, getRepeatOptionLabel } from '../../../../lib/recurrence';
import { dateToIsoDateString } from '../../../../lib/reminders';
import {
  generateTimeSlots,
  parseTimeInput,
  sanitizeTimeInput,
  timeInputValue,
} from '../../../../lib/timeSlots';
import styles from './FrequencyPicker.module.css';

export interface FrequencyValue {
  recurrenceType: RecurrenceType;
  recurrenceConfig: RecurrenceConfig | null;
}

export interface FrequencyPickerProps {
  /** Whether the popover is open */
  isOpen: boolean;
  /** Callback when the popover should close */
  onClose: () => void;
  /** Anchor element reference for positioning */
  anchorRef: React.RefObject<HTMLElement | null>;
  /** Current recurrence type + config */
  value: FrequencyValue;
  /** Callback whenever any field changes (applied immediately, no Save button) */
  onChange: (value: FrequencyValue) => void;
  /** Anchor date for defaults (weekday/day-of-month). Falls back to today when absent. */
  baseDate?: Date;
  /** Additional CSS classes */
  className?: string;
}

const REPEAT_TYPES: RecurrenceType[] = ['daily', 'weekly', 'monthly', 'custom'];

const HOURLY_STEPS = Array.from({ length: 8 }, (_, i) => i + 1);

const CUSTOM_FREQUENCIES: CustomRecurrenceConfig['frequency'][] = ['hourly', 'daily', 'weekly', 'monthly'];

const UNTIL_TYPES = ['never', 'onDate'] as const;

/** Weekday rows, Sunday first (indexes match `Date.getDay()`). */
const WEEK_STARTS_ON = 0;

// ============================================================================
// Local subcomponents
// ============================================================================

interface RowTriggerProps {
  isOpen: boolean;
  onClick: () => void;
  value: string;
  triggerRef: React.RefObject<HTMLButtonElement>;
}

function RowTrigger({ isOpen, onClick, value, triggerRef }: RowTriggerProps) {
  return (
    <button
      ref={triggerRef}
      type="button"
      className={[styles.rowTrigger, isOpen && styles.rowTriggerOpen].filter(Boolean).join(' ')}
      onClick={onClick}
    >
      <span className={styles.rowTriggerValue}>{value}</span>
      <span className={[styles.rowTriggerIcon, isOpen && styles.rowTriggerIconOpen].filter(Boolean).join(' ')}>
        <CaretDown size={16} weight="regular" />
      </span>
    </button>
  );
}

interface SelectFieldRowProps {
  label: string;
  value: string;
  options: SelectOption[];
  onSelect: (value: string) => void;
  placeholder?: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

function SelectFieldRow({
  label,
  value,
  options,
  onSelect,
  placeholder,
  isOpen,
  onOpenChange,
}: SelectFieldRowProps) {
  const { t } = useTranslation('dates');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectedOption = options.find((option) => option.value === value);

  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <RowTrigger
        triggerRef={triggerRef}
        isOpen={isOpen}
        onClick={() => onOpenChange(!isOpen)}
        value={selectedOption?.label ?? placeholder ?? t('frequencyPicker.set')}
      />

      <Dropdown
        isOpen={isOpen}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        width={220}
        forceTheme="dark"
        disableOutsideIgnoreCheck
      >
        <div className={styles.options} role="listbox" aria-label={label}>
          {options.map((option) => {
            const isSelected = option.value === value;
            return (
              <ListItem
                key={option.value}
                label={option.label}
                active={isSelected}
                onClick={() => {
                  onSelect(option.value);
                  onOpenChange(false);
                }}
                buttonProps={{ role: 'option', 'aria-selected': isSelected }}
              />
            );
          })}
        </div>
      </Dropdown>
    </div>
  );
}

interface CalendarFieldRowProps {
  label: string;
  triggerLabel: string | null;
  placeholder: string;
  selectedDate?: Date;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (date: Date) => void;
}

function CalendarFieldRow({
  label,
  triggerLabel,
  placeholder,
  selectedDate,
  isOpen,
  onOpenChange,
  onSelect,
}: CalendarFieldRowProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <RowTrigger
        triggerRef={triggerRef}
        isOpen={isOpen}
        onClick={() => onOpenChange(!isOpen)}
        value={triggerLabel || placeholder}
      />

      <Dropdown
        isOpen={isOpen}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        width={280}
        disableOutsideIgnoreCheck
      >
        <Calendar selectedDate={selectedDate} onDateSelect={onSelect} showOutsideDays />
      </Dropdown>
    </div>
  );
}

interface ExactTimeFieldRowProps {
  label: string;
  value?: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (time: string) => void;
}

function ExactTimeFieldRow({ label, value, isOpen, onOpenChange, onSelect }: ExactTimeFieldRowProps) {
  const { t } = useTranslation('dates');
  const { locale, formatTime } = useFormat();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [manualTime, setManualTime] = useState(() => timeInputValue(value));
  const timeSlots = generateTimeSlots();

  useEffect(() => {
    setManualTime(timeInputValue(value, locale));
  }, [value, locale]);

  const handleManualTimeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setManualTime(sanitizeTimeInput(e.target.value, locale));
  };

  const commitManualTime = () => {
    const parsed = parseTimeInput(manualTime);
    if (parsed) {
      onSelect(parsed);
    }
  };

  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <RowTrigger
        triggerRef={triggerRef}
        isOpen={isOpen}
        onClick={() => onOpenChange(!isOpen)}
        value={value ? formatTime(value) || value : t('frequencyPicker.set')}
      />

      <Dropdown
        isOpen={isOpen}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        width={220}
        disableOutsideIgnoreCheck
        buttonSection={(
          <TextInput
            label={t('timePicker.title')}
            placeholder={t('timePicker.placeholder')}
            value={manualTime}
            onChange={handleManualTimeChange}
            onBlur={commitManualTime}
            onKeyDown={(e) => {
              if (isComposing(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                commitManualTime();
                onOpenChange(false);
              }
            }}
            showLabel={false}
          />
        )}
      >
        <div className={styles.timeOptions}>
          {timeSlots.map((time) => (
            <ListItem
              key={time}
              label={formatTime(time)}
              onClick={() => onSelect(time)}
              buttonProps={{ role: 'option', 'aria-selected': time === value }}
            />
          ))}
        </div>
      </Dropdown>
    </div>
  );
}

interface WeekdayDropdownRowProps {
  value: number[];
  onToggle: (day: number) => void;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

function WeekdayDropdownRow({ value, onToggle, isOpen, onOpenChange }: WeekdayDropdownRowProps) {
  const { t } = useTranslation('dates');
  const { weekdayNames } = useFormat();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dayLabels = weekdayNames('short', WEEK_STARTS_ON);

  const triggerLabel = value.length === 0
    ? t('frequencyPicker.set')
    : [...value].sort((a, b) => a - b).map((d) => dayLabels[d]).join(', ');

  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{t('frequencyPicker.fields.weekdays')}</span>
      <RowTrigger
        triggerRef={triggerRef}
        isOpen={isOpen}
        onClick={() => onOpenChange(!isOpen)}
        value={triggerLabel}
      />

      <Dropdown
        isOpen={isOpen}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        width={220}
        forceTheme="dark"
        disableOutsideIgnoreCheck
      >
        <div className={styles.options} role="listbox" aria-label={t('frequencyPicker.fields.weekdays')} aria-multiselectable="true">
          {dayLabels.map((label, day) => {
            const isSelected = value.includes(day);
            const isOnlyOne = value.length <= 1 && isSelected;
            return (
              <ListItem
                key={day}
                label={label}
                active={isSelected}
                disabled={isOnlyOne}
                onClick={() => {
                  if (!isOnlyOne) onToggle(day);
                }}
                buttonProps={{ role: 'option', 'aria-selected': isSelected }}
              />
            );
          })}
        </div>
      </Dropdown>
    </div>
  );
}

// ============================================================================
// Main component
// ============================================================================

export function FrequencyPicker({
  isOpen,
  onClose,
  anchorRef,
  value,
  onChange,
  baseDate,
  className = '',
}: FrequencyPickerProps) {
  const { t } = useTranslation('dates');
  const { formatDate } = useFormat();
  const [openField, setOpenField] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) setOpenField(null);
  }, [isOpen]);

  const effectiveBaseDate = baseDate ?? new Date();
  const { recurrenceType, recurrenceConfig: config } = value;

  const emit = (nextType: RecurrenceType, nextConfig: RecurrenceConfig | null) => {
    onChange({ recurrenceType: nextType, recurrenceConfig: nextConfig });
  };

  const patchConfig = (patch: Partial<RecurrenceConfig>) => {
    if (!config) return;
    emit(recurrenceType, { ...config, ...patch });
  };

  const handleRepeatChange = (nextTypeValue: string) => {
    const nextType = nextTypeValue as RecurrenceType;
    const nextConfig = buildDefaultRecurrenceConfig(nextType, effectiveBaseDate, config?.until);
    emit(nextType, nextConfig);
  };

  const custom = config?.custom;
  const until = config?.until ?? { type: 'never' as const };

  const handleCustomFrequencyChange = (frequencyValue: string) => {
    const frequency = frequencyValue as CustomRecurrenceConfig['frequency'];
    patchConfig({
      custom: {
        frequency,
        interval: custom?.interval || 1,
        daysOfWeek: frequency === 'weekly' ? [effectiveBaseDate.getDay()] : undefined,
        monthDay: frequency === 'monthly' ? effectiveBaseDate.getDate() : undefined,
      },
    });
  };

  const handleCustomIntervalChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!custom) return;
    const n = Math.max(1, parseInt(e.target.value, 10) || 1);
    patchConfig({ custom: { ...custom, interval: n } });
  };

  const handleCustomWeekdayToggle = (day: number) => {
    if (!custom) return;
    const current = custom.daysOfWeek ?? [];
    const isSelected = current.includes(day);
    if (isSelected && current.length <= 1) return; // always keep at least 1 selected
    const next = isSelected ? current.filter((d: number) => d !== day) : [...current, day];
    patchConfig({ custom: { ...custom, daysOfWeek: next } });
  };

  if (!isOpen) return null;

  const repeatOptions: SelectOption[] = REPEAT_TYPES.map((type) => ({
    value: type,
    label: getRepeatOptionLabel(type),
  }));

  const hourlyOptions: SelectOption[] = HOURLY_STEPS.map((count) => ({
    value: String(count),
    label: t('frequencyPicker.hourlyOption', { count }),
  }));

  const customFrequencyOptions: SelectOption[] = CUSTOM_FREQUENCIES.map((frequency) => ({
    value: frequency,
    label: t(`frequencyPicker.customFrequency.${frequency}`),
  }));

  const untilOptions: SelectOption[] = UNTIL_TYPES.map((type) => ({
    value: type,
    label: t(`frequencyPicker.until.${type}`),
  }));

  /** pt "3 Novembro 2026", en "November 3, 2026". */
  const formatUntilDate = (isoDate: string): string =>
    t('frequencyPicker.untilDate', {
      dayMonth: formatDate(isoDate, 'dayLongMonth'),
      year: isoDate.slice(0, 4),
    });

  return (
    <Dropdown
      isOpen={isOpen}
      onClose={onClose}
      anchorRef={anchorRef}
      width={304}
      position="auto-top"
      forceTheme="dark"
      className={className}
    >
      <div className={styles.container}>
        <div className={styles.header}>
          <span className={styles.headerTitle}>{t('frequencyPicker.title')}</span>
        </div>

        <div className={styles.card}>
          <SelectFieldRow
            label={t('frequencyPicker.fields.repeat')}
            value={recurrenceType === 'none' ? '' : recurrenceType}
            options={repeatOptions}
            onSelect={handleRepeatChange}
            isOpen={openField === 'repeat'}
            onOpenChange={(open) => setOpenField(open ? 'repeat' : null)}
          />

          {recurrenceType === 'hourly' && config && (
            <SelectFieldRow
              label={t('frequencyPicker.fields.every')}
              value={String(config.everyHours ?? 1)}
              options={hourlyOptions}
              onSelect={(val) => patchConfig({ everyHours: Number(val) })}
              isOpen={openField === 'everyHours'}
              onOpenChange={(open) => setOpenField(open ? 'everyHours' : null)}
            />
          )}

          {(recurrenceType === 'daily' || recurrenceType === 'weekdays') && config && (
            <ExactTimeFieldRow
              label={t('frequencyPicker.fields.time')}
              value={config.time}
              isOpen={openField === 'timeOfDay'}
              onOpenChange={(open) => setOpenField(open ? 'timeOfDay' : null)}
              onSelect={(time) => {
                patchConfig({ time });
                setOpenField(null);
              }}
            />
          )}

          {recurrenceType === 'weekly' && config && (
            <>
              <WeekdayDropdownRow
                value={config.daysOfWeek ?? []}
                onToggle={(day) => {
                  const current = config.daysOfWeek ?? [];
                  const isSelected = current.includes(day);
                  if (isSelected && current.length <= 1) return;
                  const next = isSelected ? current.filter((d: number) => d !== day) : [...current, day];
                  patchConfig({ daysOfWeek: next });
                }}
                isOpen={openField === 'weekdays'}
                onOpenChange={(open) => setOpenField(open ? 'weekdays' : null)}
              />
              <ExactTimeFieldRow
                label={t('frequencyPicker.fields.time')}
                value={config.time}
                isOpen={openField === 'timeOfDay'}
                onOpenChange={(open) => setOpenField(open ? 'timeOfDay' : null)}
                onSelect={(time) => {
                  patchConfig({ time });
                  setOpenField(null);
                }}
              />
            </>
          )}

          {recurrenceType === 'monthly' && config && (
            <>
              <CalendarFieldRow
                label={t('frequencyPicker.fields.monthDay')}
                triggerLabel={config.monthDay ? t('frequencyPicker.monthDayValue', { day: config.monthDay }) : null}
                placeholder={t('frequencyPicker.setDay')}
                selectedDate={effectiveBaseDate}
                isOpen={openField === 'monthDay'}
                onOpenChange={(open) => setOpenField(open ? 'monthDay' : null)}
                onSelect={(date) => {
                  patchConfig({ monthDay: date.getDate() });
                  setOpenField(null);
                }}
              />
              <ExactTimeFieldRow
                label={t('frequencyPicker.fields.time')}
                value={config.time}
                isOpen={openField === 'exactTime'}
                onOpenChange={(open) => setOpenField(open ? 'exactTime' : null)}
                onSelect={(time) => {
                  patchConfig({ time });
                  setOpenField(null);
                }}
              />
            </>
          )}

          {recurrenceType === 'custom' && config && custom && (
            <>
              <SelectFieldRow
                label={t('frequencyPicker.fields.customFrequency')}
                value={custom.frequency}
                options={customFrequencyOptions}
                onSelect={handleCustomFrequencyChange}
                isOpen={openField === 'customFrequency'}
                onOpenChange={(open) => setOpenField(open ? 'customFrequency' : null)}
              />

              <div className={styles.cardBlock}>
                <div className={styles.intervalRow}>
                  <TextInput
                    type="number"
                    label={t('frequencyPicker.fields.every')}
                    value={String(custom.interval)}
                    onChange={handleCustomIntervalChange}
                    className={styles.intervalInput}
                  />
                  <span className={styles.intervalUnit}>{t(`frequencyPicker.customUnit.${custom.frequency}`)}</span>
                </div>
              </div>

              {custom.frequency === 'weekly' && (
                <WeekdayDropdownRow
                  value={custom.daysOfWeek ?? []}
                  onToggle={handleCustomWeekdayToggle}
                  isOpen={openField === 'customWeekdays'}
                  onOpenChange={(open) => setOpenField(open ? 'customWeekdays' : null)}
                />
              )}

              {custom.frequency === 'monthly' && (
                <CalendarFieldRow
                  label={t('frequencyPicker.fields.monthDay')}
                  triggerLabel={custom.monthDay ? t('frequencyPicker.monthDayValue', { day: custom.monthDay }) : null}
                  placeholder={t('frequencyPicker.setDay')}
                  selectedDate={effectiveBaseDate}
                  isOpen={openField === 'customMonthDay'}
                  onOpenChange={(open) => setOpenField(open ? 'customMonthDay' : null)}
                  onSelect={(date) => {
                    patchConfig({ custom: { ...custom, monthDay: date.getDate() } });
                    setOpenField(null);
                  }}
                />
              )}

              {custom.frequency !== 'hourly' && (
                <ExactTimeFieldRow
                  label={t('frequencyPicker.fields.exactTime')}
                  value={config.time}
                  isOpen={openField === 'customExactTime'}
                  onOpenChange={(open) => setOpenField(open ? 'customExactTime' : null)}
                  onSelect={(time) => {
                    patchConfig({ time });
                    setOpenField(null);
                  }}
                />
              )}
            </>
          )}
        </div>

        <div className={styles.card}>
          <SelectFieldRow
            label={t('frequencyPicker.fields.ends')}
            value={until.type}
            options={untilOptions}
            onSelect={(val) => {
              const type = val as 'never' | 'onDate';
              const nextUntil =
                type === 'never'
                  ? { type: 'never' as const }
                  : { type: 'onDate' as const, date: until.date ?? dateToIsoDateString(new Date()) };
              if (config) {
                patchConfig({ until: nextUntil });
              }
            }}
            isOpen={openField === 'untilType'}
            onOpenChange={(open) => setOpenField(open ? 'untilType' : null)}
          />

          {until.type === 'onDate' && (
            <CalendarFieldRow
              label={t('frequencyPicker.fields.date')}
              triggerLabel={until.date ? formatUntilDate(until.date) : null}
              placeholder={t('frequencyPicker.setDate')}
              selectedDate={until.date ? new Date(`${until.date}T00:00:00`) : effectiveBaseDate}
              isOpen={openField === 'untilDate'}
              onOpenChange={(open) => setOpenField(open ? 'untilDate' : null)}
              onSelect={(date) => {
                patchConfig({ until: { type: 'onDate', date: dateToIsoDateString(date) } });
                setOpenField(null);
              }}
            />
          )}
        </div>
      </div>
    </Dropdown>
  );
}
