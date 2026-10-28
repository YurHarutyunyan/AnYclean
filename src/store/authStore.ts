import { create } from 'zustand';

import type { AuthResponse, User } from '@shared/types';
import { ApiError, api, setApiToken, setUnauthorizedHandler } from '@/lib/api';
import { disablePush, forgetPush } from '@/lib/push';
import { loadToken, saveToken } from '@/lib/tokenStorage';
import { stopTracking } from '@/lib/tracking';

type AuthState = {
  user: User | null;
  /** `loading` until the saved session has been checked on launch. */
  status: 'loading' | 'ready';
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

export const useAuth = create<AuthState>()((set, get) => {
  const start = async ({ token, user }: AuthResponse) => {
    setApiToken(token);
    await saveToken(token);
    set({ user });
  };

  const clear = async () => {
    // Ending the session on the server also dropped this phone's push token there.
    forgetPush();
    // Before the token goes: the background task and its Android notification must not outlive the session.
    await stopTracking().catch(() => {});
    setApiToken(null);
    set({ user: null });
    await saveToken(null);
  };

  setUnauthorizedHandler(() => void clear());

  return {
    user: null,
    status: 'loading',

    bootstrap: async () => {
      try {
        const token = await loadToken();
        if (token) {
          setApiToken(token);
          const { user } = await api.me();
          set({ user });
        }
      } catch (err) {
        // A rejected token is cleared by the 401 handler; if the server is unreachable,
        // keep the token so the next launch can try again.
        if (!(err instanceof ApiError) || err.code !== 'network') console.warn(err);
        setApiToken(null);
      } finally {
        set({ status: 'ready' });
      }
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
      // Sign out locally even if the server can't be reached.
      await disablePush();
      await api.logout().catch(() => {});
      await clear();
    },

    deleteAccount: async () => {
      // The server deletes the account's push tokens with it.
      await api.deleteAccount();
      await clear();
    },
  };
});
