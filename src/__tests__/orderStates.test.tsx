// The order screen in each state a client can see, and what she can do from there.
import { act } from 'react';
import { Linking } from 'react-native';
import { router } from 'expo-router';

import OrderStatus from '@/app/order/[id]';
import { ApiError, api } from '@/lib/api';
import { payForOrder } from '@/lib/payments';
import { enablePush } from '@/lib/push';
import { render } from '@/test/render';
import type { OrderDetail } from '@shared/types';

let mockParams: Record<string, string> = {};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), setParams: jest.fn(), dismissTo: jest.fn() },
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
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
  photoUrl: (p: string) => p,
  api: { favourites: jest.fn(async () => []), getOrder: jest.fn(), cancelOrder: jest.fn(), rateOrder: jest.fn(), stopRepeat: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const NOW = new Date('2026-10-28T08:00:00Z');

const order = (over: Partial<OrderDetail> = {}): OrderDetail =>
  ({
    id: 7,
    status: 'searching',
    paymentMethod: 'cash',
    paymentStatus: 'not_required',
    apartmentSize: '2',
    deep: false,
    windows: false,
    basePrice: 20700,
    deepPrice: 0,
    windowsPrice: 0,
    weekendSurcharge: 0,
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
    ...over,
  }) as unknown as OrderDetail;

const cleaner = {
  id: 3,
  name: 'Anahit',
  phone: '+37499111222',
  rating: 4.5,
  verified: true,
  jobsDone: 7,
  since: '2026-03',
  about: 'Careful with plants',
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW });
  mockParams = { id: '7' };
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
});
afterEach(() => jest.useRealTimers());

const show = async (o: OrderDetail) => {
  mocked.getOrder.mockResolvedValue(o);
  return render(<OrderStatus />);
};

describe('order screen: states', () => {
  it('searching: says a cleaner is being found, with cancel and change time but no call or book again', async () => {
    const screen = await show(order());
    expect(screen.text()).toContain('status.searching.title');
    expect(screen.text()).toContain('status.searching.text');
    expect(screen.text()).toContain('Abovyan 1');
    expect(screen.has('status.call')).toBe(false);
    expect(screen.text()).toContain('status.cancel');
    expect(screen.text()).toContain('reschedule.open');
    expect(screen.text()).not.toContain('status.bookAgain');
  });

  it('searching by hand: tells the client an operator will call', async () => {
    const screen = await show(order({ searchingManually: true }));
    expect(screen.text()).toContain('status.searching.manualText');
    expect(screen.text()).not.toContain('status.searching.text ');
  });

  it('assigned: shows the cleaner, her rating, and calls her on tap', async () => {
    const screen = await show(order({ status: 'assigned', cleaner }));
    expect(screen.text()).toContain('status.assigned.title');
    expect(screen.text()).toContain('Anahit');
    expect(screen.text()).toContain('4.5');
    await screen.press('status.call');
    expect(Linking.openURL).toHaveBeenCalledWith('tel:+37499111222');
  });

  it('on the way: hands the order to the live tracking card and offers no cancel', async () => {
    const o = order({ status: 'on_the_way', cleaner });
    const screen = await show(o);
    expect(screen.text()).toContain('status.on_the_way.title');
    expect(mockOnTheWay).toHaveBeenCalledWith({ order: expect.objectContaining({ id: 7, status: 'on_the_way' }) });
    expect(screen.text()).not.toContain('status.cancel');
    expect(screen.text()).not.toContain('reschedule.open');
    expect(screen.has('status.call')).toBe(true);
  });

  it('in progress: counts the time since the cleaner started', async () => {
    const screen = await show(
      order({
        status: 'in_progress',
        cleaner,
        events: [
          { status: 'in_progress', at: new Date(NOW.getTime() - (3600 + 120 + 5) * 1000).toISOString(), kind: null, detail: null },
        ],
      }),
    );
    expect(screen.text()).toContain('status.in_progress.title');
    expect(screen.text()).toContain('1:02:05');
    expect(screen.text()).not.toContain('status.cancel');
  });

  it('done: offers rating and book again, and no call button', async () => {
    const screen = await show(order({ status: 'done', cleaner }));
    expect(screen.text()).toContain('status.done.title');
    expect(screen.text()).toContain('status.rate');
    expect(screen.has('status.call')).toBe(false);
    await screen.pressText('status.bookAgain');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/order/new', params: { from: '7' } });
  });

  it('cancelled: shows only the steps that happened, and offers book again', async () => {
    const screen = await show(
      order({
        status: 'cancelled',
        events: [
          { status: 'searching', at: '2026-10-27T09:00:00Z', kind: null, detail: null },
          { status: 'cancelled', at: '2026-10-27T10:00:00Z', kind: null, detail: null },
        ],
      }),
    );
    expect(screen.text()).toContain('status.cancelled.title');
    expect(screen.text()).toContain('status.searching.short');
    expect(screen.text()).not.toContain('status.assigned.short');
    expect(screen.text()).not.toContain('status.on_the_way.short');
    expect(screen.text()).not.toContain('status.cancel ');
    expect(screen.text()).toContain('status.bookAgain');
  });

  it('shows the price lines, notes and a note about photos that failed to upload', async () => {
    mockParams = { id: '7', photos: 'failed' };
    const screen = await show(
      order({ deep: true, deepPrice: 12300, weekendSurcharge: 3700, total: 36700, notes: 'Dog at home' }),
    );
    expect(screen.text()).toContain('36 700 ֏');
    expect(screen.text()).toContain('12 300 ֏');
    expect(screen.text()).toContain('status.weekend');
    expect(screen.text()).toContain('Dog at home');
    expect(screen.text()).toContain('photos.uploadFailed');
  });

  it('opens the change-time screen for the order', async () => {
    const screen = await show(order());
    await screen.pressText('reschedule.open');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/order/reschedule', params: { id: '7' } });
  });

  it('opens the edit screen until the order is done or cancelled', async () => {
    const screen = await show(order({ status: 'in_progress' }));
    await screen.pressText('edit.open');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/order/edit', params: { id: '7' } });
    const done = await show(order({ status: 'done' }));
    expect(done.text()).not.toContain('edit.open');
  });

  it('lists the order history newest first, with who made each change', async () => {
    const screen = await show(
      order({
        status: 'assigned',
        events: [
          { status: 'searching', at: '2026-10-27T08:00:00Z', kind: null, detail: null, actor: 'client' },
          { status: 'assigned', at: '2026-10-27T09:00:00Z', kind: null, detail: null, actor: 'team' },
          {
            status: 'assigned',
            at: '2026-10-27T10:00:00Z',
            kind: 'edited',
            detail: JSON.stringify({ notes: ['Dog', 'Cat'], windows: [false, true] }),
            actor: 'client',
          },
        ],
      }),
    );
    const text = screen.text();
    expect(text).toContain('changes.title');
    expect(text).toContain('changes.edited: changes.fields.notes; order.addons.windows: changes.added');
    expect(text).toContain('changes.by.team');
    expect(text).toContain('changes.by.client');
    expect(text.indexOf('changes.edited')).toBeLessThan(text.indexOf('changes.by.team'));
  });
});

