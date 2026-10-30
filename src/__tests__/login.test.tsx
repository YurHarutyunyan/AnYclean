import { router } from 'expo-router';

import Login from '@/app/login';
import { ApiError, api } from '@/lib/api';
import { flush, render } from '@/test/render';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/components/LanguageToggle', () => ({ LanguageToggle: () => null }));
jest.mock('@/components/Ararat', () => ({ Ararat: () => null }));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/legal', () => ({ openLegal: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { requestCode: jest.fn() },
}));
const mockStore = { verify: jest.fn(), signInWithPassword: jest.fn(), register: jest.fn() };
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: object) => unknown) => select(mockStore),
}));

const requestCode = api.requestCode as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  requestCode.mockResolvedValue({ resendAfter: 60 });
  mockStore.verify.mockResolvedValue(undefined);
  mockStore.signInWithPassword.mockResolvedValue(undefined);
  mockStore.register.mockResolvedValue(undefined);
});

describe('login: code mode', () => {
  it('starts on the phone step with the other ways to sign in offered', async () => {
    const screen = await render(<Login />);
    expect(screen.has('auth.getCode')).toBe(true);
    expect(screen.text()).toContain('auth.usePassword');
    expect(screen.text()).toContain('auth.createWithPassword');
  });

  it('refuses an invalid phone number without calling the server', async () => {
    const screen = await render(<Login />);
    await screen.type('auth.phone', '123');
    await screen.press('auth.getCode');
    expect(requestCode).not.toHaveBeenCalled();
    expect(screen.text()).toContain('errors.invalid_phone');
  });

  it('shows a network error and stays on the phone step', async () => {
    requestCode.mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<Login />);
    await screen.type('auth.phone', '+37491123456');
    await screen.press('auth.getCode');
    expect(screen.text()).toContain('errors.network');
    expect(screen.has('auth.getCode')).toBe(true);
  });

  it('sends the code, then signs in as soon as the sixth digit is typed', async () => {
    const screen = await render(<Login />);
    await screen.type('auth.phone', '+37491123456');
    await screen.press('auth.getCode');
    expect(requestCode).toHaveBeenCalledWith('+37491123456');
    expect(screen.has('auth.confirm')).toBe(true);

    await screen.type('auth.code', '12345');
    expect(mockStore.verify).not.toHaveBeenCalled();
    await screen.type('auth.code', '123 456');
    expect(mockStore.verify).toHaveBeenCalledWith('+37491123456', '123456', undefined);
  });

  it('checks the code once even if the change event fires twice', async () => {
    let finish!: () => void;
    mockStore.verify.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const screen = await render(<Login />);
    await screen.type('auth.phone', '+37491123456');
    await screen.press('auth.getCode');
    await screen.type('auth.code', '123456');
    await screen.type('auth.code', '123456');
    expect(mockStore.verify).toHaveBeenCalledTimes(1);
    finish();
    await flush();
  });

  it('tells the user when Confirm is pressed before all digits are in', async () => {
    const screen = await render(<Login />);
    await screen.type('auth.phone', '+37491123456');
    await screen.press('auth.getCode');
    await screen.type('auth.code', '123');
    await screen.press('auth.confirm');
    expect(mockStore.verify).not.toHaveBeenCalled();
    expect(screen.text()).toContain('errors.code_incomplete');
  });

  it('shows a wrong code and allows another try', async () => {
    mockStore.verify.mockRejectedValueOnce(new ApiError('invalid_code', 400));
    const screen = await render(<Login />);
    await screen.type('auth.phone', '+37491123456');
    await screen.press('auth.getCode');
    await screen.type('auth.code', '111111');
    expect(screen.text()).toContain('errors.invalid_code');
    await screen.type('auth.code', '222222');
    expect(mockStore.verify).toHaveBeenLastCalledWith('+37491123456', '222222', undefined);
  });

  it('asks a new user for a name and signs in with it', async () => {
    mockStore.verify.mockRejectedValueOnce(new ApiError('name_required', 400));
    const screen = await render(<Login />);
    await screen.type('auth.phone', '+37491123456');
    await screen.press('auth.getCode');
    await screen.type('auth.code', '123456');
    expect(screen.has('auth.name')).toBe(true);

    await screen.press('auth.createAccount');
    expect(screen.text()).toContain('errors.name_required');
    expect(mockStore.verify).toHaveBeenCalledTimes(1);

    await screen.type('auth.name', '  Anna ');
    await screen.press('auth.createAccount');
    expect(mockStore.verify).toHaveBeenLastCalledWith('+37491123456', '123456', 'Anna');
  });

  it('goes back to the phone step to change the number', async () => {
    const screen = await render(<Login />);
    await screen.type('auth.phone', '+37491123456');
    await screen.press('auth.getCode');
    await screen.pressText('auth.changeNumber');
    expect(screen.has('auth.getCode')).toBe(true);
  });
});

