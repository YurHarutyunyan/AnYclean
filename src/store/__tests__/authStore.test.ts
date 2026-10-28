// Session lifecycle: sign-out and account deletion end location sharing and drop the token.
import { api, setApiToken } from '@/lib/api';
import { saveToken } from '@/lib/tokenStorage';
import { stopTracking } from '@/lib/tracking';
import { useAuth } from '@/store/authStore';

const mockCalls: string[] = [];

jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { logout: jest.fn(async () => undefined), deleteAccount: jest.fn(async () => undefined), me: jest.fn() },
  setApiToken: jest.fn(),
  setUnauthorizedHandler: jest.fn(),
}));
jest.mock('@/lib/push', () => ({ disablePush: jest.fn(async () => undefined), forgetPush: jest.fn() }));
jest.mock('@/lib/tokenStorage', () => ({ loadToken: jest.fn(), saveToken: jest.fn(async () => undefined) }));
jest.mock('@/lib/tracking', () => ({ stopTracking: jest.fn(async () => void mockCalls.push('stopTracking')) }));

const user = { id: 1, name: 'Ani' } as never;

beforeEach(() => {
  jest.clearAllMocks();
  mockCalls.length = 0;
  (setApiToken as jest.Mock).mockImplementation((t) => void mockCalls.push(`token:${t}`));
  useAuth.setState({ user, status: 'ready' });
});

describe('signing out', () => {
  it('stops tracking before the token is dropped, then clears the token', async () => {
    await useAuth.getState().signOut();
    expect(stopTracking).toHaveBeenCalled();
    expect(mockCalls.indexOf('stopTracking')).toBeLessThan(mockCalls.indexOf('token:null'));
    expect(saveToken).toHaveBeenCalledWith(null);
    expect(useAuth.getState().user).toBeNull();
  });

  it('stops tracking when the account is deleted', async () => {
    await useAuth.getState().deleteAccount();
    expect(api.deleteAccount).toHaveBeenCalled();
    expect(stopTracking).toHaveBeenCalled();
    expect(useAuth.getState().user).toBeNull();
  });
});
