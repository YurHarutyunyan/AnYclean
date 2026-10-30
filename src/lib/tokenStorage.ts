import * as SecureStore from 'expo-secure-store';

import type { User } from '@shared/types';

const KEY = 'havaqarar.session';
/** The signed-in user as last seen online (JSON), to open the app when the server can't be reached. */
const USER_KEY = 'havaqarar.user';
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

/** The cached user, or null when there is none or it doesn't look like one. Never contains the token. */
export async function loadCachedUser(): Promise<User | null> {
  try {
    const user = JSON.parse((await load(USER_KEY)) ?? 'null');
    return user && typeof user.id === 'number' && typeof user.name === 'string'
      ? {
          id: user.id,
          name: user.name,
          username: user.username ?? null,
          phone: typeof user.phone === 'string' ? user.phone : null,
          email: user.email ?? null,
          hasPassword: !!user.hasPassword,
        }
      : null;
  } catch {
    return null;
  }
}

export const saveCachedUser = (user: User | null) =>
  save(
    USER_KEY,
    user
      ? JSON.stringify({ id: user.id, name: user.name, phone: user.phone, email: user.email, hasPassword: user.hasPassword })
      : null,
  );
