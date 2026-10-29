// The request layer: timeouts, error mapping, and what a 401 does.
import { API_URL, ApiError, api, setApiToken, setUnauthorizedHandler } from '@/lib/api';

const mockFetch = jest.fn();
const json = (status: number, body: unknown) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;

/** A fetch that never answers, until its signal aborts. */
const hanging = (_url: string, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });

beforeEach(() => {
  mockFetch.mockReset();
  globalThis.fetch = mockFetch as unknown as typeof fetch;
  setApiToken(null);
  setUnauthorizedHandler(() => {});
});

afterEach(() => jest.useRealTimers());

describe('errors', () => {
  it('maps a failed connection to network', async () => {
    mockFetch.mockRejectedValue(new TypeError('Network request failed'));
    await expect(api.listOrders()).rejects.toMatchObject({ code: 'network', status: 0 });
  });

  it('uses the error code the server sent', async () => {
    mockFetch.mockResolvedValue(json(409, { error: 'slot_unavailable' }));
    await expect(api.getOrder(1)).rejects.toMatchObject({ code: 'slot_unavailable', status: 409 });
  });

  it('maps an error without a code to server_error', async () => {
    mockFetch.mockResolvedValue({ status: 502, ok: false, json: async () => Promise.reject(new Error('html')) });
    await expect(api.getOrder(1)).rejects.toMatchObject({ code: 'server_error', status: 502 });
  });
});

describe('answers', () => {
  it('treats a 2xx without a JSON body as server_error', async () => {
    mockFetch.mockResolvedValue({ status: 200, ok: true, json: async () => Promise.reject(new Error('html')) });
    await expect(api.listOrders()).rejects.toMatchObject({ code: 'server_error', status: 200 });
  });

  it('accepts a 204 with no body', async () => {
    mockFetch.mockResolvedValue({ status: 204, ok: true });
    await expect(api.logout()).resolves.toBeUndefined();
  });

  it('sends the idempotency key when creating an order', async () => {
    mockFetch.mockResolvedValue(json(200, { id: 1 }));
    await api.createOrder({} as never, 'key-1');
    expect(mockFetch.mock.calls[0][1].headers['Idempotency-Key']).toBe('key-1');
  });
});

describe('timeout', () => {
  it('gives up on a silent connection after 15 s as a network error', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(hanging);
    const result = api.listOrders().catch((e) => e);
    await jest.advanceTimersByTimeAsync(14_999);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2);
    const err = await result;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'network', status: 0 });
  });

  it('waits up to 60 s for a photo upload', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(hanging);
    const result = api.uploadCleanerDocument('selfie', { uri: 'file:///x.jpg' }).catch((e) => e);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(30_001);
    expect(await result).toMatchObject({ code: 'network' });
  });

  it('maps a timeout while the body arrives to network too', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(async (_url: string, init: RequestInit) => ({
      status: 200,
      ok: true,
      json: () =>
        new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    }));
    const result = api.listOrders().catch((e) => e);
    await jest.advanceTimersByTimeAsync(15_001);
    expect(await result).toMatchObject({ code: 'network' });
  });
});

describe('401', () => {
  it('signs out when the current session is rejected', async () => {
    const onUnauthorized = jest.fn();
    setUnauthorizedHandler(onUnauthorized);
    setApiToken('old');
    mockFetch.mockResolvedValue(json(401, { error: 'unauthorized' }));
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe('Bearer old');
  });

  it('ignores a 401 for a request sent with a session that has since been replaced', async () => {
    const onUnauthorized = jest.fn();
    setUnauthorizedHandler(onUnauthorized);
    setApiToken('old');
    mockFetch.mockImplementation(async () => {
      setApiToken('new'); // signed in again while the request was in flight
      return json(401, { error: 'unauthorized' });
    });
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('ends an old session by its own token, and its 401 does not sign out the current one', async () => {
    const onUnauthorized = jest.fn();
    setUnauthorizedHandler(onUnauthorized);
    setApiToken('current');
    mockFetch.mockResolvedValue(json(401, { error: 'unauthorized' }));
    await expect(api.logoutSession('old')).rejects.toMatchObject({ status: 401 });
    expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe('Bearer old');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('does nothing for a 401 on a request without a session (wrong code at sign-in)', async () => {
    const onUnauthorized = jest.fn();
    setUnauthorizedHandler(onUnauthorized);
    mockFetch.mockResolvedValue(json(401, { error: 'invalid_code' }));
    await expect(api.verifyCode({ phone: '1', code: '2' })).rejects.toMatchObject({ code: 'invalid_code' });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

describe('order paging', () => {
  /** A response whose X-Has-More header is `hasMore` (or missing when undefined). */
  const page = (hasMore: string | undefined, orders: unknown[] = [{ id: 3 }, { id: 2 }]) =>
    ({
      status: 200,
      ok: true,
      json: async () => orders,
      headers: { get: (name: string) => (name === 'X-Has-More' ? (hasMore ?? null) : null) },
    }) as unknown as Response;

  it('asks for a page of the newest orders, then the ones older than a given id', async () => {
    mockFetch.mockResolvedValue(page('0'));
    await api.listOrdersPage({ limit: 20 });
    expect(mockFetch.mock.calls[0][0]).toBe(`${API_URL}/orders?limit=20`);
    await api.listOrdersPage({ limit: 20, before: 41 });
    expect(mockFetch.mock.calls[1][0]).toBe(`${API_URL}/orders?limit=20&before=41`);
  });

  it('returns the orders and hasMore true when the server says older orders remain', async () => {
    mockFetch.mockResolvedValue(page('1'));
    await expect(api.listOrdersPage({ limit: 2 })).resolves.toEqual({ orders: [{ id: 3 }, { id: 2 }], hasMore: true });
  });

  it('returns hasMore false when the server says there are no older orders', async () => {
    mockFetch.mockResolvedValue(page('0'));
    await expect(api.listOrdersPage({ limit: 2 })).resolves.toMatchObject({ hasMore: false });
  });

  it('treats a missing X-Has-More header as no more orders', async () => {
    mockFetch.mockResolvedValue(page(undefined));
    await expect(api.listOrdersPage({ limit: 2 })).resolves.toMatchObject({ hasMore: false });
  });

  it('keeps listOrders sending no paging parameters', async () => {
    mockFetch.mockResolvedValue(json(200, [{ id: 1 }]));
    await expect(api.listOrders()).resolves.toEqual([{ id: 1 }]);
    expect(mockFetch.mock.calls[0][0]).toBe(`${API_URL}/orders`);
  });
});
