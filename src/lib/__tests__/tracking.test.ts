// Location sharing: concurrent start/sync calls run one at a time.
import * as Location from 'expo-location';

import { stopTracking, syncTracking } from '@/lib/tracking';

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(),
  requestBackgroundPermissionsAsync: jest.fn(),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  startLocationUpdatesAsync: jest.fn(),
  stopLocationUpdatesAsync: jest.fn(),
  watchPositionAsync: jest.fn(),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn(), isAvailableAsync: jest.fn(async () => false) }));
jest.mock('@/lib/api', () => ({
  ApiError: class {},
  api: { reportPosition: jest.fn() },
  hasApiToken: jest.fn(() => true),
  setApiToken: jest.fn(),
}));
jest.mock('@/lib/tokenStorage', () => ({ loadToken: jest.fn() }));
jest.mock('@/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

const remove = jest.fn();
let releasePermission: (granted: boolean) => void;

beforeEach(async () => {
  await stopTracking();
  jest.clearAllMocks();
  (Location.requestForegroundPermissionsAsync as jest.Mock).mockImplementation(
    () => new Promise((resolve) => (releasePermission = (granted) => resolve({ granted }))),
  );
  (Location.watchPositionAsync as jest.Mock).mockResolvedValue({ remove });
});

describe('syncTracking', () => {
  it('asks for permission and subscribes once when called twice at the same time', async () => {
    const first = syncTracking(true);
    const second = syncTracking(true);
    await Promise.resolve();
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    releasePermission(true);
    await expect(first).resolves.toBe('foreground');
    await expect(second).resolves.toBe('foreground');
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  });

  it('stops after a start that was still waiting for the permission prompt', async () => {
    const started = syncTracking(true);
    const stopped = syncTracking(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    releasePermission(true);
    await started;
    await expect(stopped).resolves.toBe('off');
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
