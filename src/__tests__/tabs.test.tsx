// The bottom menu and the Home / Services tabs.
import { router } from 'expo-router';

import Home from '@/app/(tabs)/index';
import TabLayout, { TABS } from '@/app/(tabs)/_layout';
import Services from '@/app/(tabs)/services';
import { api } from '@/lib/api';
import { SERVICES } from '@/lib/services';
import { render } from '@/test/render';

let mockTabsOptions: { tabBarStyle?: { height: number; paddingBottom: number }; tabBarLabelStyle?: { fontSize: number; lineHeight: number } } = {};
const mockScreens: { name: string; options: Record<string, unknown> }[] = [];

jest.mock('@/lib/introStorage', () => ({ loadIntroSeen: jest.fn().mockResolvedValue(true), saveIntroSeen: jest.fn() }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => {
  const Tabs = ({ children, screenOptions }: { children: React.ReactNode; screenOptions: typeof mockTabsOptions }) => {
    mockTabsOptions = screenOptions;
    return children;
  };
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
  useSafeAreaInsets: () => ({ top: 0, bottom: 20, left: 0, right: 0 }),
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
      // The label shrinks to fit (Armenian "Services" is wider than a tab on a small phone) rather than being cut.
      const label = (options.tabBarLabel as (p: object) => { props: object })({ color: 'red', focused: false, position: 'below-icon', children: '' });
      expect(label.props).toMatchObject({ children: `tabs.${name}`, numberOfLines: 1, adjustsFontSizeToFit: true });
      expect(options.tabBarAccessibilityLabel).toBe(`tabs.${name}`);
    }
  });
});

describe('tab bar size', () => {
  it('fits the 12pt label line and adds the bottom safe-area inset to the height and padding', async () => {
    await render(<TabLayout />);
    const { tabBarStyle, tabBarLabelStyle } = mockTabsOptions;
    expect(tabBarLabelStyle?.fontSize).toBe(12);
    expect(tabBarLabelStyle?.lineHeight).toBeGreaterThanOrEqual(16);
    expect(tabBarStyle?.height).toBe(60 + 20);
    expect(tabBarStyle?.paddingBottom).toBeGreaterThanOrEqual(20);
  });
});

describe('home', () => {
  it('shows the greeting and only the Order a cleaning button, which opens the order form', async () => {
    const screen = await render(<Home />);
    expect(screen.text()).toContain('home.helloName');
    expect(screen.text()).toContain('home.cta');
    expect(screen.text()).not.toContain('services.general.orderTitle');
    expect(screen.text()).not.toContain('home.yourJobs');
    expect(screen.root.container.queryAll((n) => n.props.accessibilityRole === 'button')).toHaveLength(1);
    await screen.press('home.cta');
    expect(router.push).toHaveBeenCalledWith('/order/new');
  });

  it('loads no orders and no cleaner profile', async () => {
    await render(<Home />);
    expect(listPage).not.toHaveBeenCalled();
    expect(cleaner).not.toHaveBeenCalled();
  });
});

describe('services', () => {
  it('lists what the cleaning includes and the add-ons with their info, and Order opens the form', async () => {
    const screen = await render(<Services />);
    expect(screen.text()).toContain('services.cleaning.title');
    // Every description starts closed; the client opens the one she wants.
    expect(screen.text()).not.toContain('included.dust');
    await screen.pressText('order.included', 0);
    expect(screen.text()).toContain('included.dust');
    expect(screen.text()).toContain('included.trash');
    expect(screen.text()).toContain('included.fridge');
    expect(screen.text().split('included.dust').length).toBe(2); // only the Cleaning card lists it
    // The price and the Order button sit above the lists, and the list closes again.
    expect(screen.text().indexOf('services.order')).toBeLessThan(screen.text().indexOf('included.dust'));
    await screen.pressText('order.included', 0);
    expect(screen.text()).not.toContain('included.dust');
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
    expect(screen.text()).not.toContain('notIncluded.cleaning.1');
    await screen.pressText('notIncluded.title', 0);
    await screen.pressText('notIncluded.title', 1);
    for (let n = 1; n <= 6; n++) expect(screen.text()).toContain(`notIncluded.cleaning.${n}`);
    for (let n = 1; n <= 5; n++) expect(screen.text()).toContain(`notIncluded.general.${n}`);
  });

  it('has a General cleaning card with what it adds, a from price with the surcharge, and its own Order button', async () => {
    const screen = await render(<Services />);
    expect(screen.text()).toContain('services.general.title');
    expect(screen.text()).not.toContain('services.general.plus');
    await screen.pressText('order.included', 1);
    expect(screen.text()).toContain('services.general.plus');
    for (let n = 1; n <= 5; n++) expect(screen.text()).toContain(`order.addonInfo.deep.${n}`);
    expect(SERVICES.find((s) => s.id === 'general')?.fromPrice).toBe(16300); // studio 10 200 + 6 200, snapped
    await screen.pressText('services.order', 1);
    expect(router.push).toHaveBeenCalledWith('/order/new?service=general');
  });
});
