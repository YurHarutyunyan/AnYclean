import type { AuthResponse, CreateOrderBody, OrderDetail, OrderSummary, User } from '@shared/types';

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000';

/** Test mode: any input signs in (needs the server started with MOCK_AUTH=1). */
export const MOCK_AUTH = process.env.EXPO_PUBLIC_MOCK_AUTH === '1';

/** `code` is the server's error code (see server/src), or `network` when the server can't be reached. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

export type PhotoFile = { uri: string; mimeType?: string | null; fileName?: string | null };

let token: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setApiToken(value: string | null) {
  token = value;
}

/** Called when a signed-in request gets 401 (e.g. the session was removed on the server). */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(API_URL + path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('network', 0);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized?.();
    throw new ApiError(data?.error ?? 'server_error', res.status);
  }
  return data as T;
}

async function uploadPhoto(orderId: number, photo: PhotoFile) {
  const form = new FormData();
  const type = photo.mimeType ?? 'image/jpeg';
  const name = photo.fileName ?? `photo.${type.split('/')[1] ?? 'jpg'}`;
  if (process.env.EXPO_OS === 'web') {
    // On web the picker gives a blob: URL, so send the actual bytes.
    const blob = await (await fetch(photo.uri)).blob();
    form.append('photo', blob, name);
  } else {
    // React Native's FormData reads the file from the uri itself.
    form.append('photo', { uri: photo.uri, name, type } as unknown as Blob);
  }
  return request<{ path: string }>('POST', `/orders/${orderId}/photos`, form);
}

export const api = {
  register: (body: { name: string; phone: string; password: string }) =>
    request<AuthResponse>('POST', '/auth/register', body),
  login: (body: { phone: string; password: string }) => request<AuthResponse>('POST', '/auth/login', body),
  mockLogin: (body: { name?: string; phone?: string }) => request<AuthResponse>('POST', '/auth/mock', body),
  logout: () => request<void>('POST', '/auth/logout'),
  me: () => request<{ user: User }>('GET', '/auth/me'),

  createOrder: (body: CreateOrderBody) => request<OrderDetail>('POST', '/orders', body),
  listOrders: () => request<OrderSummary[]>('GET', '/orders'),
  getOrder: (id: number) => request<OrderDetail>('GET', `/orders/${id}`),
  cancelOrder: (id: number) => request<OrderDetail>('POST', `/orders/${id}/cancel`),
  rateOrder: (id: number, stars: number, comment: string) =>
    request<OrderDetail>('POST', `/orders/${id}/rating`, { stars, comment }),
  uploadPhoto,
};

export function photoUrl(path: string) {
  return API_URL + path;
}
