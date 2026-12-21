import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PendingTask } from '../../../src/hooks/usePendingTasks';
import { request } from './mailApi';

// Replaces the production hook only in the offline arrivals bundle. The
// normal Tasks page and PendingTaskCard render these synthetic mail reviews.
export function usePendingTasks() {
  const { t } = useTranslation('taskDetails');
  const [pendingTasks, setPendingTasks] = useState<PendingTask[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const items = await request<PendingTask[]>('pending-tasks');
      setPendingTasks(items);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const events = new EventSource('/api/pending-tasks/events');
    events.onmessage = () => { void refresh(); };
    void refresh();
    return () => events.close();
  }, [refresh]);

  const act = useCallback(async (id: string, action: 'confirm' | 'reject' | 'analyze', body: object) => {
    await request('pending-tasks/' + encodeURIComponent(id) + '/' + action, body);
    await refresh();
  }, [refresh]);

  return {
    pendingTasks, isLoading, error: loadFailed ? t('pending.errors.load') : null, refresh,
    confirm: (id: string) => act(id, 'confirm', { confirmed: true }),
    reject: (id: string) => act(id, 'reject', { rejected: true }),
    analyze: (id: string) => act(id, 'analyze', { consent: true, simulateAI: true }),
    update: async () => { throw new Error('Offline mail suggestions cannot be edited'); },
  };
}
