import { createContext, use, useState, type ReactNode } from 'react';

import type { TaskView } from './sections';

interface TaskViewContextValue {
  view: TaskView;
  setView: (view: TaskView) => void;
}

const TaskViewContext = createContext<TaskViewContextValue | null>(null);

/** Which tasks the Tarefas screen shows. Shared so the side menu's categories can set it. */
export function TaskViewProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<TaskView>({ kind: 'all' });
  return <TaskViewContext value={{ view, setView }}>{children}</TaskViewContext>;
}

export function useTaskView(): TaskViewContextValue {
  const context = use(TaskViewContext);
  if (!context) throw new Error('useTaskView must be used within TaskViewProvider');
  return context;
}
