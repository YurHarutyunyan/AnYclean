// Registration of this phone for push notifications: permission, the EAS project id, the server calls.
import * as Notifications from 'expo-notifications';

import { api } from '@/lib/api';
import { enablePush, forgetPush, notificationTarget, takePushToken } from '@/lib/push';

const mockConstants = { expoConfig: { extra: {} as Record<string, unknown> }, easConfig: null };
// Read lazily: the imports below are hoisted above this file's variables.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return mockConstants.expoConfig;
    },
    easConfig: null,
  },
}));

const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
}));

jest.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 6 },
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(async () => ({ type: 'expo', data: 'ExponentPushToken[abc]' })),
  getLastNotificationResponse: jest.fn(() => null),
  clearLastNotificationResponse: jest.fn(),
  dismissAllNotificationsAsync: jest.fn(async () => undefined),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock('expo-router', () => ({ router: { push: jest.fn() }, usePathname: () => '/' }));

jest.mock('@/lib/api', () => ({
  api: { registerPushToken: jest.fn(async () => undefined), unregisterPushToken: jest.fn(async () => undefined) },
}));

jest.mock('@/i18n', () => ({
  __esModule: true,
  default: { t: (key: string) => key },
  currentLanguage: () => mockLanguage,
}));
let mockLanguage = 'ru';

const N = jest.mocked(Notifications);
const register = jest.mocked(api.registerPushToken);

const granted = { granted: true, canAskAgain: true, status: 'granted' };
const undetermined = { granted: false, canAskAgain: true, status: 'undetermined' };

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  forgetPush();
  mockLanguage = 'ru';
  mockConstants.expoConfig.extra = { eas: { projectId: 'project-1' } };
});

it('skips registration, without asking or crashing, while there is no EAS project id', async () => {
  mockConstants.expoConfig.extra = {};
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  await enablePush({ ask: true });
  await enablePush({ ask: true });
  expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(info).toHaveBeenCalledTimes(1);
  info.mockRestore();
});

it('registers the token with the app language when notifications are allowed', async () => {
  N.getPermissionsAsync.mockResolvedValue(granted as never);
  await enablePush();
  expect(N.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'project-1' });
  expect(register).toHaveBeenCalledWith('ExponentPushToken[abc]', 'ru');

  // Same token and language: nothing to tell the server. A new language: registered again.
  await enablePush();
  expect(register).toHaveBeenCalledTimes(1);
  mockLanguage = 'hy';
  await enablePush();
  expect(register).toHaveBeenLastCalledWith('ExponentPushToken[abc]', 'hy');
});

it('asks for permission only when told to, and only once per phone', async () => {
  N.getPermissionsAsync.mockResolvedValue(undetermined as never);
  N.requestPermissionsAsync.mockResolvedValue(granted as never);
  await enablePush();
  expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();

  await enablePush({ ask: true });
  expect(N.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledTimes(1);

  forgetPush();
  N.requestPermissionsAsync.mockClear();
  await enablePush({ ask: true });
  expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
});

it('does not register when the client says no', async () => {
  N.getPermissionsAsync.mockResolvedValue(undetermined as never);
  N.requestPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false, status: 'denied' } as never);
  await enablePush({ ask: true });
  expect(register).not.toHaveBeenCalled();
});

it('never throws when registering fails', async () => {
  N.getPermissionsAsync.mockResolvedValue(granted as never);
  register.mockRejectedValueOnce(new Error('offline'));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  await expect(enablePush()).resolves.toBeUndefined();
  warn.mockRestore();
});

it('hands over the registered token for sign-out, once', async () => {
  N.getPermissionsAsync.mockResolvedValue(granted as never);
  await enablePush();
  expect(takePushToken()).toBe('ExponentPushToken[abc]');
  expect(takePushToken()).toBeNull();
});

it('clears delivered notifications when the session ends', () => {
  forgetPush();
  expect(N.dismissAllNotificationsAsync).toHaveBeenCalled();
});

describe('tapped notifications', () => {
  it('opens the order', () => {
    expect(notificationTarget({ orderId: 7 }, '/')).toEqual({ pathname: '/order/[id]', params: { id: '7' } });
  });

  it('does not stack the same order on itself', () => {
    expect(notificationTarget({ orderId: 7 }, '/order/7')).toBeNull();
    expect(notificationTarget({ orderId: 7 }, '/order/8')).not.toBeNull();
  });

  it('opens the cleaner screen once', () => {
    expect(notificationTarget({ url: '/cleaner' }, '/')).toBe('/cleaner');
    expect(notificationTarget({ url: '/cleaner' }, '/cleaner')).toBeNull();
  });

  it('ignores anything else', () => {
    expect(notificationTarget({ orderId: 'x' }, '/')).toBeNull();
    expect(notificationTarget(undefined, '/')).toBeNull();
  });
});
