import type { TFunction } from 'i18next';

import { ageParts, formatClock, formatDateTime, formatElapsed, formatWhen, placeLabel, STATUS_ICONS } from '../orderFormat';
import { ORDER_STATUSES } from '@shared/types';

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const t = ((key: string) => (key === 'time.months' ? months : key)) as unknown as TFunction;

describe('formatDateTime and formatClock', () => {
  it('show Yerevan time whatever the instant is written in', () => {
    expect(formatClock('2026-10-28T10:05:00Z')).toBe('14:05');
    expect(formatClock('2026-10-28T14:05:00+04:00')).toBe('14:05');
    expect(formatDateTime(t, '2026-10-28T10:05:00Z')).toBe('28 Oct, 14:05');
  });

  it('roll the date forward when Yerevan is already in the next day', () => {
    expect(formatDateTime(t, '2026-10-28T21:30:00Z')).toBe('29 Oct, 01:30');
    expect(formatDateTime(t, '2026-12-31T20:00:00Z')).toBe('1 Jan, 00:00');
    expect(formatClock('2026-10-28T20:00:00Z')).toBe('00:00');
  });

  it('pad minutes and hours', () => {
    expect(formatClock('2026-10-28T05:03:00Z')).toBe('09:03');
  });
});

describe('formatWhen', () => {
  it('says "as soon as possible" without a time', () => {
    expect(formatWhen(t, null)).toBe('order.asap');
  });

  it('formats a scheduled time', () => {
    expect(formatWhen(t, '2026-10-30T10:00:00+04:00')).toBe('30 Oct, 10:00');
  });
});

describe('formatElapsed', () => {
  it('counts hours, minutes and seconds', () => {
    expect(formatElapsed(0)).toBe('0:00:00');
    expect(formatElapsed(59_999)).toBe('0:00:59');
    expect(formatElapsed(61_000)).toBe('0:01:01');
    expect(formatElapsed((3600 + 120 + 5) * 1000)).toBe('1:02:05');
    expect(formatElapsed(10 * 3600 * 1000)).toBe('10:00:00');
  });

  it('never goes negative when the phone clock is behind the server', () => {
    expect(formatElapsed(-5000)).toBe('0:00:00');
  });
});

describe('placeLabel', () => {
  it('names the area in the language, then the town', () => {
    expect(placeLabel('kentron', 'Yerevan', 'en')).toBe('Kentron · Yerevan');
    expect(placeLabel('kentron', 'Երևան', 'hy')).toBe('Կենտրոն · Երևան');
    expect(placeLabel('kotayk', 'Abovyan', 'ru')).toBe('Котайк · Abovyan');
  });

  it('leaves out a town that repeats the area', () => {
    expect(placeLabel('kotayk', 'Kotayk', 'en')).toBe('Kotayk');
  });

  it('works with only one of the two', () => {
    expect(placeLabel('arabkir', null, 'en')).toBe('Arabkir');
    expect(placeLabel(null, 'Abovyan', 'en')).toBe('Abovyan');
    expect(placeLabel(null, null, 'en')).toBe('');
  });

  it('falls back to English for a language it does not know', () => {
    expect(placeLabel('kentron', null, 'fr')).toBe('Kentron');
  });
});

it('has an icon for every status', () => {
  for (const s of ORDER_STATUSES) expect(STATUS_ICONS[s]).toBeTruthy();
});

describe('ageParts', () => {
  it('counts minutes up to 90, hours above that, days above 24 hours', () => {
    expect(ageParts(6)).toEqual({ unit: 'minutes', count: 6 });
    expect(ageParts(90)).toEqual({ unit: 'minutes', count: 90 });
    expect(ageParts(91)).toEqual({ unit: 'hours', count: 2 });
    expect(ageParts(24 * 60)).toEqual({ unit: 'hours', count: 24 });
    expect(ageParts(24 * 60 + 1)).toEqual({ unit: 'days', count: 1 });
    expect(ageParts(7426)).toEqual({ unit: 'days', count: 5 });
  });
});
