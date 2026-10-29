import Account from '@/app/account';
import { openSupport } from '@/lib/legal';
import { flush, render } from '@/test/render';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn() }, Stack: { Screen: () => null } }));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/legal', () => ({ openLegal: jest.fn(), openSupport: jest.fn() }));
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: object) => unknown) =>
    select({ user: { id: 'u1', name: 'Anna', phone: '091000000', hasPassword: false }, signOut: jest.fn() }),
}));

it('opens the support page from "Help and contact"', async () => {
  const screen = await render(<Account />);
  await screen.press('account.helpContact');
  await flush();
  expect(openSupport).toHaveBeenCalledTimes(1);
});
