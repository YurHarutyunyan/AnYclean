// The new order form, as the client uses it: pick a size, an address and a time, then book.
import { act } from 'react';
import { router } from 'expo-router';
import { ScrollView } from 'react-native';

import NewOrder from '@/app/order/new';
import { ApiError, api } from '@/lib/api';
import { enablePush } from '@/lib/push';
import { useOrderDraft } from '@/store/orderDraft';
import { usePickedPlace } from '@/store/pickedPlace';
import { flush, render } from '@/test/render';
import { BASE_PRICES, calculatePrice, formatAMD, isAllowedPrice } from '@shared/pricing';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
let mockParams: Record<string, string> = {};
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
const mockTrackMap = jest.fn((_props: unknown) => null);
jest.mock('@/components/TrackMap', () => ({ TrackMap: (props: unknown) => mockTrackMap(props) }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/push', () => ({ enablePush: jest.fn() }));

// The slot picker has its own tests; here it just lets the test pick a time.
let picker: { date: string; time: string | null; onTimeChange: (t: string | null) => void; job: object };
jest.mock('@/components/SlotPicker', () => ({
  SlotPicker: (props: typeof picker) => {
    picker = props;
    return null;
  },
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { getOrder: jest.fn(), config: jest.fn(), createOrder: jest.fn(), uploadPhoto: jest.fn(), favourites: jest.fn(), getCard: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const submit = 'order.submitNoPrice';
const spot = { lat: 40.18, lng: 44.51 };

beforeEach(() => {
  jest.clearAllMocks();
  // Wednesday 12:00 in Yerevan: "today" is a weekday with afternoon slots left. Only Date is faked.
  jest.useFakeTimers({
    now: new Date('2026-10-28T08:00:00Z'),
    doNotFake: [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
      'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
      'setTimeout', 'clearTimeout',
    ],
  });
  mockParams = {};
  mockUser = { id: 1, name: 'Ani', phone: '+37491123456' };
  useOrderDraft.getState().clear();
  usePickedPlace.setState({ place: null });
  mocked.config.mockResolvedValue({ cardPayments: false });
  mocked.favourites.mockResolvedValue([]);
  mocked.getCard.mockResolvedValue({ card: null });
  mocked.createOrder.mockResolvedValue({ id: 42 });
  mocked.uploadPhoto.mockResolvedValue(undefined);
});
afterEach(() => jest.useRealTimers());

const fillBasics = async (screen: Awaited<ReturnType<typeof render>>) => {
  await screen.pressText('order.sizes.2');
  await screen.type('order.areaExact', '40');
  await screen.type('map.street', 'Abovyan 12');
};

// The total the form shows for a size and add-ons (the tests run on a weekday), as formatted text.
const shown = (size: '1' | '2', addons = { deep: false, windows: false }) =>
  formatAMD(calculatePrice({ size, addons, scheduledAt: null }).total).replace(/ /g, '\\s');

describe('new order: price and validation', () => {
  it('shows the size prices and, once a size is picked, the fixed total', async () => {
    const screen = await render(<NewOrder />);
    expect(screen.has('order.sizesLong.2, ' + formatAMD(BASE_PRICES['2']))).toBe(true);
    expect(screen.has('order.sizesLong.4plus, ' + formatAMD(BASE_PRICES['4plus']))).toBe(true);
    expect(screen.text()).not.toMatch(new RegExp('order\\.durationValue\\s+' + shown('2')));

    await screen.pressText('order.sizes.2');
    await screen.type('order.areaExact', '40');
    expect(screen.text()).toMatch(new RegExp('order\\.durationValue\\s+' + shown('2')));
  });

  it('shows only prices that end in a round hundred with 2, 3, 7 or 8 hundreds', async () => {
    const screen = await render(<NewOrder />);
    // "order.sizes.2 20 700" and "+4 700 ֏": the amounts after a size label or with the dram sign.
    const found = screen.text().match(/(?<=order\.sizes\.\w+ )\d[\d ]*\d|\d[\d ]*\d(?= ֏)/g) ?? [];
    const prices = found.map((m) => Number(m.replace(/\D/g, '')));
    expect(prices.length).toBeGreaterThan(5);
    for (const n of prices) expect(isAllowedPrice(n)).toBe(true);
    await screen.pressText('order.sizes.1');
    await screen.type('order.areaExact', '40');
    await screen.toggle('order.addons.windows', true);
    const total = calculatePrice({ size: '1', addons: { deep: false, windows: true }, scheduledAt: null }).total;
    expect(isAllowedPrice(total)).toBe(true);
  });

  it('adds windows to the total, and takes them off again', async () => {
    const screen = await render(<NewOrder />);
    await screen.pressText('order.sizes.1');
    await screen.type('order.areaExact', '40');
    await screen.toggle('order.addons.windows', true);
    expect(screen.text()).toMatch(new RegExp('durationValue\\s+' + shown('1', { deep: false, windows: true })));
    await screen.toggle('order.addons.windows', false);
    expect(screen.text()).toMatch(new RegExp('durationValue\\s+' + shown('1')));
  });

  it('opens and closes the list of what window washing includes behind its info button', async () => {
    const screen = await render(<NewOrder />);
    expect(screen.text()).not.toContain('order.addonInfo.windows.1');
    await screen.press('order.addonInfoLabel');
    for (let n = 1; n <= 4; n++) expect(screen.text()).toContain(`order.addonInfo.windows.${n}`);
    await screen.press('order.addonInfoLabel');
    expect(screen.text()).not.toContain('order.addonInfo.windows.1');
  });

  it('asks for what is missing, in order, and does not book', async () => {
    mockUser = { id: 1, name: 'Ani', phone: null };
    const screen = await render(<NewOrder />);
    expect(screen.text()).toContain('order.needSize');
    expect(screen.isDisabled(submit)).toBe(true);

    await screen.pressText('order.sizes.2');
    expect(screen.text()).toContain('order.needArea');
    await screen.type('order.areaExact', '5');
    expect(screen.text()).toContain('order.areaInvalid');
    expect(screen.isDisabled(submit)).toBe(true);
    await screen.type('order.areaExact', '40');
    expect(screen.text()).toContain('order.needAddress');

    await screen.type('map.street', 'Ab');
    expect(screen.isDisabled(submit)).toBe(true);
    await screen.type('map.street', 'Abovyan 12');
    expect(screen.text()).toContain('order.needPhone');
    expect(screen.isDisabled(submit)).toBe(true);
    await screen.type('auth.phone', '12345');
    expect(screen.text()).toContain('errors.invalid_phone');
    expect(screen.isDisabled(submit)).toBe(true);
    await screen.type('auth.phone', '091 12 34 56');
    expect(screen.isDisabled(submit)).toBe(false);

    await screen.pressText('order.schedule');
    expect(screen.text()).toContain('order.needTime');
    expect(screen.isDisabled(submit)).toBe(true);
    expect(mocked.createOrder).not.toHaveBeenCalled();

    await act(async () => picker.onTimeChange('15:00'));
    expect(screen.isDisabled(submit)).toBe(false);
  });
});

describe('new order: the grey Order button', () => {
  it('scrolls to the first missing part when tapped, and does not book', async () => {
    const screen = await render(<NewOrder />);
    // Lay the sections out: each one's onLayout gets its place in the form.
    const at = { 'order.size': 0, 'order.when': 600, 'order.address': 900, 'order.phoneTitle': 1300 };
    // A section is the laid-out view whose first text is its title.
    const firstText = (n: unknown): string | undefined => {
      if (typeof n === 'string') return n;
      for (const c of (n as { children: unknown[] }).children) {
        const found = firstText(c);
        if (found) return found;
      }
    };
    for (const [title, y] of Object.entries(at)) {
      const section = screen.root.container
        .queryAll((n) => typeof n.props.onLayout === 'function')
        .find((n) => firstText(n) === title);
      if (!section) throw new Error(`No section titled ${title}`);
      await act(async () => section.props.onLayout({ persist: () => {}, nativeEvent: { layout: { x: 0, y, width: 300, height: 200 } } }));
    }
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});

    await screen.pressText('order.sizes.2');
    await screen.type('order.areaExact', '40');
    expect(screen.isDisabled(submit)).toBe(true);
    await screen.pressAnyway(submit);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 900 - 16 }));
    expect(mocked.createOrder).not.toHaveBeenCalled();
    scrollTo.mockRestore();
  });
});

describe('new order: the area', () => {
  it('says when the area sets a larger price than the rooms, and the total follows it', async () => {
    const screen = await render(<NewOrder />);
    await screen.pressText('order.sizes.2');
    await screen.type('order.areaExact', '60');
    expect(screen.text()).toContain('order.areaHint');
    expect(screen.text()).not.toContain('order.areaPricedAs');
    await screen.type('order.areaExact', '92');
    expect(screen.text()).toContain('order.areaPricedAs');
    const total = calculatePrice({ size: '2', areaM2: 92, addons: { deep: false, windows: false }, scheduledAt: null }).total;
    expect(screen.text()).toMatch(new RegExp(formatAMD(total).replace(/ /g, '\\s')));
    await screen.type('order.areaExact', '160');
    expect(screen.text()).toContain('order.areaPricedLarge');
  });

  it('takes a picked range as its max, sends it as a range, and a typed figure replaces it', async () => {
    const screen = await render(<NewOrder />);
    await screen.pressText('order.sizes.2');
    await screen.pressText('76–100');
    expect(screen.text()).toContain('order.areaPricedAs');
    await screen.type('map.street', 'Abovyan 12');
    await screen.type('auth.phone', '091 12 34 56');
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({ apartmentSize: '2', areaM2: 100, areaExact: false });
  });

  it('asks for the exact figure above the last range', async () => {
    const screen = await render(<NewOrder />);
    await screen.pressText('order.sizes.4plus');
    await screen.pressText('130+');
    expect(screen.text()).toContain('order.areaOverNeedsExact');
    expect(screen.text()).toContain('order.needArea');
    await screen.type('order.areaExact', '150');
    expect(screen.text()).not.toContain('order.areaOverNeedsExact');
  });
});

describe('new order: booking', () => {
  it('books a cash order as soon as possible and goes to the order screen', async () => {
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.type('map.details', 'floor 3');
    await screen.pressText('order.addNote');
    await screen.type('order.notes', '  ring twice  ');
    await screen.press(submit);

    expect(mocked.createOrder).toHaveBeenCalledTimes(1);
    const [body, key] = mocked.createOrder.mock.calls[0];
    expect(body).toMatchObject({
      address: 'Abovyan 12, floor 3',
      location: null,
      scheduledAt: null,
      apartmentSize: '2',
      areaM2: 40,
      deep: false,
      windows: false,
      notes: 'ring twice',
      paymentMethod: 'cash',
      repeatEvery: null,
    });
    expect(key).toEqual(expect.any(String));
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/order/[id]', params: { id: '42' } });
    expect(enablePush).toHaveBeenCalledWith({ ask: true });
  });

  it('books the picked slot at Yerevan time, as a weekly repeat', async () => {
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.pressText('order.schedule');
    expect(picker.date).toBe('2026-10-28');
    expect(picker.job).toMatchObject({ size: '2', deep: false, windows: false, district: null });
    await act(async () => picker.onTimeChange('16:00'));
    await screen.pressText('repeat.every7');
    await screen.press(submit);

    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({
      scheduledAt: '2026-10-28T16:00:00+04:00',
      repeatEvery: 7,
    });
  });

  it('sends no repeat for an as-soon-as-possible order, even if one was chosen before', async () => {
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.pressText('order.schedule');
    await act(async () => picker.onTimeChange('16:00'));
    await screen.pressText('repeat.every14');
    await screen.pressText('order.asap');
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({ scheduledAt: null, repeatEvery: null });
  });

  it('uses the address, pin and district picked on the map', async () => {
    const screen = await render(<NewOrder />);
    expect(screen.text()).toContain('map.pin');
    await act(async () => {
      usePickedPlace.getState().set({ location: spot, address: 'Tumanyan 5', district: 'kentron', city: 'Yerevan' });
    });
    expect(screen.text()).toContain('map.pinned');
    expect(screen.root.container.queryAll((n) => n.props.value === 'Tumanyan 5').length).toBeGreaterThan(0);

    await screen.pressText('order.sizes.3');
    await screen.type('order.areaExact', '40');
    await screen.pressText('order.schedule');
    expect(picker.job).toMatchObject({ district: 'kentron' });
    await screen.pressText('order.asap');
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({
      address: 'Tumanyan 5',
      location: spot,
      district: 'kentron',
      city: 'Yerevan',
    });
  });

  it('shows the picked spot on a small map, which opens the map again when tapped', async () => {
    const screen = await render(<NewOrder />);
    expect(mockTrackMap).not.toHaveBeenCalled();
    await act(async () => {
      usePickedPlace.getState().set({ location: spot, address: 'Tumanyan 5', district: 'kentron', city: 'Yerevan' });
    });
    expect(mockTrackMap).toHaveBeenLastCalledWith(expect.objectContaining({ home: spot, cleaner: null }));
    await screen.press('map.change');
    expect(router.push).toHaveBeenLastCalledWith('/order/map');
  });

  it('opens the map for the pin and for "use my current location"', async () => {
    const screen = await render(<NewOrder />);
    await screen.pressText('map.pin');
    expect(router.push).toHaveBeenLastCalledWith('/order/map');
    await screen.pressText('map.useMyLocation');
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/order/map', params: { locate: '1' } });
  });

  it('forgets the pin when the form is left', async () => {
    const screen = await render(<NewOrder />);
    await act(async () => {
      usePickedPlace.getState().set({ location: spot, address: 'Old street 1', district: null, city: null });
    });
    await act(async () => screen.root.unmount());
    expect(usePickedPlace.getState().place).toBeNull();
  });
});

describe('new order: payment', () => {
  it('offers no card choice while card payments are off', async () => {
    const screen = await render(<NewOrder />);
    await flush();
    expect(screen.text()).not.toContain('payment.card');
    expect(screen.text()).toContain('order.paymentNote');
  });

  it('books by card when chosen: opens the payment on the order screen and defers the notification prompt', async () => {
    mocked.config.mockResolvedValue({ cardPayments: true });
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    expect(screen.text()).toContain('payment.cash');
    await screen.pressText('payment.card');
    expect(screen.text()).toContain('payment.cardNote');
    await screen.press(submit);

    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({ paymentMethod: 'card' });
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/order/[id]', params: { id: '42', pay: '1' } });
    expect(enablePush).not.toHaveBeenCalled();
  });

  it('offers a link to add a card in Profile when none is saved', async () => {
    mocked.config.mockResolvedValue({ cardPayments: true });
    const screen = await render(<NewOrder />);
    await flush();
    expect(screen.text()).toContain('card.addInProfile');
    await screen.pressText('card.addInProfile');
    expect(router.push).toHaveBeenCalledWith('/profile');
  });

  it('shows the saved card on the card option and says it is charged right away', async () => {
    mocked.config.mockResolvedValue({ cardPayments: true });
    mocked.getCard.mockResolvedValue({ card: { brand: 'visa', last4: '4242', expMonth: 8, expYear: 2029 } });
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await flush();
    expect(screen.text()).toContain('card.orderCard');
    expect(screen.text()).not.toContain('card.addInProfile');
    await screen.pressText('card.orderCard');
    expect(screen.text()).toContain('card.orderNote');
    await screen.press(submit);
    // The order screen then pays with the saved card in one go.
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/order/[id]', params: { id: '42', pay: '1' } });
  });

  it('does not ask a guest for a saved card', async () => {
    mockUser = null;
    mocked.config.mockResolvedValue({ cardPayments: true });
    const screen = await render(<NewOrder />);
    await flush();
    expect(mocked.getCard).not.toHaveBeenCalled();
    expect(screen.text()).not.toContain('card.addInProfile');
  });

  it('stays on cash when the config cannot be loaded', async () => {
    mocked.config.mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    expect(screen.text()).not.toContain('payment.card');
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({ paymentMethod: 'cash' });
  });
});

describe('new order: failures', () => {
  it('shows the error, stays on the form, and a retry of the same booking reuses its key', async () => {
    mocked.createOrder.mockRejectedValueOnce(new ApiError('network', 0));
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.press(submit);
    expect(screen.text()).toContain('errors.network');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.isDisabled(submit)).toBe(false);

    await screen.press(submit);
    expect(mocked.createOrder).toHaveBeenCalledTimes(2);
    expect(mocked.createOrder.mock.calls[1][1]).toBe(mocked.createOrder.mock.calls[0][1]);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it('uses a new key when the booking was changed before the retry', async () => {
    mocked.createOrder.mockRejectedValueOnce(new ApiError('network', 0));
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.press(submit);
    await screen.pressText('order.sizes.3');
    await screen.type('order.areaExact', '40');
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[1][1]).not.toBe(mocked.createOrder.mock.calls[0][1]);
  });

  it('drops the picked time when someone took it meanwhile', async () => {
    mocked.createOrder.mockRejectedValueOnce(new ApiError('slot_unavailable', 409));
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.pressText('order.schedule');
    await act(async () => picker.onTimeChange('16:00'));
    await screen.press(submit);

    expect(screen.text()).toContain('errors.slot_unavailable');
    expect(picker.time).toBeNull();
    expect(screen.isDisabled(submit)).toBe(true); // a time must be picked again
  });

  it('ignores a second tap while the booking is on its way', async () => {
    let finish: (o: { id: number }) => void = () => {};
    mocked.createOrder.mockReturnValue(new Promise((r) => (finish = r)));
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.press(submit);
    expect(screen.isDisabled(submit)).toBe(true);
    await expect(screen.press(submit)).rejects.toThrow('disabled');
    expect(mocked.createOrder).toHaveBeenCalledTimes(1);

    await act(async () => finish({ id: 7 }));
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/order/[id]', params: { id: '7' } });
  });
});

describe('new order: cleaning and general cleaning', () => {
  it('a cleaning has no general cleaning toggle and books with deep off', async () => {
    const screen = await render(<NewOrder />);
    expect(screen.text()).not.toContain('order.addons.deep');
    expect(screen.text()).toContain('order.addons.windows');
    await fillBasics(screen);
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({ deep: false });
  });

  it('?service=general sets deep, shows General cleaning and includes it in the price', async () => {
    mockParams = { service: 'general' };
    const screen = await render(<NewOrder />);
    expect(screen.text()).toContain('order.addons.deep');
    expect(screen.has('order.addons.deep')).toBe(false); // a fixed row, not a switch
    await screen.pressText('order.sizes.1');
    await screen.type('order.areaExact', '40');
    expect(screen.text()).toMatch(new RegExp('durationValue\\s+' + shown('1', { deep: true, windows: false })));
    await screen.toggle('order.addons.windows', true);
    expect(screen.text()).toMatch(new RegExp('durationValue\\s+' + shown('1', { deep: true, windows: true })));
    await fillBasics(screen);
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[0][0]).toMatchObject({ deep: true, windows: true });
  });

  it('lists what general cleaning adds in the collapsible What is included', async () => {
    mockParams = { service: 'general' };
    const screen = await render(<NewOrder />);
    expect(screen.text()).not.toContain('order.addonInfo.deep.1');
    await screen.pressText('order.included');
    for (let n = 1; n <= 5; n++) expect(screen.text()).toContain(`order.addonInfo.deep.${n}`);
  });
});

