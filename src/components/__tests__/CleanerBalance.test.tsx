import type { CleanerBalance as Balance, CleanerJob } from '@shared/types';
import { CleanerBalance } from '@/components/CleanerBalance';
import { api, ApiError } from '@/lib/api';
import { jobEarnings, maskIban, normalizeIban, withdrawBlock } from '@/lib/earnings';
import { flush, render } from '@/test/render';

// Keys stand in for texts; the values are appended so the numbers can be checked.
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${Object.values(o).join(' ')}` : key),
    i18n: { language: 'en' },
  }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/haptics', () => ({ successFeedback: jest.fn() }));
// Loads once instead of polling.
jest.mock('@/lib/usePolling', () => ({
  usePolling: (load: () => void) => jest.requireActual('react').useEffect(() => void load(), []),
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { cleanerBalance: jest.fn(), setPayoutAccount: jest.fn(), requestPayout: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const base: Balance = {
  balance: 12_000,
  pending: 0,
  minPayout: 5_000,
  canWithdraw: true,
  payoutAccount: 'AM**************1234',
  entries: [],
};
const GOOD_IBAN = 'AM12 3456 7890 1234 5678';

const show = async (over: Partial<Balance> = {}) => {
  mocked.cleanerBalance.mockResolvedValue({ ...base, ...over });
  const screen = await render(<CleanerBalance />);
  await flush();
  return screen;
};

beforeEach(() => jest.resetAllMocks());

describe('CleanerBalance card', () => {
  it('shows a positive balance, the pending line and the entries', async () => {
    const screen = await show({
      pending: -1_500,
      entries: [
        { id: 3, orderId: 9, payoutId: null, kind: 'card_credit', amount: 17_000, note: '', at: '2026-10-01T08:00:00Z', price: 20_000, fee: 3_000, share: 17_000 },
        { id: 2, orderId: 8, payoutId: null, kind: 'cash_fee', amount: -1_500, note: '', at: '2026-10-01T06:00:00Z', price: 10_000, fee: 1_500, share: 8_500 },
        { id: 1, orderId: null, payoutId: 4, kind: 'payout', amount: -5_000, note: 'Payout #4', at: '2026-09-30T06:00:00Z', price: null, fee: null, share: null },
      ],
    });
    const text = screen.text();
    expect(text).toContain('12 000 ֏');
    expect(text).toContain('earnings.pending −1 500 ֏');
    expect(text).toContain('earnings.fee 3 000 ֏ 15');
    expect(text).toContain('earnings.share 17 000 ֏');
    expect(text).toContain('earnings.cashFee 1 500 ֏ 15');
    expect(text).toContain('earnings.kind.payout');
    expect(text).toContain('+17 000 ֏');
  });

  it('shows a negative balance with a minus sign', async () => {
    const screen = await show({ balance: -1_500, canWithdraw: false });
    expect(screen.text()).toContain('−1 500 ֏');
  });

  it('shows zero plainly, without a pending line', async () => {
    const screen = await show({ balance: 0, canWithdraw: false });
    expect(screen.text()).toContain('0 ֏');
    expect(screen.text()).not.toContain('earnings.pending');
    expect(screen.text()).toContain('earnings.empty');
  });

  it('shows the error with a retry when the balance cannot load', async () => {
    mocked.cleanerBalance.mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<CleanerBalance />);
    await flush();
    expect(screen.text()).toContain('errors.network');
  });
});

describe('Withdraw', () => {
  it.each([
    [{ balance: 1_000, canWithdraw: false }, 'belowMinimum'],
    [{ balance: -500, canWithdraw: false }, 'negative'],
    [{ payoutAccount: null, canWithdraw: false }, 'noAccount'],
    [{ canWithdraw: false }, 'pending'],
  ])('is disabled with a reason: %j', async (over, reason) => {
    const screen = await show(over);
    expect(screen.isDisabled('earnings.withdraw')).toBe(true);
    expect(screen.text()).toContain(`earnings.block.${reason}`);
  });

  it('asks to confirm with the amount and the masked account, then requests the payout', async () => {
    mocked.requestPayout.mockResolvedValue({ ...base, balance: 0, canWithdraw: false, payout: { id: 1, amount: 12_000 } });
    const screen = await show();
    await screen.press('earnings.withdraw');
    expect(screen.text()).toContain('earnings.confirm 12 000 ֏ AM**************1234');
    expect(mocked.requestPayout).not.toHaveBeenCalled();
    await screen.press('earnings.confirmWithdraw');
    expect(mocked.requestPayout).toHaveBeenCalledTimes(1);
    expect(screen.text()).toContain('earnings.requested 12 000 ֏');
  });

  it.each(['below_minimum', 'negative_balance', 'no_payout_account', 'payout_pending', 'too_many_requests'])(
    'tells about %s',
    async (code) => {
      mocked.requestPayout.mockRejectedValue(new ApiError(code, 409));
      const screen = await show();
      await screen.press('earnings.withdraw');
      await screen.press('earnings.confirmWithdraw');
      expect(screen.text()).toContain(`errors.${code}`);
    },
  );

  it('rejects a bad IBAN before asking the server, and saves a good one', async () => {
    mocked.setPayoutAccount.mockResolvedValue(base);
    const screen = await show({ payoutAccount: null, canWithdraw: false });
    await screen.type('earnings.iban', 'GB123');
    await screen.press('earnings.saveAccount');
    expect(mocked.setPayoutAccount).not.toHaveBeenCalled();
    expect(screen.text()).toContain('earnings.ibanInvalid');
    await screen.type('earnings.iban', GOOD_IBAN);
    await screen.press('earnings.saveAccount');
    expect(mocked.setPayoutAccount).toHaveBeenCalledWith('AM123456789012345678');
  });
});

describe('earnings helpers', () => {
  it('validates and masks an IBAN', () => {
    expect(normalizeIban(GOOD_IBAN)).toBe('AM123456789012345678');
    expect(normalizeIban('am12-3456-7890-1234-5678')).toBe('AM123456789012345678');
    expect(normalizeIban('AM1234')).toBeNull();
    expect(normalizeIban('GB123456789012345678')).toBeNull();
    expect(maskIban('AM123456789012345678')).toBe('AM**************5678');
  });

  it('picks the reason a withdrawal is blocked', () => {
    expect(withdrawBlock(base)).toBeNull();
    expect(withdrawBlock({ ...base, canWithdraw: false, balance: -1 })).toBe('negative');
  });

  const job = { apartmentSize: '1', deep: false, windows: false, scheduledAt: '2026-10-06T08:00:00Z' } as CleanerJob;
  it('works out the fee for a cash job from what she collects', () => {
    expect(jobEarnings({ ...job, cashToCollect: 20_000 })).toEqual({ cash: true, price: 20_000, fee: 3_000, share: 17_000, extraCash: 0 });
  });
  it('works out the share for a card job from its price', () => {
    const e = jobEarnings({ ...job, cashToCollect: 0 });
    expect(e.cash).toBe(false);
    expect(e.fee + e.share).toBe(e.price);
    expect(e.fee).toBe(Math.round(e.price * 0.15));
  });
});
