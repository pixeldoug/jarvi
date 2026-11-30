import { Clock, Trash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { Task } from '../../../../contexts/TaskContext';
import { useFormat } from '../../../../i18n';
import { Button, Chip } from '../../../ui';

export function TaskDetailsFooter({
  task,
  onDelete,
}: {
  task: Task;
  onDelete?: () => void;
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
