/**
 * Task-creation telemetry — emits one `task_created` PostHog event whenever a
 * live task row is inserted (web form, agent chat, WhatsApp, confirmed email
 * pending, MCP, or a note's next steps). Recurrence copies are NOT tracked:
 * those are system-generated, not a user creating a task.
 *
 * Account ID stays the same across channels and email changes.
 */

import { shouldEmitExternalIntegrations } from '../config/environment';

export type TaskCreatedSource = 'web' | 'agent_web' | 'whatsapp' | 'gmail' | 'outlook' | 'mcp' | 'notes' | 'watch';

export interface TaskCreatedTelemetryInput {
  userId: string;
  email: string;
  source: TaskCreatedSource;
  taskId: string;
  priority?: string | null;
  hasDueDate: boolean;
  hasCategory: boolean;
  isImportant?: boolean;
  hasRecurrence: boolean;
}

export function recordTaskCreated(input: TaskCreatedTelemetryInput): void {
  if (!shouldEmitExternalIntegrations()) return;
  const { captureServer } = require('./posthogService') as typeof import('./posthogService');
  captureServer(input.userId, 'task_created', {
    source: input.source,
    task_id: input.taskId,
    priority: input.priority ?? null,
    has_due_date: input.hasDueDate,
    has_category: input.hasCategory,
    is_important: input.isImportant ?? false,
    has_recurrence: input.hasRecurrence,
  }, input.email);
}

/** Map a pending_tasks.source column onto the analytics `source` property. */
export function pendingSourceToAnalytics(source: string | null): TaskCreatedSource {
  if (source === 'gmail') return 'gmail';
  if (source === 'whatsapp') return 'whatsapp';
  return 'web';
}
