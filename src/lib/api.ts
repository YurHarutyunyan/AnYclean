import type { District } from '@shared/districts';
import type { KitItem } from '@shared/kit';
import type { ApartmentSize } from '@shared/pricing';
import type {
  AppConfig,
  SavedCard,
  AuthResponse,
  CleanerApplication,
  CleanerBalance,
  CleanerDocument,
  CleanerHome,
  CleanerJob,
  CleanerJobStep,
  CleanerSelf,
  CreateOrderBody,
  EditOrderBody,
  JobOffer,
  NewFreePeriods,
  OrderDetail,
  FavouriteCleaner,
  OrderSummary,
  PromoCheck,
  PromoCheckBody,
  SlotsResponse,
  User,
  WorkPhotoKind,
} from '@shared/types';

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000';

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

export type OrderPage = { orders: OrderSummary[]; hasMore: boolean };

let token: string | null = null;
let onUnauthorized: (() => void) | null = null;

/** Whether a session token is loaded (a background task may run before the app has loaded it). */
export const hasApiToken = () => token !== null;

export const getApiToken = () => token;

export function setApiToken(value: string | null) {
  token = value;
}

/** Called when a signed-in request gets 401 (e.g. the session was removed on the server). */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

/** How long a request may take before it counts as a network failure; photo uploads get longer. */
const TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 60_000;

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  return (await send<T>(method, path, body, headers)).data;
}

/** The answer's body together with its response, for the few calls that read a header. */
async function send<T>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ data: T; res: Response }> {
  const isForm = body instanceof FormData;
  // A half-open connection never fails by itself: abort it, and treat that like any other network failure.
  // A request can carry a session of its own (finishing an old sign-out); it never signs the current one out.
  const sentWith = headers.Authorization ? null : token;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), isForm ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
  try {
    let res: Response;
    let data: { error?: string } | null = null;
    try {
      res = await fetch(API_URL + path, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
          ...(sentWith ? { Authorization: `Bearer ${sentWith}` } : {}),
          ...headers,
        },
        body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (res.status !== 204) {
        data = await res.json().catch(() => {
          // The timeout can strike while the body is still arriving.
          if (controller.signal.aborted) throw new Error('timeout');
          return null;
        });
      }
    } catch {
      throw new ApiError('network', 0);
    }
    if (res.status === 204) return { data: undefined as T, res };
    if (!res.ok) {
      // Only if the session that failed is still the current one: a late 401 must not sign out a newer sign-in.
      if (res.status === 401 && sentWith && sentWith === token) onUnauthorized?.();
      throw new ApiError(data?.error ?? 'server_error', res.status);
    }
    // A 2xx that isn't JSON (a proxy's page, a truncated body) is not an answer we can use.
    if (data === null) throw new ApiError('server_error', res.status);
    return { data: data as T, res };
  } finally {
    clearTimeout(timer);
  }
}

/** Adds a photo to a multipart form as `photo` (repeat it for several). */
async function appendPhoto(form: FormData, photo: PhotoFile) {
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
}

/** A multipart form with the photo as `photo`, and any extra text fields. */
async function photoForm(photo: PhotoFile, fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  await appendPhoto(form, photo);
  return form;
}

async function uploadPhoto(orderId: number, photo: PhotoFile) {
  return request<{ path: string }>('POST', `/orders/${orderId}/photos`, await photoForm(photo));
}

/**
 * A verification photo while the application waits; sending a kind again replaces it. For the selfie, `how` says
 * how it was taken (see shared/guided.ts): the guided check's fields, or `{ note }` for a plain photo.
 */
async function uploadCleanerDocument(kind: CleanerDocument, photo: PhotoFile, how: Record<string, string> = {}) {
  return request<{ cleaner: CleanerSelf }>('PUT', `/cleaner/documents/${kind}`, await photoForm(photo, how));
}

/** A before/after photo of her job; returns the server path of the stored photo. */
async function uploadWorkPhoto(jobId: number, kind: WorkPhotoKind, photo: PhotoFile) {
  return request<{ path: string }>('PUT', `/cleaner/jobs/${jobId}/photos/${kind}`, await photoForm(photo));
}

