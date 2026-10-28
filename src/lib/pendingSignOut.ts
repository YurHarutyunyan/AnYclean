// Signing out must work offline: the phone forgets the session at once, and ending it on the server (and dropping
// this phone's push token there) is queued until the server can be reached - on the next launch at the latest.
import { ApiError, api } from '@/lib/api';
import { loadPendingSignOuts, savePendingSignOuts } from '@/lib/tokenStorage';

export type PendingSignOut = { token: string; pushToken: string | null };

async function read(): Promise<PendingSignOut[]> {
  try {
    const list = JSON.parse((await loadPendingSignOuts()) ?? '[]');
    return Array.isArray(list) ? list.filter((p) => typeof p?.token === 'string') : [];
  } catch {
    return [];
  }
}

const write = (list: PendingSignOut[]) => savePendingSignOuts(list.length ? JSON.stringify(list) : null);

/** Remembers a session to end on the server later. */
export async function queueSignOut(pending: PendingSignOut) {
  await write([...(await read()), pending]);
}

/**
 * Ends the queued sessions on the server. An answer from the server (even "no such session": a 401) settles one;
 * a network failure keeps it queued. Returns whether nothing is left to retry.
 */
export async function flushSignOuts(): Promise<boolean> {
  const left: PendingSignOut[] = [];
  for (const pending of await read()) {
    try {
      if (pending.pushToken) await api.unregisterPushTokenFor(pending.token, pending.pushToken);
      await api.logoutSession(pending.token);
    } catch (err) {
      // Only an unreachable server is worth another try; anything else would fail the same way again.
      if (err instanceof ApiError && err.code === 'network') left.push(pending);
    }
  }
  await write(left);
  return left.length === 0;
}
