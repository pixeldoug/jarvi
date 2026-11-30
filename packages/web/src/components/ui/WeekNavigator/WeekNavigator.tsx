import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFormat } from '../../../i18n';
import styles from './WeekNavigator.module.css';

export interface WeekNavigatorProps {
  /** ISO date string of the Monday that starts the displayed week */
  weekStart: string;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  /** When true the "Hoje" button is hidden (already on the current week) */
  isCurrentWeek?: boolean;
}

/**
 * Inline week navigator — `< Abril 2026 > [Hoje]` (en `< April 2026 > [Today]`)
 * Designed to sit next to a page title in MainLayout's titleSuffix slot.
 */
export function WeekNavigator({
  weekStart,
  onPrev,
  onNext,
  onToday,
  isCurrentWeek = false,
}: WeekNavigatorProps) {
  const { t } = useTranslation('common');
  const { formatDate } = useFormat();
  const monthLabel = formatDate(new Date(`${weekStart}T00:00:00`), 'monthYear');

  return (
    <div className={styles.root}>
      <div className={styles.monthNav}>
        <button
          type="button"
          className={styles.chevronBtn}
          onClick={onPrev}
          aria-label={t('time.previousWeek')}
        >
          <ChevronLeft size={18} />
        </button>
        <span className={styles.monthLabel}>{monthLabel}</span>
        <button
          type="button"
          className={styles.chevronBtn}
          onClick={onNext}
          aria-label={t('time.nextWeek')}
        >
          <ChevronRight size={18} />
        </button>
      </div>

      {!isCurrentWeek && (
        <button
          type="button"
          className={styles.todayBtn}
          onClick={onToday}
        >
          {t('time.today')}
        </button>
      )}
    </div>
  );
}
