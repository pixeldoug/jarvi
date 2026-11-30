import { Clock, ClockCounterClockwise, Trash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { Task } from '../../../../contexts/TaskContext';
import { useFormat } from '../../../../i18n';
import { Button, Chip, Tooltip } from '../../../ui';

export function TaskDetailsFooter({
  task,
  onDelete,
  onShowVersions,
}: {
  task: Task;
  onDelete?: () => void;
  /** Opens "Versões anteriores" (passed when the description has any) */
  onShowVersions?: () => void;
}) {
  const { t } = useTranslation('taskDetails');
  const { formatDate } = useFormat();
  return (
    <>
      <Chip
        label={t('footer.createdOn', { date: formatDate(task.created_at, 'dayMonthShortYear') })}
        icon={<Clock size={16} weight="regular" />}
        size="medium"
        chipStyle="filled"
      />
      {onShowVersions && (
        <Tooltip label={t('descriptionVersions.open')} position="top" showDelay={300}>
          <Button
            variant="ghost"
            icon={ClockCounterClockwise}
            iconPosition="icon-only"
            onClick={onShowVersions}
            aria-label={t('descriptionVersions.openAria')}
          />
        </Tooltip>
      )}
      {onDelete && (
        <Button
          variant="ghost"
          icon={Trash}
          iconPosition="icon-only"
          onClick={onDelete}
          aria-label={t('sidebar.deleteTask')}
        />
      )}
    </>
  );
}
