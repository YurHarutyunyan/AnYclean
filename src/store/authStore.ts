import { create } from 'zustand';

import type { AuthResponse, User } from '@shared/types';
import { ApiError, api, getApiToken, setApiToken, setUnauthorizedHandler } from '@/lib/api';
import { flushSignOuts, queueSignOut } from '@/lib/pendingSignOut';
import { forgetPush, takePushToken } from '@/lib/push';
import { loadToken, saveToken } from '@/lib/tokenStorage';
import { stopTracking } from '@/lib/tracking';

type AuthState = {
  user: User | null;
  /** `loading` until the saved session has been checked on launch. */
  status: 'loading' | 'ready';
  /** The saved session couldn't be checked (no connection or a server error): it is kept and retried, not dropped. */
  offline: boolean;
  bootstrap: () => Promise<void>;
  /** Signs in with the code sent to the phone; `name` is needed only for a new account. */
  verify: (phone: string, code: string, name?: string) => Promise<void>;
  /** Signs in with email + password. */
  signInWithPassword: (email: string, password: string) => Promise<void>;
  /** Creates an account with an email and a password and signs in. */
  register: (name: string, email: string, phone: string, password: string) => Promise<void>;
  /** Sets a new password with the code emailed to `email`, and signs in. */
  resetPassword: (email: string, code: string, password: string) => Promise<void>;
  /** Sets or changes the password (and the email, if the account has none); other devices are signed out. */
  setPassword: (password: string, email?: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Deletes the account on the server, then signs out here. Throws if the server refuses. */
  deleteAccount: () => Promise<void>;
};

/** Waits between checks of a saved session while the server can't be reached: 2 s, doubling up to 30 s. */
export const retryDelay = (attempt: number) => Math.min(2_000 * 2 ** attempt, 30_000);

export const useAuth = create<AuthState>()((set, get) => {
  let signOutTimer: ReturnType<typeof setTimeout> | undefined;

  /** Ends sessions that signed out offline; while the server can't be reached, tries again with a growing wait. */
  const finishSignOuts = async (attempt = 0) => {
    clearTimeout(signOutTimer);
    if (!(await flushSignOuts().catch(() => false))) {
      signOutTimer = setTimeout(() => void finishSignOuts(attempt + 1), retryDelay(attempt));
    }
  };

  const start = async ({ token, user }: AuthResponse) => {
    setApiToken(token);
    await saveToken(token);
    set({ user });
    void finishSignOuts();
  };

  const clear = async () => {
    // Ending the session on the server also dropped this phone's push token there.
    forgetPush();
    // Before the token goes: the background task and its Android notification must not outlive the session.
    await stopTracking().catch(() => {});
    setApiToken(null);
    clearTimeout(retryTimer);
    set({ user: null, offline: false });
    await saveToken(null);
  };

  setUnauthorizedHandler(() => void clear());

  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;

  const checkSession = async () => {
    clearTimeout(retryTimer);
    void finishSignOuts();
    try {
      const token = await loadToken();
      if (token) {
        setApiToken(token);
        const { user } = await api.me();
        set({ user, offline: false });
      } else {
        set({ offline: false });
      }
    } catch (err) {
      // A rejected token (401) is cleared by the 401 handler. Anything else (no connection, a server error)
      // says nothing about the session: keep the token, show the offline screen and try again.
      if (err instanceof ApiError && err.status === 401) {
        set({ offline: false });
      } else {
        if (!(err instanceof ApiError)) console.warn(err);
        set({ offline: true });
        retryTimer = setTimeout(() => void checkSession(), retryDelay(attempt++));
      }
    } finally {
      set({ status: 'ready' });
    }
  };

  return {
    user: null,
    status: 'loading',
    offline: false,

    bootstrap: async () => {
      attempt = 0;
      await checkSession();
    },

    verify: async (phone, code, name) => start(await api.verifyCode({ phone, code, name: name || undefined })),

    signInWithPassword: async (email, password) => start(await api.passwordLogin({ email, password })),

    register: async (name, email, phone, password) => start(await api.register({ name, email, phone, password })),

    resetPassword: async (email, code, password) => start(await api.resetPassword({ email, code, password })),

    setPassword: async (password, email) => {
      const { user } = await api.setPassword(password, email);
      set({ user });
    },

    signOut: async () => {
      if (!get().user) return;
      // Signed out here at once, even offline; the server is told now or, if it can't be reached, later.
      const token = getApiToken();
      if (token) await queueSignOut({ token, pushToken: takePushToken() });
      await clear();
      void finishSignOuts();
    },

    deleteAccount: async () => {
      // The server deletes the account's push tokens with it.
      await api.deleteAccount();
      await clear();
    },
  };
});
