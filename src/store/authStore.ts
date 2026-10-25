import { create } from 'zustand';

import type { AuthResponse, User } from '@shared/types';
import { ApiError, api, MOCK_AUTH, setApiToken, setUnauthorizedHandler } from '@/lib/api';
import { loadToken, saveToken } from '@/lib/tokenStorage';

type AuthState = {
  user: User | null;
  /** `loading` until the saved session has been checked on launch. */
  status: 'loading' | 'ready';
  bootstrap: () => Promise<void>;
  login: (phone: string, password: string) => Promise<void>;
  register: (name: string, phone: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

export const useAuth = create<AuthState>()((set, get) => {
  const start = async ({ token, user }: AuthResponse) => {
    setApiToken(token);
    await saveToken(token);
    set({ user });
  };

  const clear = async () => {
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

    login: async (phone, password) =>
      start(await (MOCK_AUTH ? api.mockLogin({ phone }) : api.login({ phone, password }))),
    register: async (name, phone, password) =>
      start(await (MOCK_AUTH ? api.mockLogin({ name, phone }) : api.register({ name, phone, password }))),

    signOut: async () => {
      if (!get().user) return;
      // Sign out locally even if the server can't be reached.
      await api.logout().catch(() => {});
      await clear();
    },
  };
});
