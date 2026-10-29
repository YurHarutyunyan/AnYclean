import { router } from 'expo-router';

import History from '@/app/(tabs)/history';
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
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), api: { listOrdersPage: jest.fn() } }));

const listPage = api.listOrdersPage as jest.Mock;

/** An order that is over, so it sits in the past list; `id` also numbers its address. */
const past = (id: number) =>
  ({ id, status: 'done', scheduledAt: null, address: `Street ${id}`, total: 10000 }) as unknown as OrderSummary;

/** Newest first, like the server: ids from `from` down to `to`. */
const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => past(from - i));
/** The ids of the orders the list holds (the list renders only the rows on screen, so look at its data). */
const listedIds = (screen: Awaited<ReturnType<typeof render>>) =>
  screen.root.container
    .queryAll((n) => typeof n.props.renderItem === 'function')[0]
    .props.data.map((o: OrderSummary) => o.id);
const ids = (from: number, to: number) => range(from, to).map((o) => o.id);

beforeEach(() => listPage.mockReset());

describe('history', () => {
  it('loads the newest 20 orders and lists them all, with no Show older button when that is everything', async () => {
    listPage.mockResolvedValue({ orders: range(12, 1), hasMore: false });
    const screen = await render(<History />);
    expect(listPage).toHaveBeenCalledWith({ limit: 20 });
    expect(listedIds(screen)).toEqual(ids(12, 1));
    expect(screen.has('history.showOlder')).toBe(false);
    expect(screen.text()).not.toContain('home.showMore');
  });

  it('shows Show older orders while older orders remain, and loads the page before the oldest one shown', async () => {
    listPage
      .mockResolvedValueOnce({ orders: range(40, 21), hasMore: true })
      .mockResolvedValueOnce({ orders: range(21, 11), hasMore: false });
    const screen = await render(<History />);
    expect(listedIds(screen)).toEqual(ids(40, 21));
    expect(screen.has('history.showOlder')).toBe(true);

    await screen.press('history.showOlder');
    expect(listPage).toHaveBeenLastCalledWith({ limit: 20, before: 21 });
    // Order 21 came back in both pages: it is listed once, and the older ones follow it.
    expect(listedIds(screen)).toEqual(ids(40, 11));
    expect(screen.has('history.showOlder')).toBe(false);
  });

  it('keeps the orders loaded so far when the next page fails, and retries that page', async () => {
    listPage
      .mockResolvedValueOnce({ orders: range(40, 21), hasMore: true })
      .mockRejectedValueOnce(new ApiError('network', 0))
      .mockResolvedValueOnce({ orders: range(20, 11), hasMore: false });
    const screen = await render(<History />);
    await screen.press('history.showOlder');
    expect(listedIds(screen)).toEqual(ids(40, 21));
    expect(screen.text()).toContain('states.staleOffline');

    await screen.pressText('common.retry');
    expect(listPage).toHaveBeenLastCalledWith({ limit: 20, before: 21 });
    expect(listedIds(screen)).toEqual(ids(40, 11));
    expect(screen.has('history.showOlder')).toBe(false);
  });

  it('shows an empty state when there are no orders, and Active before Past with cards that open the order', async () => {
    listPage.mockResolvedValueOnce({ orders: [], hasMore: false });
    expect((await render(<History />)).text()).toContain('history.empty');

    const active = { ...past(9), status: 'assigned' } as OrderSummary;
    listPage.mockResolvedValueOnce({ orders: [active, past(8)], hasMore: false });
    const screen = await render(<History />);
    const text = screen.text();
    expect(text.indexOf('history.active')).toBeGreaterThan(-1);
    expect(text.indexOf('history.active')).toBeLessThan(text.indexOf('history.past'));
    await screen.press('home.current: status.assigned.short');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/order/[id]', params: { id: '9' } });
  });

  it('shows a friendly offline state with Try again when the first load has no connection', async () => {
    listPage.mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<History />);
    expect(screen.text()).toContain('states.offlineTitle');
    expect(screen.text()).toContain('errors.network');
    expect(screen.has('common.retry')).toBe(true);
  });
});
