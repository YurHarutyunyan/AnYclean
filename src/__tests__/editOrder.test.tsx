// "Edit order": change the details of an order after booking; every change lands in the order history.
import { router } from 'expo-router';

import EditOrder from '@/app/order/edit';
import { ApiError, api } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { render } from '@/test/render';
import type { OrderDetail } from '@shared/types';

jest.mock('react-i18next', () => {
  const t = (key: string) => key;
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
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { getOrder: jest.fn(), editOrder: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

const order = (over: Partial<OrderDetail> = {}): OrderDetail =>
  ({
    id: 7,
    status: 'assigned',
    address: 'Abovyan 12, apt 5',
    notes: 'Dog',
    apartmentSize: '2',
    deep: false,
    windows: false,
    district: 'kentron',
    total: 20_700,
    scheduledAt: '2026-10-30T10:00:00+04:00',
    events: [],
    ...over,
  }) as unknown as OrderDetail;

beforeEach(() => {
  jest.clearAllMocks();
  mocked.getOrder.mockResolvedValue(order());
  mocked.editOrder.mockResolvedValue(order());
});

describe('edit order', () => {
  it('starts with the order as it is and saves only what changed', async () => {
    const screen = await render(<EditOrder />);
    expect(screen.isDisabled('edit.submit')).toBe(true);
    expect(screen.text()).toContain('edit.nothingChanged');
    await screen.type('order.notes', 'Dog, ring twice');
    await screen.toggle('order.addons.windows', true);
    expect(screen.text()).toContain('reschedule.newPrice');
    await screen.press('edit.submit');
    expect(mocked.editOrder).toHaveBeenCalledWith(7, { notes: 'Dog, ring twice', windows: true });
    expect(successFeedback).toHaveBeenCalled();
    expect(router.back).toHaveBeenCalled();
  });

  it('once the cleaner is on the way, only the details change', async () => {
    mocked.getOrder.mockResolvedValue(order({ status: 'on_the_way' }));
    const screen = await render(<EditOrder />);
    expect(screen.text()).toContain('edit.jobLocked');
    await screen.type('order.address', 'Abovyan 12, apt 7');
    await screen.press('edit.submit');
    expect(mocked.editOrder).toHaveBeenCalledWith(7, { address: 'Abovyan 12, apt 7' });
  });

  it('checks the phone and the address before saving', async () => {
    const screen = await render(<EditOrder />);
    await screen.type('auth.phone', '12');
    expect(screen.text()).toContain('errors.invalid_phone');
    expect(screen.isDisabled('edit.submit')).toBe(true);
    await screen.type('auth.phone', '');
    await screen.type('order.address', 'Ab');
    expect(screen.text()).toContain('edit.addressShort');
    expect(screen.isDisabled('edit.submit')).toBe(true);
  });

  it('shows a refusal and stays on the screen', async () => {
    mocked.editOrder.mockRejectedValueOnce(new ApiError('card_price_change', 409));
    const screen = await render(<EditOrder />);
    await screen.toggle('order.addons.windows', true);
    await screen.press('edit.submit');
    expect(screen.text()).toContain('errors.card_price_change');
    expect(router.back).not.toHaveBeenCalled();
  });
});
