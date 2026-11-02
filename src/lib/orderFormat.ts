import type { TFunction } from 'i18next';

import { YEREVAN_OFFSET_MS } from '@shared/booking';
import { DISTRICT_NAMES, type District } from '@shared/districts';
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
// Shown in Yerevan time, the time the order was booked in, whatever the phone's time zone.
export function formatDateTime(t: TFunction, iso: string): string {
  const d = new Date(new Date(iso).getTime() + YEREVAN_OFFSET_MS);
  const months = t('time.months', { returnObjects: true }) as string[];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]}, ${hh}:${mm}`;
}

/** "14:05" in Yerevan time. */
export function formatClock(iso: string): string {
  const d = new Date(new Date(iso).getTime() + YEREVAN_OFFSET_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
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

/** "Kentron · Yerevan", "Kotayk · Abovyan": the area, then the town (left out when it repeats the area). */
export function placeLabel(district: District | null, city: string | null, lang: string): string {
  const area = district ? (DISTRICT_NAMES[district][lang as 'en' | 'hy' | 'ru'] ?? DISTRICT_NAMES[district].en) : '';
  return [area, city && city !== area ? city : ''].filter(Boolean).join(' · ');
}

/** Her last position is older than this (3 hours): the map and the old estimate are no use, only calling her is. */
export const OLD_POSITION_MINUTES = 180;

/** How long ago in the biggest sensible unit: minutes up to 90 of them, then hours, then days above 24 hours. */
export function ageParts(minutes: number): { unit: 'minutes' | 'hours' | 'days'; count: number } {
  if (minutes > 24 * 60) return { unit: 'days', count: Math.round(minutes / (24 * 60)) };
  if (minutes > 90) return { unit: 'hours', count: Math.round(minutes / 60) };
  return { unit: 'minutes', count: minutes };
}

/** "6 min ago", "2 hours ago", "2 days ago" (translated, with plurals). */
export function formatAge(t: TFunction, minutes: number): string {
  const { unit, count } = ageParts(minutes);
  return t(`tracking.ago.${unit}`, { count });
}
