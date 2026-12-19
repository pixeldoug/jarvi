import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { googleCalendarApi } from '@/api/endpoints';
import { emptyDraft } from './task-draft';
import { TaskForm } from './task-form';

jest.mock('@/auth/auth-provider', () => ({ useAuth: () => ({ user: { id: 'ana' } }) }));
jest.mock('@/api/endpoints', () => ({ googleCalendarApi: { status: jest.fn() } }));
jest.mock('@/api/client', () => ({ errorMessage: jest.fn() }));
jest.mock('./use-tasks', () => ({ useCategoryNames: () => [] }));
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

async function showForm(configured: boolean, taskExportActive: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const status = { configured, taskExportActive };
  client.setQueryData(['calendarTaskPreference', 'ana'], status);
  jest.mocked(googleCalendarApi.status).mockResolvedValue(status);
  const onChange = jest.fn();
  const draft = emptyDraft({ dueDate: '2026-12-16', time: '09:00' });
  await render(
    <QueryClientProvider client={client}>
      <TaskForm draft={draft} onChange={onChange} />
    </QueryClientProvider>,
  );
  return onChange;
}

it('hides the preference on a server without Calendar', async () => {
  await showForm(false, false);
  expect(screen.queryByText(label)).toBeNull();
});

it('explains a saved preference when no account can export', async () => {
  await showForm(true, false);
  expect(screen.getByText(label)).toBeOnTheScreen();
  expect(screen.getByText(/Esta preferência vale quando/)).toBeOnTheScreen();
});

it('starts enabled and lets the user opt out with the same label', async () => {
  const change = await showForm(true, true);
  const toggle = screen.getByLabelText(label);
  expect(toggle).toBeChecked();
  expect(screen.queryByText(/Esta preferência vale quando/)).toBeNull();
  await fireEvent(toggle, 'valueChange', false);
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ calendarExport: false }));
});