describe('order screen: loading failures', () => {
  it('an order that does not exist: says so, no retry, and a way home', async () => {
    mocked.getOrder.mockRejectedValue(new ApiError('not_found', 404));
    const screen = await render(<OrderStatus />);
    expect(screen.text()).toContain('errors.not_found');
    expect(screen.text()).not.toContain('common.retry');
    await screen.pressText('status.home');
    expect(router.dismissTo).toHaveBeenCalledWith('/');
  });

  it('no connection on first load: offers a retry that loads the order', async () => {
    mocked.getOrder.mockRejectedValueOnce(new ApiError('network', 0));
    const screen = await render(<OrderStatus />);
    expect(screen.text()).toContain('states.offlineTitle');
    mocked.getOrder.mockResolvedValue(order());
    await screen.pressText('common.retry');
    expect(screen.text()).toContain('status.searching.title');
  });

  it('a failed refresh keeps the order on screen with a quiet notice', async () => {
    mocked.getOrder.mockResolvedValueOnce(order({ status: 'assigned', cleaner }));
    const screen = await render(<OrderStatus />);
    mocked.getOrder.mockRejectedValue(new ApiError('network', 0));
    await act(() => jest.advanceTimersByTimeAsync(5000));
    expect(screen.text()).toContain('states.pollOffline');
    expect(screen.text()).toContain('Anahit');
  });
});