/** "Report a problem": the text (at least 10 characters), up to 4 photos and the rating, if she gave one. */
async function disputeOrder(id: number, text: string, photos: PhotoFile[], rating: { stars: number; comment: string } | null) {
  const form = new FormData();
  form.append('text', text);
  if (rating) {
    form.append('stars', String(rating.stars));
    form.append('comment', rating.comment);
  }
  for (const photo of photos) await appendPhoto(form, photo);
  return request<OrderDetail>('POST', `/orders/${id}/dispute`, form);
}

export const api = {
  /** Sends a sign-in code to the phone through Telegram. `devCode` comes back only in test mode. */
  requestCode: (phone: string) =>
    request<{ channel: 'telegram' | 'dev'; resendAfter: number; devCode?: string }>('POST', '/auth/code', { phone }),
  /** Signs in (or up, with a name) with the code. A new phone without a name fails with `name_required`. */
  verifyCode: (body: { phone: string; code: string; name?: string }) =>
    request<AuthResponse>('POST', '/auth/verify', body),
  /**
   * Signs in with a name or an email (`login`) and a password. Fails with `wrong_password` alike for an unknown
   * login, an account that signs in with Telegram codes and a wrong password, so it doesn't tell which logins exist.
   */
  passwordLogin: (body: { login: string; password: string }) =>
    request<AuthResponse>('POST', '/auth/password/login', body),
  /** Creates an account with a name (the login) and a password. Fails with `name_taken` or `invalid_name`. */
  register: (body: { name: string; password: string }) => request<AuthResponse>('POST', '/auth/password/register', body),
  /** Chooses (or changes) the login name. Fails with `name_taken` or `invalid_name`. */
  setUsername: (name: string) => request<{ user: User }>('POST', '/auth/username', { name }),
  /**
   * Emails a reset code to the address. Always succeeds for a valid email (it doesn't say whether the email has an
   * account); `devCode` comes back only in test mode.
   */
  forgotPassword: (email: string, language: string) =>
    request<{ resendAfter: number; devCode?: string }>('POST', '/auth/password/forgot', { email, language }),
  /** Sets a new password with the emailed code and signs in. Fails with `invalid_code` or `code_expired`. */
  resetPassword: (body: { email: string; code: string; password: string }) =>
    request<AuthResponse>('POST', '/auth/password/reset', body),
  /**
   * Sets or changes the password of the signed-in account; the account's other sessions end. `email` is needed
   * when the account has none yet (`email_required`).
   */
  setPassword: (password: string, email?: string) =>
    request<{ user: User }>('POST', '/auth/password', { password, email }),
  logout: () => request<void>('POST', '/auth/logout'),
  /** Ends a session by its token, e.g. one that signed out while offline. */
  logoutSession: (sessionToken: string) =>
    request<void>('POST', '/auth/logout', undefined, { Authorization: `Bearer ${sessionToken}` }),
  /** Removes a push token of the account that `sessionToken` belongs to. */
  unregisterPushTokenFor: (sessionToken: string, pushToken: string) =>
    request<void>('DELETE', '/push/tokens', { token: pushToken }, { Authorization: `Bearer ${sessionToken}` }),
  me: () => request<{ user: User }>('GET', '/auth/me'),
  /** Deletes the account and its personal data. Fails with `active_order` while a cleaner is on an order. */
  deleteAccount: () => request<void>('DELETE', '/auth/account'),

  /** Push notifications about orders go to this phone, in `language`. Registering again updates it. */
  registerPushToken: (token: string, language: string) => request<void>('POST', '/push/tokens', { token, language }),
  unregisterPushToken: (token: string) => request<void>('DELETE', '/push/tokens', { token }),

  config: () => request<AppConfig>('GET', '/config'),

  /** The signed-in user's cleaner record; `cleaner` is null until they apply. */
  cleaner: () => request<{ cleaner: CleanerSelf | null }>('GET', '/cleaner'),
  /** Applies to work as a cleaner (again, after a rejection). Fails with `already_applied`. */
  applyAsCleaner: (body: CleanerApplication) => request<{ cleaner: CleanerSelf }>('POST', '/cleaner/apply', body),
  /** Sends the application to the office. Fails with `selfie_required` / `id_required` until both photos are in. */
  submitApplication: () => request<{ cleaner: CleanerSelf }>('POST', '/cleaner/submit', {}),
  /** Her home pin: automatic offers go to the nearest free cleaner from there. */
  setCleanerHome: (home: CleanerHome) => request<{ cleaner: CleanerSelf }>('PUT', '/cleaner/home', home),
  /** Her short "about me" on the client's card of her (at most 200 characters, trimmed). */
  setCleanerAbout: (about: string) => request<{ cleaner: CleanerSelf }>('PUT', '/cleaner/about', { about }),
  /** Where she works (Yerevan districts and provinces); at least one (`areas_required`). */
  setCleanerDistricts: (districts: District[]) =>
    request<{ cleaner: CleanerSelf }>('PUT', '/cleaner/districts', { districts }),
  /** Adds free hours: each day with its own ranges (`days`), or the same hours on each date. Fails with `invalid_period`, `period_over` or `periods_overlap`. */
  addFreePeriods: (body: NewFreePeriods) => request<{ cleaner: CleanerSelf }>('POST', '/cleaner/periods', body),
  removeFreePeriod: (id: number) => request<{ cleaner: CleanerSelf }>('DELETE', `/cleaner/periods/${id}`),
  /** On duty: takes new jobs. Approved cleaners only (`not_cleaner`). */
  uploadCleanerDocument,
  /** The kit items she has (while the application waits). */
  setKit: (items: KitItem[]) => request<{ cleaner: CleanerSelf }>('PUT', '/cleaner/kit', { items }),
  /** Her phone's position while she is on her way. Fails with `not_on_the_way` when no job of hers is. */
  reportPosition: (lat: number, lng: number) => request<{ orderId: number }>('POST', '/cleaner/position', { lat, lng }),
  /** Jobs offered to her automatically, waiting for her answer. */
  cleanerOffers: () => request<{ offers: JobOffer[] }>('GET', '/cleaner/offers'),
  /** Accepts (the job becomes hers, confirmed) or declines. Fails with `offer_gone` or `offer_expired`. */
  answerOffer: (offerId: number, answer: 'accept' | 'decline') =>
    request<{ offers: JobOffer[]; jobs: CleanerJob[] }>('POST', `/cleaner/offers/${offerId}/${answer}`),
  /** Her open jobs, then the ones she finished lately. Approved cleaners only (`not_cleaner`). */
  cleanerJobs: () => request<{ jobs: CleanerJob[] }>('GET', '/cleaner/jobs'),
  answerJob: (id: number, answer: 'confirmed' | 'declined') =>
    request<{ job: CleanerJob }>('POST', `/cleaner/jobs/${id}/answer`, { answer }),
  /** One step along: on the way, started, finished. */
  advanceJob: (id: number, to: CleanerJobStep) =>
    request<{ job: CleanerJob }>('POST', `/cleaner/jobs/${id}/status`, { to }),
  /** Her balance, what is waiting for clients, the last ledger entries and the masked payout account. */
  cleanerBalance: () => request<CleanerBalance>('GET', '/cleaner/balance'),
  /** Saves the IBAN; fails with `invalid_iban`. */
  setPayoutAccount: (iban: string) => request<CleanerBalance>('PUT', '/cleaner/payout-account', { iban }),
  /** Withdraws the whole balance. Fails with below_minimum, negative_balance, no_payout_account or payout_pending. */
  requestPayout: () =>
    request<CleanerBalance & { payout: { id: number; amount: number } }>('POST', '/cleaner/payouts', {}),
  setOnDuty: (onDuty: boolean) => request<{ cleaner: CleanerSelf }>('PUT', '/cleaner/duty', { onDuty }),

  /** The day's start times and which ones have a free cleaner for this job. */
  /** `exclude`: the order being moved, so it doesn't hold a cleaner against itself. */
  slots: (q: {
    date: string;
    size: ApartmentSize | null;
    areaM2?: number | null;
    deep: boolean;
    windows: boolean;
    district: District | null;
    exclude?: number;
    /** A favourite cleaner: only the times she is free. */
    preferred?: number | null;
  }) => {
    const params = new URLSearchParams({ date: q.date, deep: q.deep ? '1' : '0', windows: q.windows ? '1' : '0' });
    if (q.size) params.set('size', q.size);
    if (q.areaM2) params.set('area', String(q.areaM2));
    if (q.district) params.set('district', q.district);
    if (q.exclude) params.set('exclude', String(q.exclude));
    if (q.preferred) params.set('preferred', String(q.preferred));
    return request<SlotsResponse>('GET', `/slots?${params}`);
  },
  /**
   * `idempotencyKey` is the same for a retry of the same booking, so a server that supports it can ignore the
   * duplicate (the server doesn't look at it yet).
   */
  createOrder: (body: CreateOrderBody, idempotencyKey?: string) =>
    request<OrderDetail>('POST', '/orders', body, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  /** Checks a promo code against the current price (nothing is used up until the order is booked). */
  checkPromo: (body: PromoCheckBody) => request<PromoCheck>('POST', '/orders/promo', body),
  listOrders: () => request<OrderSummary[]>('GET', '/orders'),
  /**
   * One page of the order list, newest first: the `limit` newest, or with `before` the ones older than that order
   * id. `hasMore` is the server's `X-Has-More` answer (older orders remain).
   */
  listOrdersPage: async ({ limit, before }: { limit: number; before?: number }): Promise<OrderPage> => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (before !== undefined) params.set('before', String(before));
    const { data, res } = await send<OrderSummary[]>('GET', `/orders?${params}`);
    return { orders: data, hasMore: res.headers.get('X-Has-More') === '1' };
  },
  /** The client's favourite cleaners; adding needs a done job with her, and at most FAVOURITES_MAX. */
  favourites: () => request<{ favourites: FavouriteCleaner[] }>('GET', '/favourites').then((r) => r.favourites),
  addFavourite: (cleanerId: number) =>
    request<{ favourites: FavouriteCleaner[] }>('PUT', `/favourites/${cleanerId}`).then((r) => r.favourites),
  removeFavourite: (cleanerId: number) =>
    request<{ favourites: FavouriteCleaner[] }>('DELETE', `/favourites/${cleanerId}`).then((r) => r.favourites),
  getOrder: (id: number) => request<OrderDetail>('GET', `/orders/${id}`),
  cancelOrder: (id: number) => request<OrderDetail>('POST', `/orders/${id}/cancel`),
  /** Moves the order to another time. Fails with `slot_unavailable` or `card_price_change`. */
  rescheduleOrder: (id: number, scheduledAt: string) =>
    request<OrderDetail>('POST', `/orders/${id}/reschedule`, { scheduledAt }),
  /**
   * Changes the order's details (fields left out stay). Size and window washing only before the cleaner sets off;
   * fails with `invalid_transition`, `slot_unavailable`, `card_price_change`, `promo_price_change` or `phone_taken`.
   */
  editOrder: (id: number, changes: EditOrderBody) => request<OrderDetail>('POST', `/orders/${id}/edit`, changes),
  /** Stops the repeat booking this order belongs to. */
  stopRepeat: (id: number) => request<OrderDetail>('POST', `/orders/${id}/repeat/stop`),
  rateOrder: (id: number, stars: number, comment: string) =>
    request<OrderDetail>('POST', `/orders/${id}/rating`, { stars, comment }),
  /** "Looks good": confirms the finished job, with the rating if she gave one. */
  confirmOrder: (id: number, rating: { stars: number; comment: string } | null) =>
    request<OrderDetail>('POST', `/orders/${id}/confirm`, rating ?? {}),
  disputeOrder,
  uploadWorkPhoto,
  /** Starts a card payment; returns the payment page to open. */
  pay: (id: number, returnUrl: string, useSavedCard = false) =>
    request<{ url: string | null }>('POST', `/orders/${id}/pay`, { returnUrl, ...(useSavedCard ? { useSavedCard } : {}) }),
  /** The saved payment card (brand, last four digits, expiry), if any. */
  getCard: () => request<{ card: SavedCard | null }>('GET', '/me/card'),
  /** Test mode: the number goes to the server once to be tokenized; only the last four digits come back. */
  saveCard: (card: { number: string; expMonth: number; expYear: number; cvc: string }) =>
    request<SavedCard>('PUT', '/me/card', card),
  removeCard: () => request<void>('DELETE', '/me/card'),
  uploadPhoto,
};

export function photoUrl(path: string) {
  return API_URL + path;
}
