import * as SecureStore from 'expo-secure-store';

const KEY = 'havaqarar.introSeen';
// Same storage as the language and the session (lib/languageStorage.ts): SecureStore on native, localStorage on web.
const isWeb = process.env.EXPO_OS === 'web';

/** Whether the welcome dialog was already closed once on this device. Unreadable storage counts as not seen. */
export async function loadIntroSeen(): Promise<boolean> {
  try {
    if (isWeb) return globalThis.localStorage?.getItem(KEY) === '1';
    return (await SecureStore.getItemAsync(KEY)) === '1';
  } catch {
    return false;
  }
}

export async function saveIntroSeen(): Promise<void> {
  try {
    if (isWeb) globalThis.localStorage?.setItem(KEY, '1');
    else await SecureStore.setItemAsync(KEY, '1');
  } catch (err) {
    // Not critical: the dialog may show once more.
    console.warn(err);
  }
}
