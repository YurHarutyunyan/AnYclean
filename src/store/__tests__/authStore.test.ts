// Session lifecycle: sign-out and account deletion end location sharing and drop the token.
import { ApiError, api, setApiToken } from '@/lib/api';
import { flushSignOuts, queueSignOut } from '@/lib/pendingSignOut';
import { loadCachedUser, loadToken, saveCachedUser, saveToken } from '@/lib/tokenStorage';
import { stopTracking } from '@/lib/tracking';
import { retryDelay, useAuth } from '@/store/authStore';

const mockCalls: string[] = [];

jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: {
    logout: jest.fn(async () => undefined),
    deleteAccount: jest.fn(async () => undefined),
    me: jest.fn(),
    verifyCode: jest.fn(),
  },
  setApiToken: jest.fn(),
  getApiToken: jest.fn(() => 'session-1'),
  setUnauthorizedHandler: jest.fn(),
}));
jest.mock('@/lib/push', () => ({ takePushToken: jest.fn(() => 'push-1'), forgetPush: jest.fn() }));
jest.mock('@/lib/pendingSignOut', () => ({
  queueSignOut: jest.fn(async () => undefined),
  flushSignOuts: jest.fn(async () => true),
}));
jest.mock('@/lib/tokenStorage', () => ({
  loadToken: jest.fn(),
  saveToken: jest.fn(async () => undefined),
  loadCachedUser: jest.fn(async () => null),
  saveCachedUser: jest.fn(async () => undefined),
}));
jest.mock('@/lib/tracking', () => ({ stopTracking: jest.fn(async () => void mockCalls.push('stopTracking')) }));

const user = { id: 1, name: 'Ani' } as never;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockCalls.length = 0;
  (setApiToken as jest.Mock).mockImplementation((t) => void mockCalls.push(`token:${t}`));
  useAuth.setState({ user, status: 'ready', offline: false });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('signing out', () => {
  it('stops tracking before the token is dropped, then clears the token', async () => {
    await useAuth.getState().signOut();
    expect(stopTracking).toHaveBeenCalled();
    expect(mockCalls.indexOf('stopTracking')).toBeLessThan(mockCalls.indexOf('token:null'));
    expect(saveToken).toHaveBeenCalledWith(null);
    expect(saveCachedUser).toHaveBeenCalledWith(null);
    expect(useAuth.getState().user).toBeNull();
  });

  it('signs out at once while offline and queues ending the session and the push token', async () => {
    (flushSignOuts as jest.Mock).mockResolvedValue(false); // the server can't be reached
    await useAuth.getState().signOut();
    expect(queueSignOut).toHaveBeenCalledWith({ token: 'session-1', pushToken: 'push-1' });
    expect(useAuth.getState().user).toBeNull();
    expect(saveToken).toHaveBeenCalledWith(null);
    expect(flushSignOuts).toHaveBeenCalledTimes(1);
    // ...and tries again after a wait, until it gets through
    (flushSignOuts as jest.Mock).mockResolvedValue(true);
    await jest.advanceTimersByTimeAsync(retryDelay(0));
    expect(flushSignOuts).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(flushSignOuts).toHaveBeenCalledTimes(2);
  });

  it('stops tracking when the account is deleted', async () => {
    await useAuth.getState().deleteAccount();
    expect(saveCachedUser).toHaveBeenCalledWith(null);
    expect(api.deleteAccount).toHaveBeenCalled();
    expect(stopTracking).toHaveBeenCalled();
    expect(useAuth.getState().user).toBeNull();
  });
});

describe('the cached user', () => {
  it('is saved after signing in, without the token', async () => {
    (api.verifyCode as jest.Mock).mockResolvedValue({ token: 'new', user });
    await useAuth.getState().verify('091000000', '1234');
    expect(saveToken).toHaveBeenCalledWith('new');
    expect(saveCachedUser).toHaveBeenCalledWith(user);
  });
});

describe('launching offline', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (api.me as jest.Mock).mockReset();
    useAuth.setState({ user: null, status: 'loading' });
    (loadToken as jest.Mock).mockResolvedValue('saved');
    (loadCachedUser as jest.Mock).mockResolvedValue(null);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('opens signed in from the cached user, with the offline flag for the banner', async () => {
    (loadCachedUser as jest.Mock).mockResolvedValue(user);
    (api.me as jest.Mock).mockRejectedValue(new ApiError('network', 0));
    await useAuth.getState().bootstrap();
    expect(useAuth.getState()).toMatchObject({ user, status: 'ready', offline: true });
    expect(saveToken).not.toHaveBeenCalled();
  });

  it('refreshes the cache and drops the banner when the server answers', async () => {
    const fresh = { id: 1, name: 'Ani K.' } as never;
    (loadCachedUser as jest.Mock).mockResolvedValue(user);
    (api.me as jest.Mock).mockRejectedValueOnce(new ApiError('network', 0)).mockResolvedValueOnce({ user: fresh });
    await useAuth.getState().bootstrap();
    await jest.advanceTimersByTimeAsync(retryDelay(0));
    expect(useAuth.getState()).toMatchObject({ user: fresh, offline: false });
    expect(saveCachedUser).toHaveBeenLastCalledWith(fresh);
  });

  it('does not use the cache without a saved token', async () => {
    (loadToken as jest.Mock).mockResolvedValue(null);
    (loadCachedUser as jest.Mock).mockResolvedValue(user);
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().user).toBeNull();
  });

  it('keeps the saved session and shows the offline state, not the sign-in screen', async () => {
    (loadCachedUser as jest.Mock).mockResolvedValue(null);
    (api.me as jest.Mock).mockRejectedValue(new ApiError('network', 0));
    await useAuth.getState().bootstrap();
    expect(useAuth.getState()).toMatchObject({ user: null, status: 'ready', offline: true });
    expect(saveToken).not.toHaveBeenCalled();
    expect(setApiToken).not.toHaveBeenCalledWith(null);
  });

  it('retries with a growing wait and signs in once the server answers', async () => {
    (api.me as jest.Mock)
      .mockRejectedValueOnce(new ApiError('network', 0))
      .mockRejectedValueOnce(new ApiError('network', 0))
      .mockResolvedValueOnce({ user });
    await useAuth.getState().bootstrap();
    await jest.advanceTimersByTimeAsync(retryDelay(0));
    expect(api.me).toHaveBeenCalledTimes(2);
    expect(useAuth.getState().offline).toBe(true);
    await jest.advanceTimersByTimeAsync(retryDelay(1) - 1);
    expect(api.me).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(api.me).toHaveBeenCalledTimes(3);
    expect(useAuth.getState()).toMatchObject({ user, offline: false });
  });

  it('only a real 401 signs out', async () => {
    (api.me as jest.Mock).mockRejectedValue(new ApiError('unauthorized', 401));
    await useAuth.getState().bootstrap();
    expect(useAuth.getState()).toMatchObject({ user: null, status: 'ready', offline: false });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(api.me).toHaveBeenCalledTimes(1);
  });

  it('waits 2 s, 4 s, 8 s ... at most 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(retryDelay)).toEqual([2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });
});
