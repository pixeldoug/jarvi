import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../contexts/AuthContext';
import { apiClient } from '../../../lib/apiClient';
import { Switch } from '../../ui/Switch';
import styles from './CalendarExportSwitch.module.css';

export function CalendarExportSwitch({ checked, onChange, disabled }: {
  disabled?: boolean;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const { t } = useTranslation('taskDetails');
  const { user } = useAuth();
  const { data, isError } = useQuery({
    queryKey: ['calendarTaskPreference', user?.id],
    queryFn: () => apiClient.get<{ configured: boolean; taskExportActive?: boolean }>('/api/google-calendar/status'),
    enabled: Boolean(user),
    retry: false,
    staleTime: 0,
  });
  if (data?.configured !== true || typeof data.taskExportActive !== 'boolean') return null;
  return (
    <label className={styles.row}>
      <span>
        {t('calendarExport')}
        {(isError || !data.taskExportActive) && <small className={styles.hint}>{t('calendarExportHint')}</small>}
      </span>
      <Switch disabled={disabled} checked={checked} onChange={onChange} aria-label={t('calendarExport')} />
    </label>
  );
}
