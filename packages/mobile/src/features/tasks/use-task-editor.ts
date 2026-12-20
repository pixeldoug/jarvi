import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { errorMessage, getSessionVersion } from '@/api/client';
import type { ConfiguredReminder } from '@/lib/reminders';
import type { Task, UpdateTaskInput } from '@/types/models';
import { useToast } from '@/ui/toast';
import { draftFromTask, remindersChanged, updateInput } from './task-draft';
import { useUpdateTask } from './use-tasks';

/** A refetch can update the list but must not replace the user's current draft. */
export function useTaskEditor(task: Task, reminders: ConfiguredReminder[]) {
  const { t } = useTranslation('tasks');
  const toast = useToast();
  const update = useUpdateTask(task.id);
  const [original, setOriginal] = useState(() => draftFromTask(task, reminders));
  const [draft, setDraft] = useState(original);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<UpdateTaskInput>({});
  const [remindersPending, setRemindersPending] = useState(false);
  const open = useRef(true);
  const [session] = useState(getSessionVersion);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  const input = updateInput(original, draft, pending);
  const reminderChange = remindersPending || remindersChanged(original.reminders, draft.reminders);
  const dirty = Object.keys(input).length > 0 || reminderChange;

  async function save(leave: () => void) {
    if (saving || !dirty || !open.current || session !== getSessionVersion()) return;
    if (!draft.title.trim()) {
      Alert.alert(t('detail.titleRequired'));
      return;
    }
    setSaving(true);
    setPending(input);
    try {
      await update.mutateAsync(input, reminderChange ? draft.reminders : undefined, () => {
        if (!open.current) return;
        setPending({});
        setRemindersPending(reminderChange);
        setOriginal((previous) => ({ ...draft, reminders: previous.reminders }));
      });
      if (open.current && session === getSessionVersion()) {
        setRemindersPending(false);
        setOriginal(draft);
        leave();
      }
    } catch (error) {
      if (session !== getSessionVersion()) return;
      if (open.current) Alert.alert(t('detail.saveFailed'), errorMessage(error));
      else toast({ message: errorMessage(error, t('detail.saveFailed')) });
    } finally {
      if (open.current) setSaving(false);
    }
  }

  return { draft, setDraft, dirty, saving, save, dismiss: () => { open.current = false; } };
}
