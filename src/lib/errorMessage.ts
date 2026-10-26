import type { TFunction } from 'i18next';

import { ApiError } from '@/lib/api';

/** User-facing text for a failed request; unknown codes fall back to a generic message. */
export function errorMessage(t: TFunction, err: unknown): string {
  const code = err instanceof ApiError ? err.code : 'server_error';
  return t(`errors.${code}`, { defaultValue: t('errors.server_error') });
}

/** True when the request never reached the server (no connection, or the server is down). */
export function isOffline(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'network';
}
