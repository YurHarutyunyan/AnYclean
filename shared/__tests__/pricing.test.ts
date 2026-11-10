import {
  addonPrice,
  APARTMENT_SIZES,
  BASE_PRICES,
  calculatePrice,
  estimatedHours,
  formatAMD,
  isAllowedPrice,
  isWeekendInYerevan,
  areaText,
  parseAreaM2,
  pricedSize,
  snapPrice,
  WINDOWS_PRICE,
} from '../pricing';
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

describe('snapPrice', () => {
  it('puts every amount on the nearest allowed round hundred', () => {
    const allowed: number[] = [];
    for (let c = 100; c <= 101_000; c += 100) if (isAllowedPrice(c)) allowed.push(c);
    for (let n = 1; n <= 100_000; n++) {
      const got = snapPrice(n);
      expect(isAllowedPrice(got)).toBe(true);
      const nearest = Math.min(...allowed.filter((c) => Math.abs(c - n) <= 500).map((c) => Math.abs(c - n)));
      expect(Math.abs(got - n)).toBe(nearest);
    }
  });

  it('sends a tie to the lower price and keeps allowed prices as they are', () => {
    expect(snapPrice(500)).toBe(300);
    expect(snapPrice(1000)).toBe(800);
    expect(snapPrice(4700)).toBe(4700);
    expect(snapPrice(10_200)).toBe(10_200);
    expect(snapPrice(5000)).toBe(4800);
  });

  it('gives 0 for zero, negatives and NaN', () => {
    expect([snapPrice(0), snapPrice(-5), snapPrice(NaN)]).toEqual([0, 0, 0]);
  });

  it('knows which prices are allowed', () => {
    for (const ok of [200, 300, 700, 800, 4700, 10_200, 15_800]) expect(isAllowedPrice(ok)).toBe(true);
    for (const bad of [0, 100, 400, 500, 600, 900, 1000, 4698, 10_250, -200]) expect(isAllowedPrice(bad)).toBe(false);
  });
});

describe('area', () => {
  it('prices by the rooms, or by a larger size when the area does not fit them', () => {
    expect(pricedSize('2', null)).toBe('2');
    expect(pricedSize('2', 75)).toBe('2');
    expect(pricedSize('2', 76)).toBe('3');
    expect(pricedSize('2', 92)).toBe('3');
    expect(pricedSize('3', 40)).toBe('3'); // a small area never lowers the price
    expect(pricedSize('studio', 500)).toBe('4plus');
    const p = calculatePrice({ size: '2', areaM2: 92, addons: NONE, scheduledAt: WEDNESDAY_10AM });
    expect(p).toMatchObject({ base: BASE_PRICES['3'], hours: 4, pricedAs: '3' });
  });

  it('adds every m² over 130 to the 4+ price, and an hour per 30 m² started', () => {
    const p = calculatePrice({ size: '4plus', areaM2: 160, addons: { deep: true, windows: false }, scheduledAt: WEDNESDAY_10AM });
    expect(p.base).toBe(snapPrice(BASE_PRICES['4plus'] + 30 * 230));
    expect(p.deep).toBe(snapPrice(p.base * 0.6));
    expect(estimatedHours('4plus', NONE, 160)).toBe(6);
    expect(estimatedHours('4plus', NONE, 161)).toBe(7);
    expect(isAllowedPrice(p.total)).toBe(true);
  });

  it('shows a picked range as from–to, the first from 0', () => {
    expect(areaText(35, false)).toBe('0–35');
    expect(areaText(75, false)).toBe('51–75');
    expect(areaText(68)).toBe('68');
  });

  it('reads only a whole number of m² in range', () => {
    expect(parseAreaM2(' 65 ')).toBe(65);
    expect(parseAreaM2('9')).toBeNull();
    expect(parseAreaM2('1001')).toBeNull();
    expect(parseAreaM2('65.5')).toBeNull();
    expect(parseAreaM2('')).toBeNull();
  });
});

describe('calculatePrice', () => {
  it('uses the fixed price for the apartment size on weekdays', () => {
    expect(calculatePrice({ size: '2', addons: NONE, scheduledAt: WEDNESDAY_10AM })).toEqual({
      base: 20_700,
      deep: 0,
      windows: 0,
      weekendSurcharge: 0,
      total: 20_700,
      rounding: 0,
      hours: 3,
      pricedAs: '2',
    });
  });

  it('adds deep cleaning as about 60% of the base and windows as a flat price', () => {
    const price = calculatePrice({ size: '1', addons: { deep: true, windows: true }, scheduledAt: WEDNESDAY_10AM });
    expect(price.deep).toBe(snapPrice(BASE_PRICES['1'] * 0.6));
    expect(price.windows).toBe(WINDOWS_PRICE);
    expect(price.total).toBe(snapPrice(price.base + price.deep + price.windows));
  });

  it('adds a weekend surcharge of about 10% on everything', () => {
    const price = calculatePrice({ size: 'studio', addons: { deep: true, windows: false }, scheduledAt: SATURDAY_10AM });
    const subtotal = BASE_PRICES.studio + addonPrice('deep', 'studio');
    // The snapping difference of the total is folded into the surcharge, so it can sit a step off the 10%.
    expect(Math.abs(price.weekendSurcharge - snapPrice(subtotal * 0.1))).toBeLessThanOrEqual(500);
    expect(price.total).toBe(snapPrice(subtotal + snapPrice(subtotal * 0.1)));
  });

  it('prices "as soon as possible" by the current time', () => {
    const soon = calculatePrice({ size: '2', addons: NONE, scheduledAt: null, now: new Date(SATURDAY_10AM) });
    expect(soon.weekendSurcharge).toBeGreaterThan(0);
    expect(soon.total).toBe(snapPrice(BASE_PRICES['2'] + snapPrice(BASE_PRICES['2'] * 0.1)));
  });

  it('prices every size, add-on set and weekday or weekend in allowed amounts that add up', () => {
    for (const size of APARTMENT_SIZES) {
      for (const deep of [false, true]) {
        for (const windows of [false, true]) {
          for (const at of [WEDNESDAY_10AM, SATURDAY_10AM]) {
            const p = calculatePrice({ size, addons: { deep, windows }, scheduledAt: at });
            const lines = [p.base, p.deep, p.windows, p.weekendSurcharge].filter((n) => n > 0);
            for (const n of [...lines, p.total]) expect(isAllowedPrice(n)).toBe(true);
            expect(p.base + p.deep + p.windows + p.weekendSurcharge + p.rounding).toBe(p.total);
            // Folded into a line when that keeps the line allowed; the leftover is a few hundred at most.
            expect(Math.abs(p.rounding)).toBeLessThanOrEqual(400);
          }
        }
      }
    }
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
