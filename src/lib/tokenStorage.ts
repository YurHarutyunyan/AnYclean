import * as SecureStore from 'expo-secure-store';

const KEY = 'havaqarar.session';
// expo-secure-store has no web implementation, so the web build falls back to localStorage.
const isWeb = process.env.EXPO_OS === 'web';

export async function loadToken(): Promise<string | null> {
  if (isWeb) return globalThis.localStorage?.getItem(KEY) ?? null;
  return SecureStore.getItemAsync(KEY);
}

export async function saveToken(token: string | null): Promise<void> {
  if (isWeb) {
    if (token) globalThis.localStorage?.setItem(KEY, token);
    else globalThis.localStorage?.removeItem(KEY);
    return;
  }
  if (token) await SecureStore.setItemAsync(KEY, token);
  else await SecureStore.deleteItemAsync(KEY);
}
