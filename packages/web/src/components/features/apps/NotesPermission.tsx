import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './AppConnectPages.module.css';

interface NotesPermissionProps {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  hint?: string;
}

export function NotesPermission({ checked, disabled, onChange, hint }: NotesPermissionProps) {
  const { t } = useTranslation('apps');
  const id = useId();

  return (
    <div className={styles.notesPermission}>
      <input
        id={id}
        type="checkbox"
        name="notesApproved"
        autoComplete="off"
        aria-describedby={`${id}-description`}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <div>
        <label htmlFor={id} className={styles.sectionTitle}>{t('ai.notesLabel')}</label>
        <div id={`${id}-description`}>
          <p className={styles.note}>{t('ai.notesDescription')}</p>
          {hint && <p className={styles.note}>{hint}</p>}
        </div>
      </div>
    </div>
  );
}
