import { isWeekend, slotsFor, slotToISO, todayKey, upcomingDates } from '../dates';
import { formatDateTime } from '../orderFormat';

// Each `now` is an instant; the comments say what a phone elsewhere would show. Yerevan is UTC+4 all year.

describe('todayKey', () => {
  it('is the Yerevan date, not the phone date', () => {
    // 22:30 UTC on Sat 24 Oct: 18:30 Saturday in New York, already 02:30 Sunday in Yerevan.
    expect(todayKey(new Date('2026-10-24T22:30:00Z'))).toBe('2026-10-25');
    // 21:00 Sun 25 Oct in Los Angeles (04:00 UTC Mon) is 08:00 Monday in Yerevan.
    expect(todayKey(new Date('2026-10-26T04:00:00Z'))).toBe('2026-10-26');
    // 23:59 Yerevan is still the same day.
    expect(todayKey(new Date('2026-10-25T19:59:00Z'))).toBe('2026-10-25');
  });
});

describe('upcomingDates', () => {
  it('starts at Yerevan today and runs for two weeks across month ends', () => {
    const dates = upcomingDates(new Date('2026-10-24T22:30:00Z'));
    expect(dates).toHaveLength(14);
    expect(dates[0]).toBe('2026-10-25');
    expect(dates[7]).toBe('2026-11-01');
    expect(dates[13]).toBe('2026-11-07');
  });
});

describe('isWeekend', () => {
  it('uses the calendar date itself', () => {
    expect(isWeekend('2026-10-24')).toBe(true); // Saturday
    expect(isWeekend('2026-10-25')).toBe(true); // Sunday
    expect(isWeekend('2026-10-26')).toBe(false); // Monday
  });
});

describe('slotsFor', () => {
  const available = (date: string, now: Date) =>
    slotsFor(date, now)
      .filter((s) => s.available)
      .map((s) => s.time);

  it('keeps a two-hour lead time in Yerevan hours', () => {
    // 10:40 in Yerevan (06:40 UTC; 23:40 the night before in Los Angeles): 12:00 is the first slot.
    const now = new Date('2026-10-26T06:40:00Z');
    expect(available('2026-10-26', now)[0]).toBe('12:00');
    expect(available('2026-10-27', now)).toHaveLength(10);
  });

  it("doesn't open today's morning for a phone that is still on yesterday", () => {
    // 01:00 UTC Mon = 05:00 Monday in Yerevan, 18:00 Sunday in Los Angeles.
    const now = new Date('2026-10-26T01:00:00Z');
    expect(available('2026-10-26', now)[0]).toBe('09:00');
    // Sunday is over in Yerevan, though the phone still shows Sunday.
    expect(available('2026-10-25', now)).toEqual([]);
  });

  it('closes the day after 16:00 in Yerevan', () => {
    // 17:05 Yerevan = 13:05 UTC (the phone in Tokyo shows 22:05).
    expect(available('2026-10-26', new Date('2026-10-26T13:05:00Z'))).toEqual([]);
    expect(available('2026-10-26', new Date('2026-10-26T12:59:00Z'))).toEqual(['18:00']);
  });
});

describe('slotToISO', () => {
  it('sends the slot with the Yerevan offset', () => {
    expect(slotToISO('2026-10-26', '09:00')).toBe('2026-10-26T09:00:00+04:00');
    expect(new Date(slotToISO('2026-10-26', '09:00')).toISOString()).toBe('2026-10-26T05:00:00.000Z');
  });
});

describe('formatDateTime', () => {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const t = ((key: string) => (key === 'time.months' ? months : key)) as never;

  it('shows the booked Yerevan time', () => {
    expect(formatDateTime(t, '2026-10-26T05:00:00.000Z')).toBe('26 Oct, 09:00');
    expect(formatDateTime(t, '2026-10-31T22:30:00.000Z')).toBe('1 Nov, 02:30');
  });
});
