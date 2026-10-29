import {
  addDays,
  BOOKING_DAYS_AHEAD,
  dateParts,
  dayStartMs,
  isDateKey,
  isTooSoon,
  slotToISO,
  TIME_SLOTS,
  yerevanDateKey,
} from '../booking';

// Yerevan is UTC+4 all year (no daylight saving).

describe('yerevanDateKey', () => {
  it('rolls over to the next day at 20:00 UTC', () => {
    expect(yerevanDateKey(new Date('2026-10-28T19:59:59Z'))).toBe('2026-10-28');
    expect(yerevanDateKey(new Date('2026-10-28T20:00:00Z'))).toBe('2026-10-29');
  });

  it('crosses month and year ends', () => {
    expect(yerevanDateKey(new Date('2026-12-31T20:30:00Z'))).toBe('2027-01-01');
    expect(yerevanDateKey(new Date('2028-02-28T21:00:00Z'))).toBe('2028-02-29'); // leap year
  });
});

describe('isDateKey', () => {
  it('accepts real dates only', () => {
    expect(isDateKey('2026-10-28')).toBe(true);
    expect(isDateKey('2028-02-29')).toBe(true);
    expect(isDateKey('2027-02-29')).toBe(false);
    expect(isDateKey('2026-13-01')).toBe(false);
    expect(isDateKey('2026-10-32')).toBe(false);
    expect(isDateKey('2026-1-5')).toBe(false);
    expect(isDateKey('2026-10-28T00:00')).toBe(false);
    expect(isDateKey('')).toBe(false);
  });
});

describe('dateParts and addDays', () => {
  it('gives a zero-based month and Sunday as weekday 0', () => {
    expect(dateParts('2026-10-25')).toEqual({ year: 2026, month: 9, day: 25, weekday: 0 });
    expect(dateParts('2026-10-31').weekday).toBe(6);
  });

  it('adds and subtracts days across month, year and leap day', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-10-28', 0)).toBe('2026-10-28');
  });
});

describe('slots', () => {
  it('writes a slot with the Yerevan offset', () => {
    expect(slotToISO('2026-10-28', '09:00')).toBe('2026-10-28T09:00:00+04:00');
    expect(Date.parse(slotToISO('2026-10-28', '09:00'))).toBe(Date.parse('2026-10-28T05:00:00Z'));
  });

  it('offers ten start times from 09:00 to 18:00', () => {
    expect(TIME_SLOTS).toHaveLength(10);
    expect(TIME_SLOTS[0]).toBe('09:00');
    expect(TIME_SLOTS.at(-1)).toBe('18:00');
    expect(BOOKING_DAYS_AHEAD).toBe(14);
  });

  it('dayStartMs is midnight in Yerevan', () => {
    expect(dayStartMs('2026-10-28')).toBe(Date.parse('2026-10-27T20:00:00Z'));
  });
});

describe('isTooSoon', () => {
  // Now 10:30 in Yerevan (06:30Z): the hour started at 10:00, so the first free start is 12:00.
  const now = new Date('2026-10-28T06:30:00Z');

  it('closes the slots less than two hours after the start of the current hour', () => {
    expect(isTooSoon('2026-10-28', '11:00', now)).toBe(true);
    expect(isTooSoon('2026-10-28', '12:00', now)).toBe(false);
    expect(isTooSoon('2026-10-28', '13:00', now)).toBe(false);
  });

  it('steps once per hour, on the hour', () => {
    expect(isTooSoon('2026-10-28', '12:00', new Date('2026-10-28T06:59:59Z'))).toBe(false);
    expect(isTooSoon('2026-10-28', '12:00', new Date('2026-10-28T07:00:00Z'))).toBe(true);
  });

  it('is judged in Yerevan time: 22:30 UTC is already tomorrow morning there', () => {
    const lateEvening = new Date('2026-10-28T22:30:00Z'); // 02:30 on the 29th in Yerevan
    expect(isTooSoon('2026-10-28', '18:00', lateEvening)).toBe(true);
    expect(isTooSoon('2026-10-29', '09:00', lateEvening)).toBe(false);
  });

  it('closes every slot of a past day and none of a far future one', () => {
    expect(TIME_SLOTS.every((s) => isTooSoon('2026-10-27', s, now))).toBe(true);
    expect(TIME_SLOTS.some((s) => isTooSoon('2026-11-10', s, now))).toBe(false);
  });
});
