// The order screen's polling: responses apply in order, own actions don't buzz, a missing order stops the polls.
import OrderStatus from '@/app/order/[id]';
import { ApiError, api } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { render } from '@/test/render';
import type { OrderDetail } from '@shared/types';
import { act } from 'react';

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
const mockOnTheWay = jest.fn((_props: unknown) => null);
jest.mock('@/components/OnTheWay', () => ({ OnTheWay: (props: unknown) => mockOnTheWay(props) }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/payments', () => ({ payForOrder: jest.fn() }));
jest.mock('@/lib/push', () => ({ enablePush: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { getOrder: jest.fn(), cancelOrder: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

const order = (status: OrderDetail['status']): OrderDetail =>
  ({
    id: 7,
    status,
    paymentMethod: 'cash',
    paymentStatus: 'unpaid',
    apartmentSize: '2',
    deep: false,
    windows: false,
    basePrice: 10000,
    deepPrice: 0,
    windowsPrice: 0,
    weekendSurcharge: 0,
    total: 10000,
    address: 'Abovyan 1',
    notes: '',
    photos: [],
    events: [],
    scheduledAt: null,
    cleaner: null,
    repeat: null,
  }) as unknown as OrderDetail;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

const tick = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

describe('order screen', () => {
  it('lets a cancel win over a slower poll that left earlier', async () => {
    let slowPoll: (o: OrderDetail) => void = () => {};
    mocked.getOrder.mockResolvedValueOnce(order('assigned'));
    mocked.cancelOrder.mockResolvedValue(order('cancelled'));
    const screen = await render(<OrderStatus />);
    expect(screen.text()).toContain('status.assigned.title');

    mocked.getOrder.mockImplementationOnce(() => new Promise((resolve) => (slowPoll = resolve)));
    await tick(5000); // a poll leaves and stays in flight
    await screen.pressText('status.cancel');
    await screen.pressText('status.cancelYes');
    expect(screen.text()).toContain('status.cancelled.title');

    await act(async () => slowPoll(order('assigned'))); // the old answer arrives late
    expect(screen.text()).toContain('status.cancelled.title');
    expect(screen.text()).not.toContain('status.assigned.title');
    expect(successFeedback).not.toHaveBeenCalled();
  });

  it('buzzes when a poll finds a new status', async () => {
    mocked.getOrder.mockResolvedValueOnce(order('searching')).mockResolvedValue(order('assigned'));
    await render(<OrderStatus />);
    await tick(5000);
    expect(successFeedback).toHaveBeenCalledTimes(1);
  });

  it('does not re-render the screen when a poll brings the same order', async () => {
    mocked.getOrder.mockImplementation(async () => order('on_the_way'));
    await render(<OrderStatus />);
    const renders = mockOnTheWay.mock.calls.length;
    await tick(15_000);
    expect(mocked.getOrder).toHaveBeenCalledTimes(4);
    expect(mockOnTheWay.mock.calls.length).toBe(renders);
  });

  it('stops polling once the order is not found', async () => {
    mocked.getOrder.mockRejectedValue(new ApiError('not_found', 404));
    await render(<OrderStatus />);
    await tick(30_000);
    expect(mocked.getOrder).toHaveBeenCalledTimes(1);
  });
});
