// Shares the cleaner's position with the client while she is on her way: from "I'm on my way" until she starts.
// With the "Always" permission the phone keeps sending in the background (Android shows a notification while it
// does); without it, only while the app is open. The server answers `not_on_the_way` once the job has moved on or
// changed hands, and sending stops. On web (and Expo Go) there is no background task: open-app only.
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import { ApiError, api, hasApiToken, setApiToken } from '@/lib/api';
import i18n from '@/i18n';
import { loadToken } from '@/lib/tokenStorage';

const TASK = 'havaqarar-on-the-way';
const isWeb = process.env.EXPO_OS === 'web';
/** How often the phone reports, at most (it also waits for 30 m of movement). */
const EVERY_MS = 20_000;

/** `background`: keeps going with the phone locked; `foreground`: only while the app is open; `off`: no permission. */
export type TrackingMode = 'background' | 'foreground' | 'off';

let foreground: Location.LocationSubscription | null = null;
let mode: TrackingMode = 'off';

async function send(coords: { latitude: number; longitude: number }) {
  try {
    // The OS may wake the app for this task before the session is loaded.
    if (!hasApiToken()) setApiToken(await loadToken());
    if (!hasApiToken()) {
      // Signed out (or the session is gone) while the task still runs: stop it and its notification.
      await stopTracking();
      return;
    }
    await api.reportPosition(coords.latitude, coords.longitude);
  } catch (err) {
    if (err instanceof ApiError && (err.code === 'not_on_the_way' || err.status === 401)) await stopTracking();
  }
}

// Must be defined when the app's JavaScript loads (also when the OS starts it in the background for the task).
if (!isWeb) {
  TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({ data, error }) => {
    if (error || !data?.locations?.length) return;
    await send(data.locations[data.locations.length - 1].coords);
  });
}

// Start, stop and sync run one at a time: the jobs screen calls them from a handler and a poll, and two at once
// would show two permission prompts and leave a second location subscription running.
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

async function start(): Promise<TrackingMode> {
  try {
    const fg = await Location.requestForegroundPermissionsAsync();
    if (!fg.granted) return (mode = 'off');
    if (!isWeb && (await TaskManager.isAvailableAsync())) {
      const bg = await Location.requestBackgroundPermissionsAsync().catch(() => null);
      if (bg?.granted) {
        if (!(await Location.hasStartedLocationUpdatesAsync(TASK))) {
          await Location.startLocationUpdatesAsync(TASK, {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: EVERY_MS,
            distanceInterval: 30,
            showsBackgroundLocationIndicator: true,
            pausesUpdatesAutomatically: false,
            foregroundService: {
              notificationTitle: i18n.t('tracking.notificationTitle'),
              notificationBody: i18n.t('tracking.notificationBody'),
            },
          });
        }
        return (mode = 'background');
      }
    }
    if (!foreground) {
      foreground = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.Balanced, timeInterval: EVERY_MS, distanceInterval: 30 },
        (l) => void send(l.coords),
      );
    }
    return (mode = 'foreground');
  } catch {
    return (mode = 'off');
  }
}

async function stop() {
  foreground?.remove();
  foreground = null;
  mode = 'off';
  if (!isWeb && (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false))) {
    await Location.stopLocationUpdatesAsync(TASK).catch(() => {});
  }
}

async function sync(onTheWay: boolean): Promise<TrackingMode> {
  if (onTheWay) return mode === 'off' ? start() : mode;
  if (mode !== 'off' || (!isWeb && (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false)))) {
    await stop();
  }
  return 'off';
}

/** Starts sharing; asks for the permissions the first time. Returns how it could start. */
export const startTracking = () => serialized(start);

export const stopTracking = () => serialized(stop);

/** Shares while she has a job on the way (after a restart too), stops when she has none. */
export const syncTracking = (onTheWay: boolean) => serialized(() => sync(onTheWay));
