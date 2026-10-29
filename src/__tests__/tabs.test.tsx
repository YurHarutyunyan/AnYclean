// The bottom menu and the Home / Services tabs.
import { router } from 'expo-router';

import Home from '@/app/(tabs)/index';
import TabLayout, { TABS } from '@/app/(tabs)/_layout';
import Services from '@/app/(tabs)/services';
import { api } from '@/lib/api';
import { SERVICES } from '@/lib/services';
import { render } from '@/test/render';
import type { OrderSummary } from '@shared/types';

const mockScreens: { name: string; options: Record<string, unknown> }[] = [];

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => {
  const Tabs = ({ children }: { children: React.ReactNode }) => children;
  Tabs.Screen = function Screen(props: { name: string; options: Record<string, unknown> }) {
    mockScreens.push(props);
    return null;
  };
  return {
    router: { push: jest.fn() },
    Tabs,
    useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: { user: { name: string } }) => unknown) => select({ user: { name: 'Ani' } }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/LanguageToggle', () => ({ LanguageToggle: () => null }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { listOrdersPage: jest.fn(), cleaner: jest.fn() },
}));

const listPage = api.listOrdersPage as jest.Mock;
const cleaner = api.cleaner as jest.Mock;
const order = (id: number, status: string) =>
  ({ id, status, scheduledAt: null, address: `Street ${id}`, total: 10000 }) as unknown as OrderSummary;

beforeEach(() => {
  mockScreens.length = 0;
  (router.push as jest.Mock).mockClear();
  listPage.mockReset().mockResolvedValue({ orders: [], hasMore: false });
  cleaner.mockReset().mockResolvedValue({ cleaner: null });
});

describe('tab layout', () => {
  it('has the four tabs, in order, with translated labels and accessibility labels', async () => {
    await render(<TabLayout />);
    expect(mockScreens.map((s) => s.name)).toEqual(['index', 'services', 'history', 'profile']);
    expect(TABS).toHaveLength(4);
    for (const { name, options } of mockScreens) {
      expect(options.tabBarLabel).toBe(`tabs.${name}`);
      expect(options.tabBarAccessibilityLabel).toBe(`tabs.${name}`);
    }
  });
});

describe('home', () => {
  it('shows the greeting and the Order a cleaning card, and Order opens the order form', async () => {
    const screen = await render(<Home />);
    expect(screen.text()).toContain('home.helloName');
    expect(screen.text()).toContain('services.cleaning.orderTitle');
    expect(screen.text()).toContain('services.cleaning.offer1');
    expect(screen.text()).toContain('home.fromPrice');
    await screen.pressText('services.order');
    expect(router.push).toHaveBeenCalledWith('/order/new');
  });

  it('also has a General cleaning card with its own Order button', async () => {
    const screen = await render(<Home />);
    expect(screen.text()).toContain('services.general.orderTitle');
    expect(screen.text()).toContain('services.general.offer1');
    await screen.pressText('services.order', 1);
    expect(router.push).toHaveBeenCalledWith('/order/new?service=general');
  });

  it('shows a card for an active order and opens it, but not for a past one', async () => {
    listPage.mockResolvedValue({ orders: [order(2, 'assigned'), order(1, 'done')], hasMore: false });
    const screen = await render(<Home />);
    expect(screen.text()).toContain('Street 2');
    expect(screen.text()).not.toContain('Street 1');
    await screen.press('home.current: status.assigned.short');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/order/[id]', params: { id: '2' } });
  });

  it('shows Your jobs only to an approved cleaner', async () => {
    expect((await render(<Home />)).text()).not.toContain('home.yourJobs');
    cleaner.mockResolvedValue({ cleaner: { status: 'approved' } });
    const screen = await render(<Home />);
    expect(screen.text()).toContain('home.yourJobs');
  });
});

describe('services', () => {
  it('lists what the cleaning includes and the add-ons with their info, and Order opens the form', async () => {
    const screen = await render(<Services />);
    expect(screen.text()).toContain('services.cleaning.title');
    expect(screen.text()).toContain('included.dust');
    expect(screen.text()).toContain('included.trash');
    expect(screen.text()).toContain('order.addons.windows');
    expect(screen.text()).not.toContain('order.addonInfo.windows.1');
    await screen.press('order.addonInfoLabel');
    expect(screen.text()).toContain('order.addonInfo.windows.1');
    await screen.pressText('services.order');
    expect(router.push).toHaveBeenCalledWith('/order/new');
  });

  it('says what each service does not include', async () => {
    const screen = await render(<Services />);
    expect(screen.text()).toContain('notIncluded.title');
    for (let n = 1; n <= 6; n++) expect(screen.text()).toContain(`notIncluded.cleaning.${n}`);
    for (let n = 1; n <= 5; n++) expect(screen.text()).toContain(`notIncluded.general.${n}`);
  });

  it('has a General cleaning card with what it adds, a from price with the surcharge, and its own Order button', async () => {
    const screen = await render(<Services />);
    expect(screen.text()).toContain('services.general.title');
    expect(screen.text()).toContain('services.general.plus');
    for (let n = 1; n <= 6; n++) expect(screen.text()).toContain(`order.addonInfo.deep.${n}`);
    expect(SERVICES.find((s) => s.id === 'general')?.fromPrice).toBe(19200); // studio 12 000 + 60%
    await screen.pressText('services.order', 1);
    expect(router.push).toHaveBeenCalledWith('/order/new?service=general');
  });
});
