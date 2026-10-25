import { calculatePrice, formatAMD, isWeekendInYerevan, suggestedHours } from '../pricing';
import { isValidPhone, normalizePhone } from '../validation';

// 2026-10-21 is a Wednesday, 2026-10-24 a Saturday.
const WEDNESDAY_10AM = '2026-10-21T10:00:00+04:00';
const SATURDAY_10AM = '2026-10-24T10:00:00+04:00';

describe('suggestedHours', () => {
  it('starts from the apartment size and adds add-on hours', () => {
    expect(suggestedHours('2', { deep: false, windows: false })).toBe(3);
    expect(suggestedHours('2', { deep: true, windows: true })).toBe(6);
  });

  it('never goes above the maximum', () => {
    expect(suggestedHours('4plus', { deep: true, windows: true })).toBe(8);
  });
});

describe('calculatePrice', () => {
  it('multiplies hours by the hourly rate on weekdays', () => {
    expect(calculatePrice({ hours: 3, scheduledAt: WEDNESDAY_10AM })).toEqual({
      hours: 3,
      rate: 5000,
      base: 15000,
      weekendSurcharge: 0,
      total: 15000,
    });
  });

  it('adds a 10% weekend surcharge rounded to 100 AMD', () => {
    const price = calculatePrice({ hours: 3, scheduledAt: SATURDAY_10AM });
    expect(price.weekendSurcharge).toBe(1500);
    expect(price.total).toBe(16500);
  });

  it('prices "as soon as possible" by the current time', () => {
    expect(calculatePrice({ hours: 2, scheduledAt: null, now: new Date(SATURDAY_10AM) }).total).toBe(11000);
  });

  it('clamps hours to the allowed range', () => {
    expect(calculatePrice({ hours: 1, scheduledAt: WEDNESDAY_10AM }).hours).toBe(2);
    expect(calculatePrice({ hours: 50, scheduledAt: WEDNESDAY_10AM }).hours).toBe(10);
  });
});

describe('isWeekendInYerevan', () => {
  it('uses Yerevan time, not UTC', () => {
    // Friday 21:30 UTC is already Saturday 01:30 in Yerevan.
    expect(isWeekendInYerevan(new Date('2026-10-23T21:30:00Z'))).toBe(true);
    expect(isWeekendInYerevan(new Date('2026-10-23T19:30:00Z'))).toBe(false);
  });
});

describe('formatAMD', () => {
  it('groups thousands', () => {
    expect(formatAMD(1234567)).toBe('1 234 567 ֏');
    expect(formatAMD(900)).toBe('900 ֏');
  });
});

describe('phone validation', () => {
  it.each(['+374 91 123456', '091123456', '+374-77-12-34-56'])('accepts %s', (p) => {
    expect(isValidPhone(p)).toBe(true);
  });
  it.each(['', '12345', '+37491123', '+1 555 123 4567'])('rejects %s', (p) => {
    expect(isValidPhone(p)).toBe(false);
  });
  it('normalizes to +374', () => {
    expect(normalizePhone('091 12-34-56')).toBe('+37491123456');
  });
});
