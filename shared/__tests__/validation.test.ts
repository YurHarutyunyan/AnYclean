import { parseGuide, FACE_STEPS } from '../guided';
import { ALLOWED_TRANSITIONS, CANCELLABLE, isFinal, ORDER_STATUSES, STATUS_FLOW } from '../types';
import { isValidEmail, normalizeEmail, normalizePhone } from '../validation';

describe('normalizePhone', () => {
  it('accepts the common ways of writing an Armenian mobile', () => {
    for (const p of ['+37499123456', '37499123456', '099123456', '099 123 456', '(099) 12-34-56', '+374 99 123 456']) {
      expect(normalizePhone(p)).toBe('+37499123456');
    }
  });

  it('rejects wrong lengths, other countries and junk', () => {
    for (const p of ['', '99123456', '+7999123456', '+3749912345', '+374991234567', '09912345a', '+37499123456x']) {
      expect(normalizePhone(p)).toBeNull();
    }
  });
});

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => {
    expect(normalizeEmail('  Anna@Example.COM ')).toBe('anna@example.com');
  });

  it('rejects what cannot be an address', () => {
    for (const e of ['', 'anna', 'anna@', '@example.com', 'anna@example', 'an na@example.com', 'a@b.c', 'a@@b.com']) {
      expect(isValidEmail(e)).toBe(false);
    }
    expect(isValidEmail(`${'a'.repeat(250)}@b.com`)).toBe(false);
  });
});

describe('parseGuide', () => {
  const allSteps = FACE_STEPS.join(',');

  it('counts as guided only when every step is reported', () => {
    expect(parseGuide({ guided: '1', steps: allSteps })).toEqual({ guided: true, steps: [...FACE_STEPS], note: '' });
    expect(parseGuide({ guided: '1', steps: 'face,clear' })).toEqual({ guided: false, steps: [], note: '' });
  });

  it('ignores a guided claim without the flag, and unknown steps', () => {
    expect(parseGuide({ guided: '0', steps: allSteps }).guided).toBe(false);
    expect(parseGuide({ guided: '1', steps: `${allSteps},hacked` }).steps).not.toContain('hacked');
  });

  it('keeps the reason for an unguided photo, and drops it for a guided one', () => {
    expect(parseGuide({ note: 'cannot' }).note).toBe('cannot');
    expect(parseGuide({ note: 'unavailable' }).note).toBe('unavailable');
    expect(parseGuide({ note: 'because' }).note).toBe('');
    expect(parseGuide({ guided: '1', steps: allSteps, note: 'cannot' }).note).toBe('');
    expect(parseGuide({})).toEqual({ guided: false, steps: [], note: '' });
  });
});

describe('order status rules', () => {
  it('has no way out of done or cancelled', () => {
    expect(ALLOWED_TRANSITIONS.done).toEqual([]);
    expect(ALLOWED_TRANSITIONS.cancelled).toEqual([]);
    expect(ORDER_STATUSES.filter(isFinal)).toEqual(['done', 'cancelled']);
  });

  it('never skips a step forward: only the next one, or cancelling', () => {
    expect(ALLOWED_TRANSITIONS.searching).not.toContain('in_progress');
    expect(ALLOWED_TRANSITIONS.assigned).not.toContain('done');
    expect(ALLOWED_TRANSITIONS.on_the_way).not.toContain('done');
    expect(ALLOWED_TRANSITIONS.in_progress).toEqual(['done', 'cancelled']);
  });

  it('lets the client cancel only before the cleaner is on her way', () => {
    expect(CANCELLABLE).toEqual(['searching', 'assigned']);
    for (const s of CANCELLABLE) expect(ALLOWED_TRANSITIONS[s]).toContain('cancelled');
  });

  it('the progress flow runs through every non-cancelled status in order', () => {
    expect(STATUS_FLOW).toEqual(ORDER_STATUSES.filter((s) => s !== 'cancelled'));
  });
});
