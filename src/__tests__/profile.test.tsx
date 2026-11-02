import { router } from 'expo-router';

import Account from '@/app/account';
import Profile from '@/app/(tabs)/profile';
import { openLegal, openSupport } from '@/lib/legal';
import { flush, render } from '@/test/render';

const mockSignOut = jest.fn();
let mockUser: object | null = { id: 'u1', name: 'Anna', phone: '091000000', hasPassword: false };

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), navigate: jest.fn() }, Redirect: jest.fn(() => null) }));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/CardSection', () => {
  const { createElement } = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return { CardSection: () => createElement(Text, null, 'card-section') };
});
jest.mock('@/lib/legal', () => ({ openLegal: jest.fn(), openSupport: jest.fn() }));
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: object) => unknown) =>
    select({
      user: mockUser,
      signOut: mockSignOut,
      deleteAccount: jest.fn(),
    }),
}));

it('shows the name and phone, and opens the support page from "Help and contact"', async () => {
  const screen = await render(<Profile />);
  expect(screen.text()).toContain('Anna');
  expect(screen.text()).toContain('091000000');
  await screen.press('account.helpContact');
  await flush();
  expect(openSupport).toHaveBeenCalledTimes(1);
});

it('shows the payment card section to a signed-in client', async () => {
  const screen = await render(<Profile />);
  expect(screen.text()).toContain('card-section');
});

it('opens the legal pages, the cleaner screen, and signs out', async () => {
  const screen = await render(<Profile />);
  await screen.pressText('account.terms');
  expect(openLegal).toHaveBeenCalledWith('terms');
  await screen.pressText('account.workAsCleaner');
  expect(router.push).toHaveBeenCalledWith('/cleaner');
  await screen.pressText('auth.logout');
  expect(mockSignOut).toHaveBeenCalled();
  await flush();
  expect(router.navigate).toHaveBeenCalledWith('/'); // signed out: Home, as a guest
});

it('asks twice before deleting the account', async () => {
  const screen = await render(<Profile />);
  expect(screen.text()).not.toContain('account.deleteTitle');
  await screen.pressText('account.delete');
  expect(screen.text()).toContain('account.deleteTitle');
});

it('keeps /account working by redirecting to the Profile tab', async () => {
  const { Redirect } = jest.requireMock('expo-router');
  await render(<Account />);
  expect(Redirect.mock.calls[0][0]).toEqual({ href: '/profile' });
});

describe('as a guest', () => {
  beforeEach(() => {
    mockUser = null;
  });
  afterEach(() => {
    mockUser = { id: 'u1', name: 'Anna', phone: '091000000', hasPassword: false };
  });

  it('shows the guest card with the sign-in link, help and the legal pages, and no account actions', async () => {
    const screen = await render(<Profile />);
    expect(screen.text()).toContain('guest.title');
    expect(screen.text()).toContain('guest.profileNote');
    expect(screen.text()).toContain('account.terms');
    expect(screen.text()).toContain('account.helpContact');
    expect(screen.text()).not.toContain('auth.logout');
    expect(screen.text()).not.toContain('account.delete');
    expect(screen.text()).not.toContain('account.workAsCleaner');
    expect(screen.text()).not.toContain('card-section');
    await screen.press('guest.action');
    expect(router.push).toHaveBeenCalledWith('/login');
  });
});
