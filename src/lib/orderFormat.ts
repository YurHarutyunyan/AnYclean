import type { TFunction } from 'i18next';

import type { OrderStatus } from '@shared/types';
import type { IconName } from '@/components/Icon';

export const STATUS_ICONS: Record<OrderStatus, IconName> = {
  searching: 'search',
  assigned: 'person',
  on_the_way: 'car',
  in_progress: 'sparkles',
  done: 'checkCircle',
  cancelled: 'cancel',
};

// Formatted by hand (like useDayLabel) because Armenian Intl data isn't reliable on Android.
export function formatDateTime(t: TFunction, iso: string): string {
  const d = new Date(iso);
  const months = t('time.months', { returnObjects: true }) as string[];
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} ${months[d.getMonth()]}, ${hh}:${mm}`;
}

export function formatWhen(t: TFunction, scheduledAt: string | null): string {
  return scheduledAt ? formatDateTime(t, scheduledAt) : t('order.asap');
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}
