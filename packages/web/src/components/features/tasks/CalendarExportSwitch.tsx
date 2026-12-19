import { useTranslation } from 'react-i18next';
import { Switch } from '../../ui/Switch';
import styles from './CalendarExportSwitch.module.css';

export function CalendarExportSwitch({ checked, onChange }: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const { t } = useTranslation('taskDetails');
  return (
    <label className={styles.row}>
      {t('calendarExport')}
      <Switch checked={checked} onChange={onChange} aria-label={t('calendarExport')} />
    </label>
  );
}
