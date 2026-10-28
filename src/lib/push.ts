import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications';
import { type Href, router, usePathname } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useRef } from 'react';

import i18n, { currentLanguage } from '@/i18n';
import { api } from '@/lib/api';

// Push notifications about the client's orders (cleaner assigned, on the way, done…), sent by the server through
// the Expo push service. Phones only: the web app shows the status when opened.
const supported = process.env.EXPO_OS === 'ios' || process.env.EXPO_OS === 'android';

/** Android notification channel; the server sends with the same id (server/src/services/push.ts). */
export const ANDROID_CHANNEL = 'orders';

/** Remembers that the permission prompt was shown, so it comes once (after the first order), not after every one. */
const ASKED_KEY = 'havaqarar.pushAsked';

if (supported) {
  // Show the notification even while the app is open (on another screen than the order).
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

/** The token registered with the server for the signed-in client, and in which language. */
let registered: { token: string; language: string } | null = null;
let warnedNoProject = false;

/** The EAS project id, written into app.json by `eas init`. Without it there are no Expo push tokens. */
function projectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? null;
}

async function wasAsked(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(ASKED_KEY)) === '1';
  } catch {
    return false;
  }
}

/**
 * Registers this phone for push notifications if the client allows them. With `ask`, shows the system prompt
 * if it was never shown on this phone; without, only registers when permission was already given (on launch,
 * after signing in, when the language changes). Never throws: notifications are a bonus.
 */
export async function enablePush({ ask = false }: { ask?: boolean } = {}): Promise<void> {
  if (!supported) return;
  const project = projectId();
  if (!project) {
    if (!warnedNoProject) console.info('Push notifications off: no EAS projectId in app.json (run `eas init`).');
    warnedNoProject = true;
    return;
  }
  try {
    // Android 13+ shows the permission prompt only once a channel exists.
    if (process.env.EXPO_OS === 'android') {
      await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
        name: i18n.t('push.channel'),
        importance: AndroidImportance.HIGH,
      });
    }
    let permission = await Notifications.getPermissionsAsync();
    if (!isAllowed(permission) && ask && permission.canAskAgain && !(await wasAsked())) {
      await SecureStore.setItemAsync(ASKED_KEY, '1').catch(() => {});
      permission = await Notifications.requestPermissionsAsync();
    }
    if (!isAllowed(permission)) return;

    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: project });
    const language = currentLanguage();
    if (registered?.token === token && registered.language === language) return;
    await api.registerPushToken(token, language);
    registered = { token, language };
  } catch (err) {
    // Offline, or no push credentials in this build: tried again on the next launch or sign-in.
    console.warn('Push registration failed', err);
  }
}

function isAllowed(p: Notifications.NotificationPermissionsStatus): boolean {
  return p.granted || p.ios?.status === IosAuthorizationStatus.PROVISIONAL;
}

/**
 * Before signing out: this phone's registered push token (so the sign-out can drop it on the server, now or later),
 * and no longer registered here.
 */
export function takePushToken(): string | null {
  const token = registered?.token ?? null;
  registered = null;
  return token;
}

/**
 * The session is over (signed out, or the account is gone): forget the registration here and clear the
 * notifications already delivered, so the next person to sign in on this phone doesn't see or tap the last one's.
 */
export function forgetPush() {
  registered = null;
  if (supported) Notifications.dismissAllNotificationsAsync().catch(() => {});
}

/** Where a tapped notification leads, or null when that screen is already open (no duplicate on the stack). */
export function notificationTarget(data: Record<string, unknown> | undefined, pathname: string): Href | null {
  const orderId = Number(data?.orderId);
  if (Number.isInteger(orderId) && orderId > 0) {
    return pathname === `/order/${orderId}` ? null : { pathname: '/order/[id]', params: { id: String(orderId) } };
  }
  if (data?.url === '/cleaner') return pathname === '/cleaner' ? null : '/cleaner';
  return null;
}

/**
 * Opens what a tapped notification is about, also when the tap launched the app: the client's order, or the
 * Cleaner screen for a cleaner's jobs and her application. An order that isn't the signed-in client's (a
 * notification left from someone else on this phone) just shows the order screen's "not found".
 */
export function useNotificationTaps(enabled: boolean) {
  const pathname = usePathname();
  // Read when the tap happens, without re-subscribing on every navigation.
  const current = useRef(pathname);
  useEffect(() => {
    current.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (!supported || !enabled) return;
    const open = (response: Notifications.NotificationResponse | null) => {
      if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      Notifications.clearLastNotificationResponse();
      const target = notificationTarget(response.notification.request.content.data, current.current);
      if (target) router.push(target);
    };
    open(Notifications.getLastNotificationResponse());
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    return () => subscription.remove();
  }, [enabled]);
}