describe('login: password mode', () => {
  const open = async () => {
    const screen = await render(<Login />);
    await screen.pressText('auth.usePassword');
    return screen;
  };

  it('asks for a name or email and the password before signing in', async () => {
    const screen = await open();
    expect(screen.has('auth.login')).toBe(true);
    await screen.press('auth.signIn');
    expect(mockStore.signInWithPassword).not.toHaveBeenCalled();
    expect(screen.text()).toContain('errors.login_required');
    expect(screen.text()).toContain('errors.password_required');
  });

  it('signs in with a name, as typed', async () => {
    const screen = await open();
    await screen.type('auth.login', ' Anna P ');
    await screen.type('auth.password', 'secret-pass');
    await screen.press('auth.signIn');
    expect(mockStore.signInWithPassword).toHaveBeenCalledWith('Anna P', 'secret-pass');
  });

  it('signs in with an email and password', async () => {
    const screen = await open();
    await screen.type('auth.login', 'anna@example.com');
    await screen.type('auth.password', 'secret-pass');
    await screen.press('auth.signIn');
    expect(mockStore.signInWithPassword).toHaveBeenCalledWith('anna@example.com', 'secret-pass');
  });

  it('does not sign in twice when the keyboard key is pressed again', async () => {
    let finish!: () => void;
    mockStore.signInWithPassword.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const screen = await open();
    await screen.type('auth.login', 'anna@example.com');
    await screen.type('auth.password', 'secret-pass');
    await screen.submitField('auth.password');
    await screen.submitField('auth.password');
    expect(mockStore.signInWithPassword).toHaveBeenCalledTimes(1);
    finish();
    await flush();
  });

  it('shows a wrong password and then the way to reset it', async () => {
    mockStore.signInWithPassword.mockRejectedValue(new ApiError('wrong_password', 401));
    const screen = await open();
    await screen.type('auth.login', 'anna@example.com');
    await screen.type('auth.password', 'bad-pass');
    await screen.press('auth.signIn');
    expect(screen.text()).toContain('errors.wrong_password');
    await screen.pressText('auth.forgotPassword');
    expect(router.push).toHaveBeenCalledWith('/forgot-password');
  });

  it('offers to create the account when the email is unknown', async () => {
    mockStore.signInWithPassword.mockRejectedValue(new ApiError('no_account', 404));
    const screen = await open();
    await screen.type('auth.login', 'new@example.com');
    await screen.type('auth.password', 'secret-pass');
    await screen.press('auth.signIn');
    await screen.pressText('auth.createThisAccount');
    expect(screen.has('auth.createAccount')).toBe(true);
  });
});

describe('login: register mode', () => {
  const open = async () => {
    const screen = await render(<Login />);
    await screen.pressText('auth.createWithPassword');
    return screen;
  };

  it('asks only for the name, the password and its repeat', async () => {
    const screen = await open();
    for (const label of ['auth.name', 'auth.password', 'auth.repeatPassword']) expect(screen.has(label)).toBe(true);
    for (const label of ['auth.email', 'auth.phone']) expect(screen.has(label)).toBe(false);
  });

  it('needs a valid name, a long enough password and the same password twice', async () => {
    const screen = await open();
    await screen.press('auth.createAccount');
    expect(mockStore.register).not.toHaveBeenCalled();
    for (const error of ['errors.name_required', 'errors.password_required']) expect(screen.text()).toContain(error);
    await screen.type('auth.name', 'a@b');
    await screen.type('auth.password', 'short');
    await screen.press('auth.createAccount');
    expect(screen.text()).toContain('errors.invalid_name');
    expect(screen.text()).toContain('errors.weak_password');
    await screen.type('auth.name', 'Anna');
    await screen.type('auth.password', 'long-enough-1');
    await screen.type('auth.repeatPassword', 'long-enough-2');
    await screen.press('auth.createAccount');
    expect(screen.text()).toContain('errors.password_mismatch');
    expect(mockStore.register).not.toHaveBeenCalled();
  });

  it('creates the account with the trimmed name once the passwords match', async () => {
    const screen = await open();
    await screen.type('auth.name', '  Anna   P ');
    await screen.type('auth.password', 'long-enough-1');
    await screen.type('auth.repeatPassword', 'long-enough-1');
    await screen.press('auth.createAccount');
    expect(mockStore.register).toHaveBeenCalledWith('Anna P', 'long-enough-1');
  });

  it('shows a taken name and stays on the form', async () => {
    mockStore.register.mockRejectedValue(new ApiError('name_taken', 409));
    const screen = await open();
    await screen.type('auth.name', 'Anna');
    await screen.type('auth.password', 'long-enough-1');
    await screen.type('auth.repeatPassword', 'long-enough-1');
    await screen.press('auth.createAccount');
    expect(screen.text()).toContain('errors.name_taken');
    expect(screen.has('auth.createAccount')).toBe(true);
  });
});
