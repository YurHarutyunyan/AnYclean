import * as SecureStore from 'expo-secure-store';

const KEY = 'havaqarar.language';
// Same storage as the session token (lib/tokenStorage.ts): SecureStore on native, localStorage on web.
const isWeb = process.env.EXPO_OS === 'web';

/** Synchronous read for web, so the first render is already in the saved language. Always null on native. */
export function loadLanguageSync(): string | null {
  if (!isWeb) return null;
  try {
    return globalThis.localStorage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

export async function loadLanguage(): Promise<string | null> {
  if (isWeb) return loadLanguageSync();
  try {
    return await SecureStore.getItemAsync(KEY);
  } catch {
    return null;
  }
}

export async function saveLanguage(lang: string): Promise<void> {
  try {
    if (isWeb) globalThis.localStorage?.setItem(KEY, lang);
    else await SecureStore.setItemAsync(KEY, lang);
  } catch (err) {
    // Not critical: the app just falls back to the device language next time.
    console.warn(err);
  }
}