describe('order screen: cancelling', () => {
  it('asks first, and says cancelling is free when the cleaning is more than a day away', async () => {
    const screen = await show(order({ status: 'assigned', cleaner }));
    await screen.pressText('status.cancel');
    expect(mocked.cancelOrder).not.toHaveBeenCalled();
    expect(screen.text()).toContain('status.cancelConfirm');
    expect(screen.text()).toContain('status.cancelFree');
    expect(screen.text()).not.toContain('status.cancelLate');
  });

  it('warns that it is late when the cleaning is less than a day away', async () => {
    const screen = await show(order({ status: 'assigned', cleaner, scheduledAt: '2026-10-28T20:00:00+04:00' }));
    await screen.pressText('status.cancel');
    expect(screen.text()).toContain('status.cancelLate');
    expect(screen.text()).not.toContain('status.cancelFree');
  });

  it('as soon as possible: free while searching, late once a cleaner is assigned', async () => {
    const searching = await show(order({ scheduledAt: null }));
    await searching.pressText('status.cancel');
    expect(searching.text()).toContain('status.cancelFree');

    const assigned = await show(order({ scheduledAt: null, status: 'assigned', cleaner }));
    await assigned.pressText('status.cancel');
    expect(assigned.text()).toContain('status.cancelLate');
  });

  it('"keep" closes the question without cancelling', async () => {
    const screen = await show(order());
    await screen.pressText('status.cancel');
    await screen.pressText('status.keep');
    expect(screen.text()).not.toContain('status.cancelConfirm');
    expect(mocked.cancelOrder).not.toHaveBeenCalled();
  });

  it('confirming cancels the order and updates the screen', async () => {
    mocked.cancelOrder.mockResolvedValue(order({ status: 'cancelled' }));
    const screen = await show(order());
    await screen.pressText('status.cancel');
    await screen.pressText('status.cancelYes');
    expect(mocked.cancelOrder).toHaveBeenCalledWith(7);
    expect(screen.text()).toContain('status.cancelled.title');
    expect(screen.text()).toContain('status.bookAgain');
  });

  it('a refused cancel (cleaner already on the way) shows the reason and stays open to retry', async () => {
    mocked.cancelOrder.mockRejectedValueOnce(new ApiError('invalid_transition', 409));
    const screen = await show(order({ status: 'assigned', cleaner }));
    await screen.pressText('status.cancel');
    await screen.pressText('status.cancelYes');
    expect(screen.text()).toContain('errors.invalid_transition');
    expect(screen.text()).toContain('status.cancelConfirm');
    expect(screen.text()).toContain('status.assigned.title');

    mocked.cancelOrder.mockResolvedValueOnce(order({ status: 'cancelled' }));
    await screen.pressText('status.cancelYes');
    expect(screen.text()).toContain('status.cancelled.title');
  });
});

describe('order screen: rating', () => {
  const press = (n: { props: Record<string, unknown> }) =>
    ((n.props.onClick ?? n.props.onPress) as (e: object) => void)({});
  const starButtons = (screen: Awaited<ReturnType<typeof render>>) =>
    screen.root.container.queryAll((n) => n.props.accessibilityLabel === 'status.stars' && !!(n.props.onClick ?? n.props.onPress));

  it('needs a star before it can be sent, then sends stars and comment and thanks the client', async () => {
    mocked.rateOrder.mockResolvedValue(order({ status: 'done', cleaner, rating: 4, ratingComment: 'Spotless' }));
    const screen = await show(order({ status: 'done', cleaner }));
    expect(screen.isDisabled('status.sendRating')).toBe(true);

    await act(async () => press(starButtons(screen)[3]));
    expect(screen.isDisabled('status.sendRating')).toBe(false);
    await screen.type('status.comment', '  Spotless  ');
    await screen.press('status.sendRating');

    expect(mocked.rateOrder).toHaveBeenCalledWith(7, 4, 'Spotless');
    expect(screen.text()).toContain('status.thanks');
    expect(screen.text()).toContain('Spotless');
    expect(screen.has('status.sendRating')).toBe(false);
  });

  it('a rated order shows its stars and cannot be rated again', async () => {
    const screen = await show(order({ status: 'done', cleaner, rating: 5, ratingComment: null }));
    expect(screen.text()).toContain('status.thanks');
    expect(screen.has('status.sendRating')).toBe(false);
    expect(starButtons(screen)).toHaveLength(5);
    expect(starButtons(screen).every((n) => n.props.disabled || n.props.accessibilityState?.disabled)).toBe(true);
  });

  it('keeps the stars and shows the error when sending fails', async () => {
    mocked.rateOrder.mockRejectedValueOnce(new ApiError('network', 0));
    const screen = await show(order({ status: 'done', cleaner }));
    await act(async () => press(starButtons(screen)[4]));
    await screen.press('status.sendRating');
    expect(screen.text()).toContain('errors.network');
    expect(screen.isDisabled('status.sendRating')).toBe(false);
  });
});