describe('new order: what is not included', () => {
  it('lists it under What is included, for cleaning and for general cleaning', async () => {
    mockParams = {};
    let screen = await render(<NewOrder />);
    expect(screen.text()).not.toContain('notIncluded.cleaning.1');
    await screen.pressText('order.included');
    expect(screen.text()).toContain('notIncluded.title');
    for (let n = 1; n <= 6; n++) expect(screen.text()).toContain(`notIncluded.cleaning.${n}`);
    mockParams = { service: 'general' };
    screen = await render(<NewOrder />);
    await screen.pressText('order.included');
    for (let n = 1; n <= 5; n++) expect(screen.text()).toContain(`notIncluded.general.${n}`);
  });
});

describe('new order: block order', () => {
  it('asks for the size first, then when, address, phone and payment, with the note collapsed last', async () => {
    const screen = await render(<NewOrder />);
    const text = screen.text();
    const order = ['order.size', 'order.when', 'order.address', 'order.phoneTitle', 'payment.title', 'order.addNote'];
    const at = order.map((k) => text.indexOf(k));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).not.toContain('order.notesTitle');
    await screen.pressText('order.addNote');
    expect(screen.text()).toContain('order.notesTitle');
  });
});

describe('new order: form fields', () => {
  it('has no photo section and no promo code, and books without them', async () => {
    const screen = await render(<NewOrder />);
    expect(screen.text()).not.toContain('photos.title');
    expect(screen.text()).not.toContain('promo.label');
    expect(screen.text()).not.toContain('promo.apply');
    await fillBasics(screen);
    await screen.press(submit);
    expect(mocked.createOrder.mock.calls[0][0]).not.toHaveProperty('promoCode');
    expect(mocked.uploadPhoto).not.toHaveBeenCalled();
  });
});

