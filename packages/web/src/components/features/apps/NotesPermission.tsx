import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './AppConnectPages.module.css';

interface NotesPermissionProps {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

export function NotesPermission({ checked, disabled, onChange }: NotesPermissionProps) {
  const { t } = useTranslation('apps');
  const id = useId();

  return (
    <label className={styles.notesPermission}>
      <input
        type="checkbox"
        name="notesApproved"
        autoComplete="off"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <span id={`${id}-label`} className={styles.sectionTitle}>{t('ai.notesLabel')}</span>
        <span id={`${id}-description`} className={styles.note}>{t('ai.notesDescription')}</span>
      </span>
    </label>
  );
}
