// "Change time": move an order that is not yet under way to another start time.
import { act } from 'react';
import { router } from 'expo-router';

import Reschedule from '@/app/order/reschedule';
import { ApiError, api } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { flush, render } from '@/test/render';
import { calculatePrice, formatAMD } from '@shared/pricing';
import type { OrderDetail } from '@shared/types';

// A stable `t`, like the real one: the screen reloads the order when it changes.
jest.mock('react-i18next', () => {
  const t = (key: string, o?: { when?: string }) => (o?.when ? `${key} ${o.when}` : key);
  const value = { t, i18n: { language: 'en' } };
  return { useTranslation: () => value };
});
jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: '7' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/useDayLabel', () => ({ useDayLabel: () => ({ short: (d: string) => d, weekday: () => '' }) }));
let picker: { onDateChange: (d: string) => void; date: string; time: string | null; onTimeChange: (t: string | null) => void; job: object; exclude?: number; refreshKey?: number };
jest.mock('@/components/SlotPicker', () => ({
  SlotPicker: (props: typeof picker) => {
    picker = props;
    return null;
  },
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { getOrder: jest.fn(), rescheduleOrder: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

// Wednesday 12:00 in Yerevan.
const order = (over: Partial<OrderDetail> = {}): OrderDetail =>
  ({
    id: 7,
    status: 'searching',
    apartmentSize: '2',
    deep: false,
    windows: false,
    district: 'kentron',
    total: 20_700,
    weekendSurcharge: 0,
    scheduledAt: '2026-10-30T10:00:00+04:00',
    cleaner: null,
    repeat: null,
    ...over,
  }) as unknown as OrderDetail;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({
    now: new Date('2026-10-28T08:00:00Z'),
    doNotFake: [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
      'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
      'setTimeout', 'clearTimeout',
    ],
  });
  mocked.getOrder.mockResolvedValue(order());
  mocked.rescheduleOrder.mockResolvedValue(order());
});
afterEach(() => jest.useRealTimers());

describe('reschedule', () => {
  it('shows the current time, starts on the order\'s own day and checks free cleaners without counting this order', async () => {
    const screen = await render(<Reschedule />);
    expect(screen.text()).toContain('reschedule.current');
    expect(screen.text()).toContain('30 '); // formatted date of the current time
    expect(picker.date).toBe('2026-10-30');
    expect(picker.exclude).toBe(7);
    expect(picker.job).toMatchObject({ size: '2', district: 'kentron' });
  });

  it('needs a new time before it can be saved, and refuses the same time', async () => {
    const screen = await render(<Reschedule />);
    expect(screen.isDisabled('reschedule.title')).toBe(true);
    expect(screen.text()).toContain('order.needTime');

    await act(async () => picker.onTimeChange('10:00'));
    expect(screen.text()).toContain('reschedule.sameTime');
    expect(screen.isDisabled('reschedule.submit 2026-10-30, 10:00')).toBe(true);

    await act(async () => picker.onTimeChange('12:00'));
    expect(screen.isDisabled('reschedule.submit 2026-10-30, 12:00')).toBe(false);
  });

  it('saves the new time in Yerevan time and goes back', async () => {
    const screen = await render(<Reschedule />);
    await act(async () => picker.onTimeChange('12:00'));
    await screen.press('reschedule.submit 2026-10-30, 12:00');
    expect(mocked.rescheduleOrder).toHaveBeenCalledWith(7, '2026-10-30T12:00:00+04:00');
    expect(successFeedback).toHaveBeenCalled();
    expect(router.back).toHaveBeenCalled();
  });

  it('moving a weekday order onto a Saturday shows the dearer price and the weekend note', async () => {
    const screen = await render(<Reschedule />);
    await act(async () => picker.onTimeChange('12:00'));
    expect(screen.text()).not.toContain('reschedule.newPrice'); // Friday to Friday: same price

    await act(async () => picker.onDateChange('2026-10-31'));
    await act(async () => picker.onTimeChange('12:00'));
    expect(screen.text()).toContain('reschedule.newPrice');
    const weekend = calculatePrice({ size: '2', addons: { deep: false, windows: false }, scheduledAt: '2026-10-31T12:00:00+04:00' });
    expect(screen.text()).toContain(formatAMD(weekend.total)); // 20 700 + about 10%
    expect(screen.text()).toContain('order.weekendNote');
  });

  it('a promo order keeps its discount in the new price', async () => {
    mocked.getOrder.mockResolvedValue(order({ total: 17_700, promo: { code: 'MINUS', discount: 3000, originalTotal: 20_700 } }));
    const screen = await render(<Reschedule />);
    await act(async () => picker.onTimeChange('12:00'));
    expect(screen.text()).not.toContain('reschedule.newPrice'); // same day kind: the discounted total stays

    await act(async () => picker.onDateChange('2026-10-31'));
    await act(async () => picker.onTimeChange('12:00'));
    const weekend = calculatePrice({ size: '2', addons: { deep: false, windows: false }, scheduledAt: '2026-10-31T12:00:00+04:00' });
    expect(screen.text()).toContain(formatAMD(weekend.total - 3000));
    expect(screen.text()).not.toContain(formatAMD(weekend.total));
  });

  it('a taken time: shows the error, clears the pick and asks for free times again', async () => {
    mocked.rescheduleOrder.mockRejectedValueOnce(new ApiError('slot_unavailable', 409));
    const screen = await render(<Reschedule />);
    const before = picker.refreshKey;
    await act(async () => picker.onTimeChange('12:00'));
    await screen.press('reschedule.submit 2026-10-30, 12:00');
    expect(screen.text()).toContain('errors.slot_unavailable');
    expect(picker.time).toBeNull();
    expect(picker.refreshKey).toBe((before ?? 0) + 1);
    expect(router.back).not.toHaveBeenCalled();
  });

  it('other failures keep the pick so the same button retries', async () => {
    mocked.rescheduleOrder.mockRejectedValueOnce(new ApiError('network', 0));
    const screen = await render(<Reschedule />);
    await act(async () => picker.onTimeChange('12:00'));
    await screen.press('reschedule.submit 2026-10-30, 12:00');
    expect(screen.text()).toContain('errors.network');
    expect(picker.time).toBe('12:00');
    await screen.press('reschedule.submit 2026-10-30, 12:00');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('cannot move an order that is under way', async () => {
    mocked.getOrder.mockResolvedValue(order({ status: 'on_the_way' }));
    const screen = await render(<Reschedule />);
    await act(async () => picker.onTimeChange('12:00'));
    expect(screen.text()).toContain('errors.invalid_transition');
    expect(screen.isDisabled('reschedule.submit 2026-10-30, 12:00')).toBe(true);
  });

  it('warns about a late change, a notified cleaner and a repeat', async () => {
    mocked.getOrder.mockResolvedValue(
      order({
        status: 'assigned',
        scheduledAt: '2026-10-28T20:00:00+04:00',
        cleaner: { id: 1, name: 'Anahit', phone: '1', rating: 5 },
        repeat: { id: 1, everyDays: 7, nextAt: '2026-11-04T20:00:00+04:00', active: true },
      } as Partial<OrderDetail>),
    );
    const screen = await render(<Reschedule />);
    expect(screen.text()).toContain('reschedule.lateNote');
    expect(screen.text()).toContain('reschedule.cleanerNote');
    expect(screen.text()).toContain('reschedule.repeatNote');
  });

  it('no warnings for a free change of an unassigned one-off order', async () => {
    const screen = await render(<Reschedule />);
    expect(screen.text()).not.toContain('reschedule.lateNote');
    expect(screen.text()).not.toContain('reschedule.cleanerNote');
    expect(screen.text()).not.toContain('reschedule.repeatNote');
  });

  it('an as-soon-as-possible order shows "asap" as its current time', async () => {
    mocked.getOrder.mockResolvedValue(order({ scheduledAt: null }));
    const screen = await render(<Reschedule />);
    expect(screen.text()).toContain('order.asap');
  });

  it('loading failure: offers a retry that loads the order', async () => {
    mocked.getOrder.mockRejectedValueOnce(new ApiError('network', 0));
    const screen = await render(<Reschedule />);
    expect(screen.text()).toContain('states.offlineTitle');
    mocked.getOrder.mockResolvedValue(order());
    await screen.pressText('common.retry');
    await flush();
    expect(screen.text()).toContain('reschedule.current');
  });
});
