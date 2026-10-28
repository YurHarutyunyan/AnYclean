// The request layer: timeouts, error mapping, and what a 401 does.
import { ApiError, api, setApiToken, setUnauthorizedHandler } from '@/lib/api';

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
