// Guest mode: Home and History show the sign-in card to someone who isn't signed in, and the root layout keeps the
// screens that need an account behind the signed-in guard.
import { router } from 'expo-router';

import History from '@/app/(tabs)/history';
import Home from '@/app/(tabs)/index';
import RootLayout from '@/app/_layout';
import { api } from '@/lib/api';
import { render } from '@/test/render';

let mockUser: object | null = null;
const mockOpen: string[] = [];

jest.mock('@/lib/introStorage', () => ({ loadIntroSeen: jest.fn().mockResolvedValue(true), saveIntroSeen: jest.fn() }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => {
  const Stack = ({ children }: { children: React.ReactNode }) => children;
  Stack.Screen = function Screen({ name }: { name: string }) {
    mockOpen.push(name);
    return null;
  };
  Stack.Protected = function Protected({ guard, children }: { guard: boolean; children: React.ReactNode }) {
    return guard ? children : null;
  };
  return {
    router: { push: jest.fn() },
    Stack,
    useFocusEffect: () => {},
    useRouter: () => ({}),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: object) => unknown) =>
    select({ user: mockUser, status: 'ready', offline: false, bootstrap: jest.fn() }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/LanguageToggle', () => ({ LanguageToggle: () => null }));
jest.mock('@/components/CrashScreen', () => ({ CrashScreen: () => null }));
jest.mock('@/components/OfflineBanner', () => ({ OfflineBanner: () => null }));
jest.mock('@/components/OfflineScreen', () => ({ OfflineScreen: () => null }));
jest.mock('@/i18n', () => ({ restoreLanguage: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/errorTracking', () => ({ initErrorTracking: jest.fn(), setErrorTrackingLanguage: jest.fn() }));
jest.mock('@/lib/push', () => ({ enablePush: jest.fn(), useNotificationTaps: jest.fn() }));
jest.mock('@/lib/tracking', () => ({}));
jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));
jest.mock('expo-splash-screen', () => ({ preventAutoHideAsync: () => Promise.resolve(), setOptions: jest.fn(), hide: jest.fn() }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { listOrdersPage: jest.fn(), cleaner: jest.fn() },
}));

const buttons = (screen: Awaited<ReturnType<typeof render>>) =>
  screen.root.container.queryAll((n) => n.props.accessibilityRole === 'button');

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = null;
  mockOpen.length = 0;
});

describe('home', () => {
  it('shows a guest the guest card and only the order button; the card links to sign in', async () => {
    const screen = await render(<Home />);
    expect(screen.text()).toContain('guest.title');
    expect(screen.text()).toContain('home.cta');
    expect(buttons(screen).map((b) => b.props.accessibilityLabel).sort()).toEqual(['guest.action', 'home.cta']);
    await screen.press('guest.action');
    expect(router.push).toHaveBeenCalledWith('/login');
    await screen.press('home.cta');
    expect(router.push).toHaveBeenCalledWith('/order/new');
  });

  it('shows a signed-in user no guest card', async () => {
    mockUser = { id: 1, name: 'Ani' };
    const screen = await render(<Home />);
    expect(screen.text()).not.toContain('guest.title');
    expect(screen.text()).toContain('home.helloName');
  });
});

describe('history', () => {
  it('asks a guest to sign in instead of loading orders', async () => {
    const screen = await render(<History />);
    expect(screen.text()).toContain('guest.historyTitle');
    expect(screen.text()).toContain('guest.historyNote');
    expect(api.listOrdersPage).not.toHaveBeenCalled();
    await screen.press('guest.action');
    expect(router.push).toHaveBeenCalledWith('/login');
  });
});

describe('root layout', () => {
  it('lets a guest into the tabs, the order form and the sign-in screens, but not into an order or the cleaner screens', async () => {
    await render(<RootLayout />);
    expect(mockOpen).toEqual(expect.arrayContaining(['(tabs)', 'order/new', 'order/map', 'login']));
    expect(mockOpen).not.toContain('order/[id]');
    expect(mockOpen).not.toContain('cleaner');
  });

  it('opens the account screens, and closes the sign-in screens, once signed in', async () => {
    mockUser = { id: 1, name: 'Ani' };
    await render(<RootLayout />);
    expect(mockOpen).toEqual(expect.arrayContaining(['(tabs)', 'order/[id]', 'cleaner', 'order/reschedule']));
    expect(mockOpen).not.toContain('login');
  });
});
