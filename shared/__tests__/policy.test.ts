import { FREE_CANCEL_HOURS, isLateChange, isRepeatEvery, REPEAT_EVERY_DAYS } from '../policy';

const now = new Date('2026-10-28T08:00:00Z');
const inHours = (h: number) => new Date(now.getTime() + h * 3_600_000).toISOString();

describe('isLateChange', () => {
  it('is free more than 24 hours before the start and late inside it', () => {
    expect(isLateChange({ scheduledAt: inHours(FREE_CANCEL_HOURS + 1), status: 'assigned' }, now)).toBe(false);
    expect(isLateChange({ scheduledAt: inHours(FREE_CANCEL_HOURS - 1), status: 'assigned' }, now)).toBe(true);
  });

  it('is free at exactly 24 hours and late a second after', () => {
    expect(isLateChange({ scheduledAt: inHours(FREE_CANCEL_HOURS), status: 'searching' }, now)).toBe(false);
    const justInside = new Date(now.getTime() + FREE_CANCEL_HOURS * 3_600_000 - 1000).toISOString();
    expect(isLateChange({ scheduledAt: justInside, status: 'searching' }, now)).toBe(true);
  });

  it('counts a start already in the past as late', () => {
    expect(isLateChange({ scheduledAt: inHours(-1), status: 'assigned' }, now)).toBe(true);
  });

  it('as soon as possible: free while searching, late once a cleaner is assigned', () => {
    expect(isLateChange({ scheduledAt: null, status: 'searching' }, now)).toBe(false);
    expect(isLateChange({ scheduledAt: null, status: 'assigned' }, now)).toBe(true);
  });
});

describe('isRepeatEvery', () => {
  it('accepts weekly and every two weeks only', () => {
    expect([...REPEAT_EVERY_DAYS]).toEqual([7, 14]);
    expect(isRepeatEvery(7)).toBe(true);
    expect(isRepeatEvery(14)).toBe(true);
    expect(isRepeatEvery(10)).toBe(false);
    expect(isRepeatEvery('7')).toBe(false);
    expect(isRepeatEvery(null)).toBe(false);
  });
});
