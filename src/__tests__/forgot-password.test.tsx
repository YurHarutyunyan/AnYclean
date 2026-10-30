import { router } from 'expo-router';

import ForgotPassword from '@/app/forgot-password';
import { ApiError, api } from '@/lib/api';
import { flush, render } from '@/test/render';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ru' } }),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/components/LanguageToggle', () => ({ LanguageToggle: () => null }));
jest.mock('@/components/Ararat', () => ({ Ararat: () => null }));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { forgotPassword: jest.fn() },
}));
const mockResetPassword = jest.fn();
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: object) => unknown) => select({ resetPassword: mockResetPassword }),
}));

const forgotPassword = api.forgotPassword as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  forgotPassword.mockResolvedValue({ resendAfter: 60 });
  mockResetPassword.mockResolvedValue(undefined);
});

async function toCodeStep() {
  const screen = await render(<ForgotPassword />);
  await screen.type('auth.email', 'me@example.com');
  await screen.press('forgot.sendCode');
  return screen;
}

describe('forgot password', () => {
  it('says it needs an email on the account and offers the Telegram code instead', async () => {
    const screen = await render(<ForgotPassword />);
    expect(screen.text()).toContain('forgot.subtitle');
    await screen.pressText('forgot.useCode');
    expect(router.replace).toHaveBeenCalledWith('/login');
  });

  it('asks for a valid email before sending anything', async () => {
    const screen = await render(<ForgotPassword />);
    await screen.type('auth.email', 'not-an-email');
    await screen.press('forgot.sendCode');
    expect(forgotPassword).not.toHaveBeenCalled();
    expect(screen.text()).toContain('errors.invalid_email');
  });

  it('emails the code in the app language and moves to the code step', async () => {
    const screen = await toCodeStep();
    expect(forgotPassword).toHaveBeenCalledWith('me@example.com', 'ru');
    expect(screen.has('forgot.reset')).toBe(true);
    expect(screen.has('forgot.newPassword')).toBe(true);
    // The countdown holds back "send again" right after sending.
    expect(screen.text()).toContain('auth.resendIn');
  });

  it('shows the server error and stays on the email step', async () => {
    forgotPassword.mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<ForgotPassword />);
    await screen.type('auth.email', 'me@example.com');
    await screen.press('forgot.sendCode');
    expect(screen.text()).toContain('errors.network');
    expect(screen.has('forgot.sendCode')).toBe(true);
  });

  it('does not send twice when the keyboard key is pressed during a request', async () => {
    let finish!: (v: { resendAfter: number }) => void;
    forgotPassword.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const screen = await render(<ForgotPassword />);
    await screen.type('auth.email', 'me@example.com');
    await screen.submitField('auth.email');
    await screen.submitField('auth.email');
    expect(forgotPassword).toHaveBeenCalledTimes(1);
    finish({ resendAfter: 60 });
    await flush();
  });

  it('says the code is incomplete instead of doing nothing', async () => {
    const screen = await toCodeStep();
    await screen.type('forgot.newPassword', 'longenough1');
    await screen.type('auth.code', '123');
    await screen.press('forgot.reset');
    expect(mockResetPassword).not.toHaveBeenCalled();
    expect(screen.text()).toContain('errors.code_incomplete');
  });

  it('rejects a short password', async () => {
    const screen = await toCodeStep();
    await screen.type('auth.code', '123456');
    await screen.type('forgot.newPassword', 'short');
    await screen.press('forgot.reset');
    expect(mockResetPassword).not.toHaveBeenCalled();
    expect(screen.text()).toContain('errors.weak_password');
  });

  it('sets the new password with the digits of the code', async () => {
    const screen = await toCodeStep();
    await screen.type('auth.code', '123 456');
    await screen.type('forgot.newPassword', 'longenough1');
    await screen.press('forgot.reset');
    expect(mockResetPassword).toHaveBeenCalledWith('me@example.com', '123456', 'longenough1');
  });

  it('shows a wrong code from the server and lets the user try again', async () => {
    mockResetPassword.mockRejectedValueOnce(new ApiError('invalid_code', 400));
    const screen = await toCodeStep();
    await screen.type('auth.code', '123456');
    await screen.type('forgot.newPassword', 'longenough1');
    await screen.press('forgot.reset');
    expect(screen.text()).toContain('errors.invalid_code');
    await screen.press('forgot.reset');
    expect(mockResetPassword).toHaveBeenCalledTimes(2);
  });

  it('goes back to the email step to fix a typo', async () => {
    const screen = await toCodeStep();
    await screen.pressText('forgot.changeEmail');
    expect(screen.has('forgot.sendCode')).toBe(true);
  });

  it('goes back to sign in', async () => {
    const screen = await render(<ForgotPassword />);
    await screen.pressText('auth.backToSignIn');
    expect(router.back).toHaveBeenCalled();
  });
});
