// The order screen after the job: the cleaner's photos, "Looks good" with the rating, "Report a problem", and the
// states that follow (waiting for the operator, confirmed, decided).
import { act } from 'react';

import OrderStatus from '@/app/order/[id]';
import { ApiError, api } from '@/lib/api';
import { render } from '@/test/render';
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
let mockStrip: { onChange: (p: unknown[]) => void } | null = null;
jest.mock('@/components/PhotoStrip', () => ({
  PhotoStrip: (props: { onChange: (p: unknown[]) => void }) => {
    mockStrip = props;
    return null;
  },
}));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/payments', () => ({ payForOrder: jest.fn() }));
jest.mock('@/lib/push', () => ({ enablePush: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  photoUrl: (p: string) => p,
  api: { favourites: jest.fn(async () => []), getOrder: jest.fn(), confirmOrder: jest.fn(), disputeOrder: jest.fn(), rateOrder: jest.fn(), stopRepeat: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

const order = (over: Partial<OrderDetail> = {}): OrderDetail =>
  ({
    id: 7,
    status: 'done',
    paymentMethod: 'cash',
    paymentStatus: 'not_required',
    apartmentSize: '2',
    deep: false,
    windows: false,
    basePrice: 20000,
    deepPrice: 0,
    windowsPrice: 0,
    weekendSurcharge: 0,
    total: 20000,
    address: 'Abovyan 1',
    notes: '',
    photos: [],
    events: [],
    scheduledAt: '2026-11-05T10:00:00+04:00',
    cleaner: { id: 3, name: 'Anahit', phone: '+37499111222', rating: 4.5 },
    repeat: null,
    rating: null,
    ratingComment: null,
    searchingManually: false,
    clientConfirmation: 'pending',
    workPhotos: { before: ['/photos/work/1'], after: ['/photos/work/2'] },
    dispute: null,
    ...over,
  }) as unknown as OrderDetail;

const show = async (o: OrderDetail) => {
  mocked.getOrder.mockResolvedValue(o);
  return render(<OrderStatus />);
};

const stars = (screen: Awaited<ReturnType<typeof render>>) =>
  screen.root.container.queryAll((n) => n.props.accessibilityLabel === 'status.stars' && !!(n.props.onClick ?? n.props.onPress));
const press = (n: { props: Record<string, unknown> }) => ((n.props.onClick ?? n.props.onPress) as (e: object) => void)({});

beforeEach(() => {
  jest.clearAllMocks();
  mockStrip = null;
});

describe('order screen: checking the result', () => {
  it('shows the cleaner\'s before and after photos and asks to check the result', async () => {
    const screen = await show(order());
    expect(screen.text()).toContain('result.photosTitle');
    expect(screen.text()).toContain('result.before');
    expect(screen.text()).toContain('result.after');
    expect(screen.text()).toContain('result.checkTitle');
    expect(screen.has('result.looksGood')).toBe(true);
    expect(screen.has('result.report')).toBe(true);
  });

  it('confirms with the rating and comment', async () => {
    mocked.confirmOrder.mockResolvedValue(order({ clientConfirmation: 'confirmed', rating: 4, ratingComment: 'Nice' }));
    const screen = await show(order());
    await act(async () => press(stars(screen)[3]!));
    await screen.type('status.comment', '  Nice ');
    await screen.press('result.looksGood');
    expect(mocked.confirmOrder).toHaveBeenCalledWith(7, { stars: 4, comment: 'Nice' });
    expect(screen.text()).toContain('result.confirmedTitle');
    expect(screen.has('result.looksGood')).toBe(false);
  });

  it('confirms without a rating', async () => {
    mocked.confirmOrder.mockResolvedValue(order({ clientConfirmation: 'confirmed' }));
    const screen = await show(order());
    await screen.press('result.looksGood');
    expect(mocked.confirmOrder).toHaveBeenCalledWith(7, null);
  });

  it('shows the error and stays when confirming fails', async () => {
    mocked.confirmOrder.mockRejectedValue(new ApiError('network', 0));
    const screen = await show(order());
    await screen.press('result.looksGood');
    expect(screen.text()).toContain('errors.network');
    expect(screen.has('result.looksGood')).toBe(true);
  });

  it('reports a problem only with a text of at least 10 characters, with up to 4 photos', async () => {
    mocked.disputeOrder.mockResolvedValue(
      order({ clientConfirmation: 'disputed', dispute: { text: 'The windows are streaky', photos: [], at: '', outcome: null, note: null } }),
    );
    const screen = await show(order());
    await screen.press('result.report');
    expect(screen.text()).toContain('result.reportTitle');
    expect(screen.isDisabled('result.reportSend')).toBe(true);
    await screen.type('result.reportTitle', 'too short');
    expect(screen.isDisabled('result.reportSend')).toBe(true);
    await screen.type('result.reportTitle', ' The windows are streaky ');
    await act(async () => mockStrip!.onChange(Array.from({ length: 6 }, (_, i) => ({ uri: `file:///${i}.jpg` }))));
    await screen.press('result.reportSend');
    const [id, text, photos, rating] = mocked.disputeOrder.mock.calls[0]!;
    expect([id, text, photos.length, rating]).toEqual([7, 'The windows are streaky', 4, null]);
    expect(screen.text()).toContain('result.awaitingTitle');
    expect(screen.text()).toContain('The windows are streaky');
  });

  it('can go back from the report form to the check', async () => {
    const screen = await show(order());
    await screen.press('result.report');
    await screen.press('result.back');
    expect(screen.has('result.looksGood')).toBe(true);
  });

  it('shows the operator\'s answer to a settled report, and the upheld case', async () => {
    const settled = await show(
      order({
        clientConfirmation: 'confirmed',
        dispute: { text: 'Dirty kitchen', photos: [], at: '', outcome: 'cleaner_right', note: 'The photos show a clean kitchen' },
      }),
    );
    expect(settled.text()).toContain('The photos show a clean kitchen');
    const upheld = await show(
      order({
        clientConfirmation: 'disputed_upheld',
        dispute: { text: 'Dirty kitchen', photos: [], at: '', outcome: 'client_right', note: 'We are sorry' },
      }),
    );
    expect(upheld.text()).toContain('result.upheldTitle');
    expect(upheld.text()).toContain('We are sorry');
  });

  it('falls back to the rating card for a server without the check', async () => {
    const screen = await show(order({ clientConfirmation: undefined, workPhotos: undefined }));
    expect(screen.text()).toContain('status.rate');
    expect(screen.has('result.looksGood')).toBe(false);
  });
});
