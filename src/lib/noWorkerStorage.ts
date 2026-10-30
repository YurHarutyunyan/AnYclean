import * as SecureStore from 'expo-secure-store';

const KEY = 'havaqarar.noWorkerSeen';
/** How many order ids are kept: the dialog is only ever wanted for a recent order. */
const KEEP = 20;
// Same storage as the intro dialog (lib/introStorage.ts): SecureStore on native, localStorage on web.
const isWeb = process.env.EXPO_OS === 'web';

async function read(): Promise<number[]> {
  const raw = isWeb ? globalThis.localStorage?.getItem(KEY) : await SecureStore.getItemAsync(KEY);
  const ids: unknown = raw ? JSON.parse(raw) : [];
  return Array.isArray(ids) ? ids.filter((id): id is number => typeof id === 'number') : [];
}

/** Whether the "no worker near you" dialog was already closed for this order. Unreadable storage counts as not seen. */
export async function loadNoWorkerSeen(orderId: number): Promise<boolean> {
  try {
    return (await read()).includes(orderId);
  } catch {
    return false;
  }
}

/** Remembers the order; only the last KEEP ids are kept. */
export async function saveNoWorkerSeen(orderId: number): Promise<void> {
  try {
    const ids = [...(await read()).filter((id) => id !== orderId), orderId].slice(-KEEP);
    if (isWeb) globalThis.localStorage?.setItem(KEY, JSON.stringify(ids));
    else await SecureStore.setItemAsync(KEY, JSON.stringify(ids));
  } catch (err) {
    // Not critical: the dialog may show once more.
    console.warn(err);
  }
}
