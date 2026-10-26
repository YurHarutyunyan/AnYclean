import { FREE_CANCEL_HOURS, isLateChange, isRepeatEvery } from '@shared/policy';
import { bookableDates, slotOf } from '../dates';

// NOW is Sunday 1 Nov 2026 at noon in Yerevan (UTC+4).
const NOW = new Date('2026-11-01T12:00:00+04:00');

describe('isLateChange (what the cancel confirmation tells the client)', () => {
  it(`is free until ${FREE_CANCEL_HOURS} hours before the start`, () => {
    const at = (iso: string) => ({ scheduledAt: iso, status: 'assigned' as const });
    expect(isLateChange(at('2026-11-02T12:00:00+04:00'), NOW)).toBe(false); // exactly 24 h
    expect(isLateChange(at('2026-11-02T11:00:00+04:00'), NOW)).toBe(true); // 23 h
    expect(isLateChange(at('2026-11-03T10:00:00+04:00'), NOW)).toBe(false);
  });

  it('"as soon as possible": free while searching, late once a cleaner is assigned', () => {
    expect(isLateChange({ scheduledAt: null, status: 'searching' }, NOW)).toBe(false);
    expect(isLateChange({ scheduledAt: null, status: 'assigned' }, NOW)).toBe(true);
  });
});

describe('isRepeatEvery', () => {
  it('accepts weekly and every 2 weeks only', () => {
    expect(isRepeatEvery(7)).toBe(true);
    expect(isRepeatEvery(14)).toBe(true);
    expect(isRepeatEvery(5)).toBe(false);
    expect(isRepeatEvery('7')).toBe(false);
  });
});

describe('slotOf', () => {
  it('gives the Yerevan day and time the pickers show', () => {
    expect(slotOf('2026-11-02T06:00:00.000Z')).toEqual({ date: '2026-11-02', time: '10:00' });
    // 22:00 UTC is already the next day in Yerevan.
    expect(slotOf('2026-11-01T22:00:00.000Z')).toEqual({ date: '2026-11-02', time: '02:00' });
  });
});

describe('bookableDates', () => {
  it('skips today once its last slot is too soon', () => {
    // 17:30 Yerevan: 18:00 is less than 2 hours after the current hour.
    expect(bookableDates(new Date('2026-11-01T17:30:00+04:00'))[0]).toBe('2026-11-02');
    expect(bookableDates(NOW)[0]).toBe('2026-11-01');
  });
});
