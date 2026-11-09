// "Book again" fills the new order form with the old order, but never over what the client has already typed.
import NewOrder from '@/app/order/new';
import { api } from '@/lib/api';
import { render } from '@/test/render';
import { calculatePrice, formatAMD } from '@shared/pricing';
import type { OrderDetail } from '@shared/types';
import { act } from 'react';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
let mockParams: Record<string, string> = { from: '3' };
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
}));
let mockUser: object | null = { id: 1, name: 'Ani', phone: '+37491123456' };
jest.mock('@/store/authStore', () => {
  const useAuth = (select: (s: { user: object | null }) => unknown) => select({ user: mockUser });
  useAuth.getState = () => ({ user: mockUser });
  return { useAuth };
});
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/TrackMap', () => ({ TrackMap: () => null }));
jest.mock('@/components/PhotoStrip', () => ({ PhotoStrip: () => null }));
jest.mock('@/components/SlotPicker', () => ({ SlotPicker: () => null }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/push', () => ({ enablePush: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { getOrder: jest.fn(), config: jest.fn(async () => ({ cardPayments: false })), createOrder: jest.fn(), favourites: jest.fn(), getCard: jest.fn(async () => ({ card: null })) },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

const previous = {
  address: 'Old street 1',
  apartmentSize: '3',
  deep: true,
  windows: false,
  notes: 'old notes',
  paymentMethod: 'cash',
  location: null,
} as unknown as OrderDetail;

const deferred = () => {
  let resolve: (o: OrderDetail) => void = () => {};
  const promise = new Promise<OrderDetail>((r) => (resolve = r));
  return { promise, resolve };
};

const selectedChips = (screen: Awaited<ReturnType<typeof render>>, label: string) =>
  screen.root.container.queryAll(
    (n) => n.props.accessibilityState?.selected === true && JSON.stringify(n.toJSON()).includes(label),
  ).length;

describe('book again', () => {
  beforeEach(() => {
    mockParams = { from: '3' };
    mocked.favourites.mockResolvedValue([]);
  });

  it('fills an untouched form', async () => {
    mocked.getOrder.mockResolvedValue(previous);
    const screen = await render(<NewOrder />);
    expect(screen.root.container.queryAll((n) => n.props.value === 'Old street 1').length).toBeGreaterThan(0);
    expect(screen.root.container.queryAll((n) => n.props.value === 'old notes').length).toBeGreaterThan(0);
  });

  it('books a general cleaning again when the earlier order was one, and a regular cleaning otherwise', async () => {
    mocked.getOrder.mockResolvedValue(previous);
    const deepScreen = await render(<NewOrder />);
    expect(deepScreen.text()).toContain('order.addons.deep'); // the fixed General cleaning row
    const general = calculatePrice({ size: '3', addons: { deep: true, windows: false }, scheduledAt: null });
    expect(deepScreen.text()).toContain(formatAMD(general.total)); // 3 rooms + about 60%
    expect(deepScreen.has('order.addons.deep')).toBe(false); // no toggle for it

    mocked.getOrder.mockResolvedValue({ ...previous, deep: false });
    const plain = await render(<NewOrder />);
    expect(plain.text()).not.toContain('order.addons.deep');
  });

  it('keeps the service named in the link over the earlier order', async () => {
    mockParams = { from: '3', service: 'general' };
    mocked.getOrder.mockResolvedValue({ ...previous, deep: false });
    const screen = await render(<NewOrder />);
    expect(screen.text()).toContain('order.addons.deep');
  });

  it('keeps what the client typed while the old order was loading', async () => {
    const pending = deferred();
    mocked.getOrder.mockReturnValue(pending.promise);
    const screen = await render(<NewOrder />);
    await screen.type('map.street', 'My own street 5');
    await act(async () => pending.resolve(previous));
    const values = (value: string) => screen.root.container.queryAll((n) => n.props.value === value).length;
    expect(values('My own street 5')).toBeGreaterThan(0);
    expect(values('Old street 1')).toBe(0);
    // ...while the fields she left alone are still filled in.
    expect(values('old notes')).toBeGreaterThan(0);
  });

  it('preselects the cleaner of the earlier order when she is a favourite', async () => {
    mocked.favourites.mockResolvedValue([
      { id: 7, name: 'Anna', rating: 4.8 },
      { id: 8, name: 'Mariam', rating: 4.5 },
    ]);
    mocked.getOrder.mockResolvedValue({ ...previous, cleaner: { id: 8, name: 'Mariam' } });
    const screen = await render(<NewOrder />);
    expect(selectedChips(screen, 'Mariam')).toBeGreaterThan(0);
    expect(selectedChips(screen, 'Anna')).toBe(0);
  });

  it('falls back to any cleaner when the earlier one is no longer a favourite', async () => {
    mocked.favourites.mockResolvedValue([{ id: 7, name: 'Anna', rating: 4.8 }]);
    mocked.getOrder.mockResolvedValue({ ...previous, cleaner: { id: 8, name: 'Mariam' } });
    const screen = await render(<NewOrder />);
    expect(selectedChips(screen, 'favourites.any')).toBeGreaterThan(0);
  });
});
