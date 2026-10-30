// The Profile's payment card: none, saved, the add form's checks, saving and removing.
import { CardSection } from '@/components/CardSection';
import { ApiError, api } from '@/lib/api';
import { formatCardNumber, formatExpiry, validateCard } from '@/lib/card';
import { flush, render } from '@/test/render';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { getCard: jest.fn(), saveCard: jest.fn(), removeCard: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const visa = { brand: 'visa', last4: '4242', expMonth: 8, expYear: 2029 };
const year = String((new Date().getFullYear() + 3) % 100).padStart(2, '0');

beforeEach(() => {
  jest.clearAllMocks();
  mocked.getCard.mockResolvedValue({ card: null });
});

async function openForm() {
  const screen = await render(<CardSection />);
  await flush();
  await screen.pressText('card.add');
  return screen;
}

async function fill(screen: Awaited<ReturnType<typeof render>>, number = '4242424242424242', expiry = `08${year}`, cvc = '123') {
  await screen.type('card.number', number);
  await screen.type('card.expiry', expiry);
  await screen.type('card.cvc', cvc);
}

it('shows no card and an Add button when none is saved', async () => {
  const screen = await render(<CardSection />);
  await flush();
  expect(screen.text()).toContain('card.none');
  expect(screen.text()).toContain('card.add');
});

it('shows the saved card and removes it', async () => {
  mocked.getCard.mockResolvedValue({ card: visa });
  mocked.removeCard.mockResolvedValue(undefined);
  const screen = await render(<CardSection />);
  await flush();
  expect(screen.text()).toContain('card.saved');
  await screen.pressText('card.remove');
  await flush();
  expect(mocked.removeCard).toHaveBeenCalledTimes(1);
  expect(screen.text()).toContain('card.none');
});

it('formats the number and expiry as the client types', () => {
  expect(formatCardNumber('4242424242424242')).toBe('4242 4242 4242 4242');
  expect(formatCardNumber('42a4')).toBe('424');
  expect(formatExpiry('0829')).toBe('08/29');
  expect(formatExpiry('1')).toBe('1');
});

it('checks the number, expiry and CVC before sending anything', async () => {
  const screen = await openForm();
  expect(screen.text()).toContain('card.testHint');
  await fill(screen, '4242 4242 4242 4241', '1329', '12');
  await screen.pressText('card.save');
  expect(mocked.saveCard).not.toHaveBeenCalled();
  expect(screen.text()).toContain('errors.invalid_card');
  expect(screen.text()).toContain('errors.invalid_card_expiry');
  expect(screen.text()).toContain('errors.invalid_card_cvc');
  expect(validateCard('4242424242424242', '01/20', '123').expiry).toBe('card_expired');
  expect(validateCard('4242424242424242', '08/99', '123')).toEqual({});
});

it('sends the card once, shows the saved card and clears the form', async () => {
  mocked.saveCard.mockResolvedValue(visa);
  const screen = await openForm();
  await fill(screen);
  await screen.pressText('card.save');
  await flush();
  expect(mocked.saveCard).toHaveBeenCalledTimes(1);
  expect(mocked.saveCard).toHaveBeenCalledWith({
    number: '4242 4242 4242 4242',
    expMonth: 8,
    expYear: 2000 + Number(year),
    cvc: '123',
  });
  expect(screen.text()).toContain('card.saved');
  expect(screen.has('card.number')).toBe(false);
});

it('shows the server error, like the test-only refusal, and drops the CVC', async () => {
  mocked.saveCard.mockRejectedValue(new ApiError('card_test_only', 400));
  const screen = await openForm();
  await fill(screen, '4111111111111111');
  await screen.pressText('card.save');
  await flush();
  expect(screen.text()).toContain('errors.card_test_only');
  expect(screen.has('card.number')).toBe(true);
  // The CVC must be typed again.
  await screen.pressText('card.save');
  expect(mocked.saveCard).toHaveBeenCalledTimes(1);
  expect(screen.text()).toContain('errors.invalid_card_cvc');
});

it('ignores a second tap on Save while the first is in flight', async () => {
  let done: (v: unknown) => void = () => {};
  mocked.saveCard.mockReturnValue(new Promise((r) => (done = r)));
  const screen = await openForm();
  await fill(screen);
  await screen.pressText('card.save');
  await screen.pressText('card.save').catch(() => {});
  expect(mocked.saveCard).toHaveBeenCalledTimes(1);
  done(visa);
  await flush();
});
