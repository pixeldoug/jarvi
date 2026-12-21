import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/Button';
import { TextArea } from '../../ui/TextArea';
import { TextInput } from '../../ui/TextInput';
import { useAutoSizeTextarea } from '../../../hooks/useAutoSizeTextarea';
import type { Suggestion } from './mailApi';
import mailStyles from './MailConnectPage.module.css';
import styles from './AppConnectPages.module.css';

export function SuggestionRow({ initial, number, disabled, analysisConsent, onAnalyze, onConfirm, onRemove }: {
  initial: Suggestion;
  number: number;
  disabled: boolean;
  analysisConsent?: { notice: string; action: string };
  onAnalyze: (ticket: string, receive: (items: Suggestion[]) => void) => void;
  onConfirm: (item: Suggestion, saved: () => void) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation(['apps', 'common']);
  const [asking, setAsking] = useState(false);
  const [drafts, setDrafts] = useState<Suggestion[]>();
  const prompt = useRef<HTMLParagraphElement>(null);
  const analysisTicket = initial.analysisTicket;
  useEffect(() => {
    if (asking || drafts) prompt.current?.focus();
  }, [asking, drafts]);

  if (drafts?.length) {
    const dismiss = (ticket: string) => {
      if (drafts.length === 1) onRemove();
      else setDrafts(drafts.filter(draft => draft.ticket !== ticket));
    };
    return (
      <div className={styles.formSection}>
        <p className={styles.tokenValue}>{initial.title}</p>
        <p className={styles.note} tabIndex={-1} ref={prompt}>{t('mail.checkAI')}</p>
        {drafts.map((draft, index) => (
          <TaskEditor key={draft.ticket} initial={draft} disabled={disabled}
            label={t('mail.aiTitle', { number, index: index + 1 })}
            onDiscard={() => dismiss(draft.ticket)}
            onConfirm={edited => onConfirm(edited, () => dismiss(draft.ticket))} />
        ))}
      </div>
    );
  }

  return (
    <div className={styles.formSection}>
      {drafts && <p className={styles.note} role="status" tabIndex={-1} ref={prompt}>{t('mail.noActions')}</p>}
      <TaskEditor initial={initial} label={t('mail.title', { number })} disabled={disabled || asking}
        onConfirm={edited => onConfirm(edited, onRemove)} />
      {analysisTicket && !drafts && (asking ? (
        <div className={styles.formSection}>
          <p ref={prompt} tabIndex={-1} className={styles.tokenValue}>
            {t('mail.selectedSubject', { subject: initial.title })}
          </p>
          <p className={styles.note}>{analysisConsent?.notice ?? t('mail.aiConsent')}</p>
          <div className={styles.actionsRow}>
            <Button variant="secondary" disabled={disabled} onClick={() => setAsking(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button disabled={disabled} onClick={() => {
              setAsking(false);
              onAnalyze(analysisTicket, setDrafts);
            }}>{analysisConsent?.action ?? t('mail.share')}</Button>
          </div>
        </div>
      ) : (
        <div className={styles.actionsRow}>
          <Button variant="ghost" size="small" disabled={disabled} aria-description={initial.title}
            onClick={() => setAsking(true)}>{t('mail.analyze')}</Button>
        </div>
      ))}
    </div>
  );
}

function TaskEditor({ initial, label, disabled, onConfirm, onDiscard }: {
  initial: Suggestion;
  label: string;
  disabled: boolean;
  onConfirm: (item: Suggestion) => void;
  onDiscard?: () => void;
}) {
  const { t } = useTranslation('apps');
  const [title, setTitle] = useState(initial.title);
  const [dueDate, setDueDate] = useState(initial.dueDate ?? '');
  const ref = useAutoSizeTextarea(title);
  const id = useId();
  return (
    <div className={onDiscard ? mailStyles.draft : mailStyles.suggestion}>
      <TextArea id={id} label={label} ref={ref} rows={1} resize="none" maxLength={200}
        className={mailStyles.title} value={title} disabled={disabled}
        onChange={event => setTitle(event.target.value.replace(/[\r\n]+/g, ' '))} />
      {onDiscard && (
        <TextInput type="date" label={t('mail.dueDate')} value={dueDate} disabled={disabled}
          onChange={event => setDueDate(event.target.value)} />
      )}
      <div className={styles.actionsRow}>
        {onDiscard && <Button variant="ghost" disabled={disabled} aria-description={label}
          onClick={onDiscard}>{t('mail.discard')}</Button>}
        <Button variant="secondary" aria-description={label} disabled={disabled || !title.trim()}
          onClick={() => onConfirm({ ticket: initial.ticket, title, ...(onDiscard ? { dueDate: dueDate || null } : {}) })}>
          {t('mail.create')}
        </Button>
      </div>
    </div>
  );
}
