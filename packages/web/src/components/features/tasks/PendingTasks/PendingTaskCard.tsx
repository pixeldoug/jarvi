import { useState } from 'react';
import { X, Check } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { PendingTask } from '../../../../hooks/usePendingTasks';
import { useFormat } from '../../../../i18n';
import { Button } from '../../../ui/Button';
import { getCategoryLabel } from '../CategoryPicker/categoryLabels';
import styles from './PendingTaskCard.module.css';
import whatsappIcon from '../../../../assets/icons/whatsapp.svg';
import gmailIcon from '../../../../assets/icons/gmail.svg';

interface PendingTaskCardProps {
  task: PendingTask;
  onConfirm: (id: string) => Promise<void>;
  onReject: (id: string) => Promise<void>;
  onAnalyze?: (id: string) => Promise<void>;
  onUpdate?: (id: string, updates: Record<string, unknown>) => Promise<void>;
  onClick?: (task: PendingTask) => void;
  isActive?: boolean;
}

const getAppSource = (source: string): { name: string; icon: string } | null => {
  if (source === 'gmail') return { name: 'Gmail', icon: gmailIcon };
  if (source === 'outlook') return { name: 'Outlook Mail', icon: '/icons/apps/outlook.svg' };
  if (source === 'whatsapp') return { name: 'WhatsApp', icon: whatsappIcon };
  return null;
};

export const PendingTaskCard: React.FC<PendingTaskCardProps> = ({
  task,
  onConfirm,
  onReject,
  onAnalyze,
  onClick,
  isActive = false,
}) => {
  const { t } = useTranslation(['taskDetails', 'apps']);
  const { formatDate } = useFormat();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [asking, setAsking] = useState(false);

  // pt "3 nov" / en "Nov 3"; empty when there is no (valid) date
  const dateLabel = task.suggested_due_date ? formatDate(task.suggested_due_date, 'dayMonthLower') : '';
  const appSource = getAppSource(task.source);

  const handleConfirm = async () => {
    setIsSubmitting(true);
    try {
      await onConfirm(task.id);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReject = async () => {
    setIsSubmitting(true);
    try {
      await onReject(task.id);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAnalyze = async () => {
    if (!onAnalyze) return;
    setIsSubmitting(true);
    try {
      await onAnalyze(task.id);
      setAsking(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <article
      className={`${styles.card} ${isActive ? styles.cardActive : ''} ${task.mail ? styles.mailCard : ''}`}
      onClick={() => onClick?.(task)}
      style={{ cursor: onClick ? 'pointer' : undefined }}
    >
      {/* Task content row */}
      <div className={styles.row}>
        {/* Left: checkbox + date chip + title */}
        <div className={styles.left}>
          <div className={styles.checkbox} aria-hidden="true" />
          {dateLabel && <span className={styles.dateChip}>{dateLabel}</span>}
          <span className={styles.title} title={task.suggested_title}>
            {task.suggested_title}
          </span>
        </div>

        {/* Right: source chip + category chip */}
        <div className={styles.right}>
          {appSource && (
            <span className={styles.sourceChip}>
              <img src={appSource.icon} alt={appSource.name} className={styles.sourceIcon} />
              <span>{appSource.name}</span>
            </span>
          )}

          {task.suggested_category && (
            <span className={styles.categoryChip}>{getCategoryLabel(task.suggested_category)}</span>
          )}
        </div>
      </div>

      {/* Action buttons — stopPropagation so card onClick isn't triggered */}
      {task.mail ? <div className={styles.mailActions} onClick={(e) => e.stopPropagation()}>
        <Button variant="secondary" size="small" disabled={isSubmitting} onClick={handleReject}>
          {t('pending.mailReject')}
        </Button>
        <Button size="small" disabled={isSubmitting} onClick={handleConfirm}>
          {t('pending.mailAccept')}
        </Button>
      </div> : <div className={styles.actions} onClick={(e) => e.stopPropagation()}>
        <button
          className={styles.actionBtn}
          onClick={handleReject}
          disabled={isSubmitting}
          aria-label={t('pending.rejectTask')}
          title={t('pending.reject')}
          type="button"
        >
          <X size={20} weight="regular" />
        </button>

        <button
          className={`${styles.actionBtn} ${styles.actionBtnConfirm}`}
          onClick={handleConfirm}
          disabled={isSubmitting}
          aria-label={t('pending.confirmTask')}
          title={t('actions.confirm', { ns: 'common' })}
          type="button"
        >
          <Check size={20} weight="regular" />
        </button>
      </div>}
      {task.mail?.canAnalyze && onAnalyze && <div className={styles.mailReview} onClick={e => e.stopPropagation()}>
        {asking ? <>
          <p>{task.mail.simulated ? t('pending.mailConsent') : t('apps:mail.aiConsent')}</p>
          <div className={styles.mailActions}>
            <Button variant="secondary" size="small" disabled={isSubmitting} onClick={() => setAsking(false)}>
              {t('pending.mailCancel')}
            </Button>
            <Button size="small" disabled={isSubmitting} onClick={handleAnalyze}>
              {task.mail.simulated ? t('pending.mailApproveAnalysis') : t('apps:mail.share')}
            </Button>
          </div>
        </> : <Button variant="ghost" size="small" disabled={isSubmitting} onClick={() => setAsking(true)}>
          {t('pending.mailAnalyze')}
        </Button>}
      </div>}
    </article>
  );
};
