// Helpers for driving the dispatcher panel in tests: sign in, then send the session cookie with each request.
import type { createApp } from '../src/app';

type App = ReturnType<typeof createApp>;

export const BASE = 'http://localhost';

/** Signs in and returns the session cookie ("name=value"), or throws if the login fails. */
export async function signIn(app: App, username = 'admin', password = 'pw'): Promise<string> {
  const res = await app.request(`${BASE}/admin/login`, {
    method: 'POST',
    headers: { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }).toString(),
  });
  const cookie = res.headers.get('Set-Cookie');
  if (res.status !== 303 || !cookie) throw new Error(`login failed: ${res.status}`);
  return cookie.split(';')[0];
}

/** A signed-in panel client. */
export function panel(app: App, cookie: string) {
  return {
    get: (path: string) => app.request(`${BASE}${path}`, { headers: { Cookie: cookie } }),
    post: (path: string, form: Record<string, string> | URLSearchParams = {}, origin = BASE) =>
      app.request(`${BASE}${path}`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
      }),
  };
}

export async function signedIn(app: App, username?: string, password?: string) {
  return panel(app, await signIn(app, username, password));
}
