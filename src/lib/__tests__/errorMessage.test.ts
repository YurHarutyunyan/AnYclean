import type { TFunction } from 'i18next';

import { ApiError } from '@/lib/api';
import { errorMessage, isOffline } from '@/lib/errorMessage';

// Echoes the key, or the default when the key is "unknown".
const t = ((key: string, opts?: { defaultValue?: string }) =>
  key.endsWith('.nope') ? (opts?.defaultValue ?? key) : key) as unknown as TFunction;

describe('errorMessage', () => {
  it('uses the server error code', () => {
    expect(errorMessage(t, new ApiError('slot_unavailable', 409))).toBe('errors.slot_unavailable');
  });
  it('says the server could not be reached for network errors', () => {
    expect(errorMessage(t, new ApiError('network', 0))).toBe('errors.network');
  });
  it('falls back to the generic message', () => {
    expect(errorMessage(t, new Error('boom'))).toBe('errors.server_error');
    expect(errorMessage(t, new ApiError('nope', 500))).toBe('errors.server_error');
  });
});

describe('isOffline', () => {
  it('is true only for requests that never reached the server', () => {
    expect(isOffline(new ApiError('network', 0))).toBe(true);
    expect(isOffline(new ApiError('server_error', 500))).toBe(false);
    expect(isOffline(new Error('network'))).toBe(false);
    expect(isOffline(null)).toBe(false);
  });
});
