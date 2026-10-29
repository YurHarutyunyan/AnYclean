import Home from '@/app/index';
import { ApiError, api } from '@/lib/api';
import { render } from '@/test/render';
import type { OrderSummary } from '@shared/types';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: { user: { name: string } }) => unknown) => select({ user: { name: 'Ani' } }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/Ararat', () => ({ Ararat: () => null }));
jest.mock('@/components/LanguageToggle', () => ({ LanguageToggle: () => null }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), api: { listOrders: jest.fn() } }));

const past = (id: number) =>
  ({ id, status: 'done', scheduledAt: null, address: `Street ${id}`, total: 10000 }) as unknown as OrderSummary;

describe('home', () => {
  it('shows the first past orders and the rest on Show more', async () => {
    (api.listOrders as jest.Mock).mockResolvedValue(Array.from({ length: 12 }, (_, i) => past(i + 1)));
    const screen = await render(<Home />);
    expect(screen.text()).toContain('Street 1 ');
    expect(screen.text()).toContain('Street 5 ');
    expect(screen.text()).not.toContain('Street 6 ');
    expect(screen.text()).toContain('home.showMore');
    await screen.press('home.showMore');
    expect(screen.text()).toContain('Street 10 ');
    expect(screen.text()).not.toContain('home.showMore');
  });

  it('has no Show more button when everything is shown', async () => {
    (api.listOrders as jest.Mock).mockResolvedValue([past(1), past(2)]);
    const screen = await render(<Home />);
    expect(screen.text()).toContain('Street 2');
    expect(screen.text()).not.toContain('home.showMore');
  });

  it('shows a friendly offline state with Try again when the first load has no connection', async () => {
    (api.listOrders as jest.Mock).mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<Home />);
    expect(screen.text()).toContain('states.offlineTitle');
    expect(screen.text()).toContain('errors.network');
    expect(screen.has('common.retry')).toBe(true);
  });
});
