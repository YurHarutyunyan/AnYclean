// The "no worker found near you" dialog on the order screen: once per order, only while a reserve worker is being sent.
import OrderStatus from '@/app/order/[id]';
import { api } from '@/lib/api';
import { loadNoWorkerSeen, saveNoWorkerSeen } from '@/lib/noWorkerStorage';
import { flush, render } from '@/test/render';
import type { OrderDetail } from '@shared/types';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), setParams: jest.fn(), dismissTo: jest.fn() },
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: '7' }),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/OnTheWay', () => ({ OnTheWay: () => null }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/payments', () => ({ payForOrder: jest.fn() }));
jest.mock('@/lib/push', () => ({ enablePush: jest.fn() }));
jest.mock('@/lib/noWorkerStorage', () => ({ loadNoWorkerSeen: jest.fn(), saveNoWorkerSeen: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  photoUrl: (p: string) => p,
  api: { favourites: jest.fn(async () => []), getOrder: jest.fn() },
}));

const getOrder = (api as unknown as { getOrder: jest.Mock }).getOrder;
const seen = loadNoWorkerSeen as jest.Mock;
const save = saveNoWorkerSeen as jest.Mock;

const order = (over: Partial<OrderDetail> = {}): OrderDetail =>
  ({
    id: 7,
    status: 'searching',
    paymentMethod: 'cash',
    paymentStatus: 'not_required',
    apartmentSize: '2',
    deep: false,
    windows: false,
    total: 20700,
    address: 'Abovyan 1',
    notes: '',
    photos: [],
    events: [],
    scheduledAt: '2026-11-05T10:00:00+04:00',
    cleaner: null,
    repeat: null,
    rating: null,
    ratingComment: null,
    searchingManually: false,
    fromReserve: false,
    ...over,
  }) as unknown as OrderDetail;

const show = async (o: OrderDetail) => {
  getOrder.mockResolvedValue(o);
  const screen = await render(<OrderStatus />);
  await flush();
  return screen;
};

beforeEach(() => {
  jest.clearAllMocks();
  seen.mockResolvedValue(false);
  save.mockResolvedValue(undefined);
});

describe('no worker dialog', () => {
  it('shows while searching with a reserve worker coming, with the line on the screen', async () => {
    const screen = await show(order({ fromReserve: true }));
    expect(screen.text()).toContain('noWorker.title');
    expect(screen.text()).toContain('noWorker.text');
    expect(screen.text()).toContain('status.searching.reserveText');
    expect(seen).toHaveBeenCalledWith(7);
  });

  it('does not show for an ordinary search', async () => {
    const screen = await show(order());
    expect(screen.text()).not.toContain('noWorker.title');
    expect(screen.text()).toContain('status.searching.text');
    expect(seen).not.toHaveBeenCalled();
  });

  it('does not show once the reserve cleaner has the order', async () => {
    const screen = await show(order({ status: 'assigned', fromReserve: true }));
    expect(screen.text()).not.toContain('noWorker.title');
  });

  it('stays closed when this order was already seen', async () => {
    seen.mockResolvedValue(true);
    const screen = await show(order({ fromReserve: true }));
    expect(screen.text()).not.toContain('noWorker.title');
  });

  it('closes on OK and remembers the order', async () => {
    const screen = await show(order({ fromReserve: true }));
    await screen.press('noWorker.ok');
    expect(save).toHaveBeenCalledWith(7);
    expect(screen.text()).not.toContain('noWorker.title');
  });
});
