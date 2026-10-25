import { calculatePrice, estimatedHours, formatAMD, isWeekendInYerevan } from '../pricing';
import { isValidPhone, normalizePhone } from '../validation';

// 2026-10-21 is a Wednesday, 2026-10-24 a Saturday.
const WEDNESDAY_10AM = '2026-10-21T10:00:00+04:00';
const SATURDAY_10AM = '2026-10-24T10:00:00+04:00';

const NONE = { deep: false, windows: false };

describe('estimatedHours', () => {
  it('starts from the apartment size and adds add-on hours', () => {
    expect(estimatedHours('2', NONE)).toBe(3);
    expect(estimatedHours('2', { deep: true, windows: true })).toBe(6);
  });
});

describe('calculatePrice', () => {
  it('uses the fixed price for the apartment size on weekdays', () => {
    expect(calculatePrice({ size: '2', addons: NONE, scheduledAt: WEDNESDAY_10AM })).toEqual({
      base: 20000,
      deep: 0,
      windows: 0,
      weekendSurcharge: 0,
      total: 20000,
      hours: 3,
    });
  });

  it('adds deep cleaning as 60% of the base and windows as a flat price', () => {
    const price = calculatePrice({ size: '1', addons: { deep: true, windows: true }, scheduledAt: WEDNESDAY_10AM });
    expect([price.deep, price.windows, price.total]).toEqual([9000, 5000, 29000]);
  });

  it('adds a 10% weekend surcharge on everything, rounded to 100 AMD', () => {
    const price = calculatePrice({ size: 'studio', addons: { deep: true, windows: false }, scheduledAt: SATURDAY_10AM });
    // 12 000 + 7 200 = 19 200 → +1 920 → 1 900
    expect([price.weekendSurcharge, price.total]).toEqual([1900, 21100]);
  });

  it('prices "as soon as possible" by the current time', () => {
    expect(calculatePrice({ size: '2', addons: NONE, scheduledAt: null, now: new Date(SATURDAY_10AM) }).total).toBe(22000);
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
  it.each(['+374 91 123456', '091123456', '+374-77-12-34-56', '37491123456'])('accepts %s', (p) => {
    expect(isValidPhone(p)).toBe(true);
  });
  it.each(['', '12345', '+37491123', '+1 555 123 4567', '3749112345', '0374911234'])('rejects %s', (p) => {
    expect(isValidPhone(p)).toBe(false);
  });
  it('normalizes to +374', () => {
    expect(normalizePhone('091 12-34-56')).toBe('+37491123456');
    expect(normalizePhone('37491123456')).toBe('+37491123456');
  });
});
