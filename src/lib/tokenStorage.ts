import * as SecureStore from 'expo-secure-store';

const KEY = 'havaqarar.session';
/** Sessions that signed out while offline and still have to be ended on the server (JSON, see pendingSignOut.ts). */
const PENDING_KEY = 'havaqarar.pendingSignOut';
// expo-secure-store has no web implementation, so the web build falls back to localStorage.
const isWeb = process.env.EXPO_OS === 'web';

async function load(key: string): Promise<string | null> {
  if (isWeb) return globalThis.localStorage?.getItem(key) ?? null;
  return SecureStore.getItemAsync(key);
}

async function save(key: string, value: string | null): Promise<void> {
  if (isWeb) {
    if (value) globalThis.localStorage?.setItem(key, value);
    else globalThis.localStorage?.removeItem(key);
    return;
  }
  if (value) await SecureStore.setItemAsync(key, value);
  else await SecureStore.deleteItemAsync(key);
}

export const loadToken = () => load(KEY);

export const saveToken = (token: string | null) => save(KEY, token);

export const loadPendingSignOuts = () => load(PENDING_KEY);

export const savePendingSignOuts = (json: string | null) => save(PENDING_KEY, json);
