// Where the card payment page sends the client back: straight on to the order, or home if the link is broken.
import { router } from 'expo-router';

import PaymentReturn from '@/app/payment-return';
import { render } from '@/test/render';

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));

beforeEach(() => jest.clearAllMocks());

describe('payment return', () => {
  it('goes to the order that was paid', async () => {
    mockParams = { order: '42' };
    await render(<PaymentReturn />);
    expect(router.dismissTo).toHaveBeenCalledWith({ pathname: '/order/[id]', params: { id: '42' } });
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'abc', '0', '-3', '1.5'])('goes home for a broken link (order=%p)', async (order) => {
    mockParams = order === undefined ? {} : { order };
    await render(<PaymentReturn />);
    expect(router.replace).toHaveBeenCalledWith('/');
    expect(router.dismissTo).not.toHaveBeenCalled();
  });
});
