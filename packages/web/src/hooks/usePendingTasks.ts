import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { io, Socket } from 'socket.io-client';
import { useAuth } from '../contexts/AuthContext';
import { toast } from '../components/ui/Sonner';
import { i18n } from '../i18n';

export interface PendingTask {
  id: string;
  user_id: string;
  source: string;
  raw_content: string | null;
  transcription: string | null;
  original_whatsapp_content: string | null;
  media_attachments: string | null;
  suggested_title: string;
  suggested_description: string | null;
  suggested_priority: 'low' | 'medium' | 'high' | null;
  suggested_due_date: string | null;
  suggested_time: string | null;
  suggested_category: string | null;
  status: 'awaiting_confirmation' | 'confirmed' | 'rejected' | 'expired';
  whatsapp_message_sid: string | null;
  whatsapp_phone: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  mail?: { canAnalyze: boolean; simulated?: boolean; accountId?: string; ticket?: string; analysisTicket?: string };
}

interface UsePendingTasksResult {
  pendingTasks: PendingTask[];
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  confirm: (id: string) => Promise<void>;
  reject: (id: string) => Promise<void>;
  analyze?: (id: string) => Promise<void>;
  update: (
    id: string,
    updates: Partial<{
      title: string;
      description: string | null;
      priority: 'low' | 'medium' | 'high' | null;
      dueDate: string | null;
      time: string | null;
      category: string | null;
    }>
  ) => Promise<void>;
}

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:3001').replace(/\/api\/?$/, '');
type MailReview = { accountId: string; id: string; title: string; ticket: string; analysisTicket?: string; dueDate?: string | null };

function asPending(review: MailReview, userId: string): PendingTask {
  const now = new Date().toISOString();
  return {
    id: 'mail:' + review.id, user_id: userId, source: 'gmail', raw_content: null,
    transcription: null, original_whatsapp_content: null, media_attachments: null,
    suggested_title: review.title, suggested_description: null, suggested_priority: null,
    suggested_due_date: review.dueDate ?? null, suggested_time: null, suggested_category: null,
    status: 'awaiting_confirmation', whatsapp_message_sid: null, whatsapp_phone: null,
    expires_at: null, created_at: now, updated_at: now,
    mail: { accountId: review.accountId, ticket: review.ticket,
      analysisTicket: review.analysisTicket, canAnalyze: Boolean(review.analysisTicket) },
  };
}