describe('new order: the phone number', () => {
  it('is prefilled from the account, can be edited, and is sent with the order', async () => {
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.press(submit);
    expect(mocked.createOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({ phone: '+37491123456' }),
      expect.any(String),
    );

    mocked.createOrder.mockClear();
    const edited = await render(<NewOrder />);
    await fillBasics(edited);
    await edited.type('auth.phone', '077 000 111');
    await edited.press(submit);
    expect(mocked.createOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({ phone: '077 000 111' }),
      expect.any(String),
    );
  });

  it("shows that the number belongs to another account and stays on the form", async () => {
    mocked.createOrder.mockRejectedValue(new ApiError('phone_taken', 409));
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.press(submit);
    expect(screen.text()).toContain('errors.phone_taken');
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe('new order: as a guest', () => {
  beforeEach(() => {
    mockUser = null;
  });

  it('shows the form and prices, asks the server for nothing that needs an account, and sends nobody to sign in yet', async () => {
    const screen = await render(<NewOrder />);
    await screen.pressText('order.sizes.2');
    await screen.type('order.areaExact', '40');
    expect(screen.has('order.sizesLong.2, ' + formatAMD(BASE_PRICES['2']))).toBe(true);
    expect(screen.has('auth.phone')).toBe(true); // guests fill in the phone too
    expect(mocked.favourites).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('sends them to sign in when they press Book, keeping the form, and restores it once signed in', async () => {
    const screen = await render(<NewOrder />);
    await fillBasics(screen);
    await screen.type('auth.phone', '077 000 111');
    await screen.press(submit);
    expect(router.push).toHaveBeenCalledWith('/login');
    expect(mocked.createOrder).not.toHaveBeenCalled();
    expect(useOrderDraft.getState().draft).toMatchObject({ address: 'Abovyan 12', size: '2', phone: '077 000 111' });

    mockUser = { id: 1, name: 'Ani', username: 'Ani', phone: null };
    const again = await render(<NewOrder />);
    expect(again.has('order.sizesLong.2, ' + formatAMD(BASE_PRICES['2']))).toBe(true);
    expect(mocked.favourites).toHaveBeenCalled();
    await again.press(submit);
    expect(mocked.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ address: 'Abovyan 12', apartmentSize: '2', phone: '077 000 111' }),
      expect.any(String),
    );
    expect(useOrderDraft.getState().draft).toBeNull();
  });
});
