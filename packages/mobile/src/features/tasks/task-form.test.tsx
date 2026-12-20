import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { categoriesApi, googleCalendarApi } from '@/api/endpoints';
import { emptyDraft } from './task-draft';
import { TaskForm } from './task-form';

jest.mock('@/auth/auth-provider', () => ({ useAuth: () => ({ user: { id: 'ana' } }) }));
jest.mock('@/api/endpoints', () => ({ categoriesApi: { create: jest.fn() }, googleCalendarApi: { status: jest.fn() } }));
jest.mock('@/api/client', () => ({ errorMessage: jest.fn() }));
jest.mock('./use-tasks', () => ({ queryKeys: { categories: ['categories'] }, useCategoryNames: () => [] }));
jest.mock('./reminders-editor', () => ({ RemindersEditor: () => null }));
jest.mock('@/ui/toast', () => ({ useToast: () => jest.fn() }));
jest.mock('@/ui/date-time-field', () => ({ DateTimeField: () => null }));
jest.mock('@/theme/theme-provider', () => ({
  useTheme: () => ({ colors: jest.requireActual('@/theme/tokens').colorSchemes.light }),
}));
jest.mock('@/ui/icons', () => ({
  CalendarBlankIcon: () => null, ClockIcon: () => null, FireSimpleIcon: () => null, HashIcon: () => null,
  RepeatIcon: () => null, CaretRightIcon: () => null,
}));

const label = 'Sincronizar com Google Calendar';

async function showForm(configured: boolean, taskExportActive: boolean | undefined, errorStatus?: number, saving = false) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const status = { configured, taskExportActive };
  const key = ['calendarTaskPreference', 'ana'];
  if (errorStatus) {
    jest.mocked(googleCalendarApi.status).mockRejectedValue(new Error(String(errorStatus)));
  } else {
    client.setQueryData(key, status);
    jest.mocked(googleCalendarApi.status).mockResolvedValue(status);
  }
  const onChange = jest.fn();
  function Editor() {
    const [draft, setDraft] = useState(() => emptyDraft({ dueDate: '2026-12-16', time: '09:00' }));
    return <TaskForm draft={draft} onChange={(change) => { onChange(change); setDraft(change); }} saving={saving} />;
  }
  await render(
    <QueryClientProvider client={client}>
      <Editor />
    </QueryClientProvider>,
  );
  if (errorStatus) {
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('error'));
    // Query observers notify React on the next tick after the cache changes.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }
  return onChange;
}

it.each([404, 503])('hides the preference when status fails with %i without cached configuration', async status => {
  await showForm(false, false, status);
  expect(screen.queryByText(label)).toBeNull();
});

it('hides the preference on a server without Calendar', async () => {
  await showForm(false, false);
  expect(screen.queryByText(label)).toBeNull();
});

it('hides the preference when a legacy server ignores per-task settings', async () => {
  await showForm(true, undefined);
  expect(screen.queryByText(label)).toBeNull();
});

it('explains a saved preference when no account can export', async () => {
  await showForm(true, false);
  expect(screen.getByText(label)).toBeOnTheScreen();
  expect(screen.getByText(/Esta preferência vale quando/)).toBeOnTheScreen();
});

it('locks the submitted Calendar choice while a save is pending', async () => {
  const change = await showForm(true, true, undefined, true);
  const toggle = screen.getByLabelText(label);
  expect(toggle).toBeChecked();
  expect(toggle).toBeDisabled();
  await fireEvent(toggle, 'valueChange', false);
  expect(change).not.toHaveBeenCalled();
});

it('starts enabled and lets the user opt out with the same label', async () => {
  const change = await showForm(true, true);
  const toggle = screen.getByLabelText(label);
  expect(toggle).toBeChecked();
  expect(screen.queryByText(/Esta preferência vale quando/)).toBeNull();
  await fireEvent(toggle, 'valueChange', false);
  expect(change).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText(label)).not.toBeChecked();
});

it('keeps the latest Calendar choice when a pending category finishes', async () => {
  let finish!: () => void;
  jest.mocked(categoriesApi.create).mockImplementationOnce((name) => new Promise((resolve) => {
    finish = () => resolve({ id: 'one', user_id: 'ana', name, created_at: '', updated_at: '' });
  }));
  await showForm(true, true);
  await fireEvent.press(screen.getByText('Categoria'));
  const field = screen.getByLabelText('Nome da nova categoria');
  await fireEvent.changeText(field, 'Trabalho');
  await fireEvent(field, 'submitEditing');
  expect(categoriesApi.create).toHaveBeenCalledWith('Trabalho');
  await fireEvent(screen.getByLabelText(label), 'valueChange', false);
  expect(screen.getByLabelText(label)).not.toBeChecked();
  await act(async () => { finish(); });
  expect(screen.getByText('Trabalho')).toBeOnTheScreen();
  expect(screen.getByLabelText(label)).not.toBeChecked();
});
