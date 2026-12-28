import { act, render, screen, fireEvent } from '@testing-library/react-native';
import { Alert } from 'react-native';
import OnboardingScreen from '@/app/onboarding';
import { onboardingApi, subscriptionApi } from '@/api/endpoints';

let mockArm: 'B' | 'C' | undefined;
const mockRefresh = jest.fn();
jest.mock('@/features/subscription/use-subscription', () => ({
  useSubscription: () => ({
    data: { offerVariant: mockArm, offerState: 'current', status: 'trialing', isActive: true },
    refresh: mockRefresh,
  }),
}));

const mockUpdate = jest.fn();
let mockScheme: 'light' | 'dark' = 'light';

beforeEach(() => {
  mockArm = undefined;
  jest.clearAllMocks();
});

jest.mock('@/auth/auth-provider', () => ({
  useAuth: () => ({ updateUser: mockUpdate }),
  useCurrentUser: () => ({ name: 'Ana', hasOffer: !!mockArm }),
}));
jest.mock('@/api/endpoints', () => ({
  subscriptionApi: { cancelTrial: jest.fn(async () => ({})) },
  onboardingApi: {
    recordStep: jest.fn(async () => ({})),
    complete: jest.fn(async () => ({ onboardingCompletedAt: '2026-12-16T11:00:00Z' })),
  },
}));
jest.mock('@/features/tasks/use-tasks', () => ({ queryKeys: { tasks: ['tasks'] } }));
jest.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn() }) }));
jest.mock('@/theme/theme-provider', () => ({
  useTheme: () => ({ colors: jest.requireActual('@/theme/tokens').colorSchemes[mockScheme] }),
}));
jest.mock('@/ui/icons', () => ({ CheckIcon: () => null, PlusIcon: () => null, TrashIcon: () => null }));
jest.mock('react-native-keyboard-controller', () => {
  const rn = jest.requireActual('react-native');
  return { KeyboardAvoidingView: rn.View, KeyboardAwareScrollView: rn.ScrollView };
});

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

it.each(['light', 'dark'] as const)('skips five screens without replacing the name (%s)', async (scheme) => {
  mockScheme = scheme;
  await render(<OnboardingScreen />);
  for (let i = 0; i < 5; i++) await press('Pular');
  expect(jest.mocked(onboardingApi.recordStep).mock.calls).toEqual([
    ['name', 'started'], ['name', 'skipped'], ['tracking', 'skipped'], ['pain', 'skipped'], ['open', 'skipped'],
  ]);
  expect(onboardingApi.complete).toHaveBeenCalledWith(
    expect.objectContaining({
      name: '', firstTasks: [], memorySeedText: '', skippedSteps: ['name', 'tracking', 'pain', 'open', 'first_tasks'],
    }),
  );
  expect(mockUpdate).toHaveBeenCalledWith({ onboardingCompletedAt: '2026-12-16T11:00:00Z' });
});

it('continues with a blank optional answer without reporting a skip', async () => {
  await render(<OnboardingScreen />);
  for (let i = 0; i < 3; i++) await press('Pular');
  await press('Continuar');
  expect(onboardingApi.recordStep).toHaveBeenLastCalledWith('open', 'completed');
  expect(onboardingApi.complete).not.toHaveBeenCalled();
  await press('Pular');
  expect(onboardingApi.complete).toHaveBeenCalledWith(
    expect.objectContaining({ skippedSteps: ['name', 'tracking', 'pain', 'first_tasks'] }),
  );
});

it('goes back to answer a skipped question and saves both task rows', async () => {
  mockScheme = 'light';
  await render(<OnboardingScreen />);
  await press('Pular');
  await press('Voltar');
  await fireEvent.changeText(screen.getByPlaceholderText('Seu nome ou apelido'), 'Beatriz');
  await press('Continuar');
  expect(onboardingApi.recordStep).toHaveBeenLastCalledWith('name', 'completed');
  for (let i = 0; i < 3; i++) await press('Pular');
  await fireEvent.changeText(screen.getByLabelText('Tarefa 1'), 'Comprar leite');
  await press('Adicionar tarefa');
  await fireEvent.changeText(screen.getByLabelText('Tarefa 2'), 'Ligar para Ana');
  await press('Criar minhas tarefas');
  expect(onboardingApi.complete).toHaveBeenLastCalledWith(
    expect.objectContaining({
      name: 'Beatriz',
      firstTasksText: 'Comprar leite\nLigar para Ana',
      skippedSteps: ['tracking', 'pain', 'open'],
    }),
  );
});

it.each(['light', 'dark'] as const)('allows cancellation before onboarding only for C (%s)', async (scheme) => {
  mockScheme = scheme;
  mockArm = 'B';
  await render(<OnboardingScreen />);
  expect(screen.queryByText('Cancelar teste')).toBeNull();
  await screen.unmount();
  mockArm = 'C';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    await render(<OnboardingScreen />);
    await press('Cancelar teste');
    expect(subscriptionApi.cancelTrial).not.toHaveBeenCalled();
    const confirm = alert.mock.calls[0]?.[2]?.find((button) => button.style === 'destructive');
    await act(async () => { confirm?.onPress?.(); });
    expect(subscriptionApi.cancelTrial).toHaveBeenCalledTimes(1);
    expect(onboardingApi.complete).not.toHaveBeenCalled();
  } finally {
    alert.mockRestore();
  }
});