describe('order screen: card payment', () => {
  const card = (over: Partial<OrderDetail> = {}) =>
    order({ paymentMethod: 'card', paymentStatus: 'pending', ...over });

  it('after measuring on site: the cash extra, or the refund to the card, and the history line', async () => {
    const remeasured = {
      status: 'in_progress' as const,
      at: '2026-11-04T07:00:00Z',
      kind: 'remeasured' as const,
      detail: JSON.stringify({ apartmentSize: ['2', '3'], areaM2: [70, 95], total: [20700, 25800] }),
      actor: 'team' as const,
    };
    const raised = await show(card({ paymentStatus: 'paid', extraCash: 5100, events: [remeasured] }));
    expect(raised.text()).toContain('payment.extraCash');
    expect(raised.text()).toContain('changes.remeasured');
    const lowered = await show(card({ paymentStatus: 'paid', refundOwed: 4900 }));
    expect(lowered.text()).toContain('payment.partialRefundDue');
  });

  it('shows what is due and a pay button; paying refreshes the order', async () => {
    const screen = await show(card());
    expect(screen.text()).toContain('payment.pending');
    expect(screen.has('payment.payNow')).toBe(true);

    (payForOrder as jest.Mock).mockResolvedValue(undefined);
    mocked.getOrder.mockResolvedValue(card({ paymentStatus: 'paid' }));
    await screen.press('payment.payNow');
    expect(payForOrder).toHaveBeenCalledWith(7);
    expect(screen.text()).toContain('payment.paid');
    expect(screen.has('payment.payNow')).toBe(false);
  });

  it('a failed earlier payment is flagged, and a payment error is shown with the button kept', async () => {
    const screen = await show(card({ paymentStatus: 'failed' }));
    expect(screen.text()).toContain('payment.failed');
    (payForOrder as jest.Mock).mockRejectedValueOnce(new ApiError('network', 0));
    await screen.press('payment.payNow');
    expect(screen.text()).toContain('errors.network');
    expect(screen.has('payment.payNow')).toBe(true);
  });

  it('opens the payment by itself once after booking (?pay=1), then asks about notifications', async () => {
    mockParams = { id: '7', pay: '1' };
    (payForOrder as jest.Mock).mockResolvedValue(undefined);
    await show(card());
    expect(payForOrder).toHaveBeenCalledTimes(1);
    expect(router.setParams).toHaveBeenCalledWith({ pay: undefined });
    expect(enablePush).toHaveBeenCalledWith({ ask: true });
  });

  it('does not offer to pay a cancelled order; a paid one that was cancelled says a refund is due', async () => {
    const cancelled = await show(card({ status: 'cancelled' }));
    expect(cancelled.has('payment.payNow')).toBe(false);
    const refund = await show(card({ status: 'cancelled', paymentStatus: 'refund_due' }));
    expect(refund.text()).toContain('payment.refundDue');
    const done = await show(card({ status: 'cancelled', paymentStatus: 'refunded' }));
    expect(done.text()).toContain('payment.refunded');
  });

  it('cash orders show the cash note and never a pay button', async () => {
    const screen = await show(order({ status: 'assigned', cleaner }));
    expect(screen.text()).toContain('order.paymentNote');
    expect(screen.has('payment.payNow')).toBe(false);
  });
});

describe('order screen: repeat', () => {
  const repeating = (active: boolean) =>
    order({ repeat: { id: 1, everyDays: 7, nextAt: '2026-11-12T10:00:00+04:00', active } });

  it('shows the next cleaning and stops the repeat after a confirmation', async () => {
    const screen = await show(repeating(true));
    expect(screen.text()).toContain('repeat.every7Long');
    expect(screen.text()).toContain('repeat.next');
    await screen.pressText('repeat.stop');
    expect(screen.text()).toContain('repeat.stopConfirm');
    expect(mocked.stopRepeat).not.toHaveBeenCalled();

    mocked.stopRepeat.mockResolvedValue(repeating(false));
    await screen.press('repeat.stopYes');
    expect(mocked.stopRepeat).toHaveBeenCalledWith(7);
    expect(screen.text()).toContain('repeat.stopped');
    expect(screen.text()).not.toContain('repeat.stop ');
  });

  it('a stopped repeat has nothing to stop', async () => {
    const screen = await show(repeating(false));
    expect(screen.text()).toContain('repeat.stopped');
    expect(screen.text()).not.toContain('repeat.stop ');
  });
});
