// Sign-outs that happened offline are finished on the server later.
import { ApiError, api } from '@/lib/api';
import { flushSignOuts, queueSignOut } from '@/lib/pendingSignOut';

let mockStored: string | null = null;
jest.mock('@/lib/tokenStorage', () => ({
  loadPendingSignOuts: jest.fn(async () => mockStored),
  savePendingSignOuts: jest.fn(async (json: string | null) => void (mockStored = json)),
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { logoutSession: jest.fn(), unregisterPushTokenFor: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

beforeEach(() => {
  mockStored = null;
  mocked.logoutSession.mockReset();
  mocked.unregisterPushTokenFor.mockReset();
});

it('ends the session and drops the push token with the old session, then forgets it', async () => {
  await queueSignOut({ token: 'old', pushToken: 'push-1' });
  expect(await flushSignOuts()).toBe(true);
  expect(mocked.unregisterPushTokenFor).toHaveBeenCalledWith('old', 'push-1');
  expect(mocked.logoutSession).toHaveBeenCalledWith('old');
  expect(mockStored).toBeNull();
});

it('keeps it queued while the server cannot be reached', async () => {
  mocked.unregisterPushTokenFor.mockRejectedValue(new ApiError('network', 0));
  await queueSignOut({ token: 'old', pushToken: 'push-1' });
  expect(await flushSignOuts()).toBe(false);
  expect(JSON.parse(mockStored!)).toEqual([{ token: 'old', pushToken: 'push-1' }]);

  mocked.unregisterPushTokenFor.mockResolvedValue(undefined);
  expect(await flushSignOuts()).toBe(true);
  expect(mockStored).toBeNull();
});

it('drops a session the server already ended (401) and goes on with the next', async () => {
  mocked.logoutSession.mockRejectedValueOnce(new ApiError('unauthorized', 401)).mockResolvedValue(undefined);
  await queueSignOut({ token: 'gone', pushToken: null });
  await queueSignOut({ token: 'other', pushToken: null });
  expect(await flushSignOuts()).toBe(true);
  expect(mocked.logoutSession).toHaveBeenCalledTimes(2);
  expect(mockStored).toBeNull();
});

it('ignores a corrupt queue', async () => {
  mockStored = 'not json';
  expect(await flushSignOuts()).toBe(true);
});