export const usePendingTasks = (): UsePendingTasksResult => {
  const { token, user } = useAuth();
  // Re-renders the host when the language changes, so `error` follows it
  const { t } = useTranslation('taskDetails');
  const [pendingTasks, setPendingTasks] = useState<PendingTask[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const requestNumber = useRef(0);
  const error = loadFailed ? t('pending.errors.load') : null;

  const refresh = useCallback(async () => {
    const current = ++requestNumber.current;
    if (!token) {
      setPendingTasks([]);
      setIsLoading(false);
      return;
    }

    try {
      setIsLoading(true);
      setLoadFailed(false);

      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const [ordinary, gmail] = await Promise.all([
        fetch(`${API_BASE_URL}/api/pending-tasks`, { headers, cache: 'no-store' }),
        fetch(`${API_BASE_URL}/api/mail/gmail/suggestions`, { headers, cache: 'no-store' }),
      ]);
      if (!ordinary.ok || !gmail.ok) throw new Error('Pending suggestions unavailable');
      const [tasks, mail] = await Promise.all([
        ordinary.json() as Promise<PendingTask[]>,
        gmail.json() as Promise<{ suggestions: MailReview[] }>,
      ]);
      if (current === requestNumber.current) {
        setPendingTasks([...mail.suggestions.map(item => asPending(item, user?.id ?? '')), ...tasks]);
      }
    } catch (fetchError) {
      console.error('Error loading pending tasks:', fetchError);
      if (current === requestNumber.current) setLoadFailed(true);
    } finally {
      if (current === requestNumber.current) setIsLoading(false);
    }
  }, [token, user?.id]);

  const act = useCallback(async (path: string, body?: object) => {
    if (!token) throw new Error('No session');
    const response = await fetch(`${API_BASE_URL}/api${path}`, {
      method: 'POST', cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error('Mail suggestion changed');
    return response;
  }, [token]);

  const confirm = useCallback(
    async (id: string) => {
      if (!token) return;
      const selected = pendingTasks.find(task => task.id === id);
      if (selected?.mail?.accountId && selected.mail.ticket) {
        await act(`/mail/gmail/accounts/${encodeURIComponent(selected.mail.accountId)}/tasks`, {
          confirmed: true, ticket: selected.mail.ticket, title: selected.suggested_title,
          ...(selected.suggested_due_date ? { dueDate: selected.suggested_due_date } : {}),
        });
        setPendingTasks(prev => prev.filter(task => task.id !== id));
        toast.success(i18n.t('taskDetails:pending.toast.confirmed'));
        return;
      }

      const response = await fetch(`${API_BASE_URL}/api/pending-tasks/${id}/confirm`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error('Falha ao confirmar tarefa pendente');
      }

      setPendingTasks((prev) => prev.filter((task) => task.id !== id));
      toast.success(i18n.t('taskDetails:pending.toast.confirmed'));
    },
    [token, pendingTasks, act]
  );

  const reject = useCallback(
    async (id: string) => {
      if (!token) return;
      const selected = pendingTasks.find(task => task.id === id);
      if (selected?.mail?.accountId && selected.mail.ticket) {
        await act(`/mail/gmail/accounts/${encodeURIComponent(selected.mail.accountId)}/watch/reject`, {
          ticket: selected.mail.ticket,
        });
        setPendingTasks(prev => prev.filter(task => task.id !== id));
        toast.success(i18n.t('taskDetails:pending.toast.rejected'));
        return;
      }

      const response = await fetch(`${API_BASE_URL}/api/pending-tasks/${id}/reject`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error('Falha ao rejeitar tarefa pendente');
      }

      setPendingTasks((prev) => prev.filter((task) => task.id !== id));
      toast.success(i18n.t('taskDetails:pending.toast.rejected'));
    },
    [token, pendingTasks, act]
  );

  const analyze = useCallback(async (id: string) => {
    const selected = pendingTasks.find(task => task.id === id);
    const mail = selected?.mail;
    if (!mail?.accountId || !mail.analysisTicket || !user?.id) throw new Error('Analysis unavailable');
    // Consent is obtained in the task card for this exact message. The server
    // requires a matching short-lived analysis ticket as well.
    await act(`/mail/gmail/accounts/${encodeURIComponent(mail.accountId)}/analyze`, {
      shareWithOpenAI: true, ticket: mail.analysisTicket,
    });
    await refresh();
  }, [pendingTasks, user?.id, act, refresh]);

  const update = useCallback(
    async (
      id: string,
      updates: Partial<{
        title: string;
        description: string | null;
        priority: 'low' | 'medium' | 'high' | null;
        dueDate: string | null;
        time: string | null;
        category: string | null;
      }>
    ) => {
      if (!token) return;

      const response = await fetch(`${API_BASE_URL}/api/pending-tasks/${id}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(updates),
      });

      if (!response.ok) {
        throw new Error('Falha ao atualizar sugestão de tarefa');
      }

      const updatedTask = (await response.json()) as PendingTask;
      setPendingTasks((prev) => prev.map((task) => (task.id === id ? updatedTask : task)));
    },
    [token]
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Tickets are deliberately short-lived. Refresh them while Tasks is open,
  // including after missed socket messages or a browser sleep/wake cycle.
  useEffect(() => {
    if (!token) return;
    const timer = window.setInterval(() => { void refresh(); }, 4 * 60_000);
    return () => window.clearInterval(timer);
  }, [token, refresh]);

  useEffect(() => {
    if (!token) return;

    const socket: Socket = io(API_BASE_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    socket.on('pending-task:created', (payload: { id: string; source?: string }) => {
      const sourceLabel = payload.source === 'gmail' ? 'Gmail' : 'WhatsApp';
      toast.success(i18n.t('taskDetails:pending.toast.suggested', { source: sourceLabel }));
      void refresh();
    });

    socket.on('pending-task:updated', (payload: { id: string; status: string }) => {
      setPendingTasks((prev) => prev.filter((task) => task.id !== payload.id));
    });
    socket.on('mail:suggestions-changed', () => { void refresh(); });

    socket.on('connect_error', (socketError) => {
      console.error('Pending tasks socket error:', socketError);
    });

    return () => {
      socket.disconnect();
    };
  }, [token, refresh]);

  return {
    pendingTasks,
    isLoading,
    error,
    refresh,
    confirm,
    reject,
    analyze,
    update,
  };
};
