import { fireEvent, render, screen } from '@testing-library/react-native';
import { i18n } from '@/i18n';
import { TrialExpiredScreen } from './trial-expired-screen';

let mockScheme: 'light' | 'dark' = 'light';
const mockRefresh = jest.fn(async () => ({ isActive: true }));

jest.mock('./use-subscription', () => ({ useSubscription: () => ({ data: {}, refresh: mockRefresh }) }));
jest.mock('@/auth/use-confirm-delete-account', () => ({
  useConfirmDeleteAccount: () => ({ deleting: false, confirmDelete: jest.fn() }),
}));
jest.mock('@/auth/use-confirm-sign-out', () => ({ useConfirmSignOut: () => jest.fn() }));
jest.mock('@/theme/theme-provider', () => ({
  useTheme: () => ({ colors: jest.requireActual('@/theme/tokens').colorSchemes[mockScheme] }),
}));
jest.mock('react-native-keyboard-controller', () => {
  const rn = jest.requireActual('react-native');
  return { KeyboardAvoidingView: rn.View, KeyboardAwareScrollView: rn.ScrollView };
});

afterEach(() => {
  jest.clearAllMocks();
  void i18n.changeLanguage('pt-BR');
});

it.each(['light', 'dark'] as const)('B and C show refresh and account controls in both languages (%s)', async (scheme) => {
  mockScheme = scheme;
  for (const language of ['pt-BR', 'en-US'] as const) {
    await i18n.changeLanguage(language);
    const t = i18n.getFixedT(language, 'subscription');
    for (const gate of ['afterTrial', 'beforeTrial', 'inactive', 'unavailable'] as const) {
      await render(<TrialExpiredScreen gate={gate} />);
      expect(screen.getByText(t(`offer.${gate}.title`))).toBeTruthy();
      expect(screen.getByText(t(`offer.${gate}.body`))).toBeTruthy();
      expect(screen.getAllByRole('button')).toHaveLength(3);
      expect(screen.queryByText(t('trialExpired.extend'))).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: t('offer.refresh') }));
      await screen.unmount();
    }
  }
  expect(mockRefresh).toHaveBeenCalledTimes(8);
});

