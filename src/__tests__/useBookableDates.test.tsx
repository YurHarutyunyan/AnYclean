import { useBookableDates } from '@/lib/useBookableDates';
import { render } from '@/test/render';
import { act, useEffect } from 'react';

const shownRef = { current: [] as string[] };
function Probe() {
  const dates = useBookableDates();
  useEffect(() => {
    shownRef.current = dates;
  });
  return null;
}

afterEach(() => jest.useRealTimers());

it('moves on to the next day after midnight in Yerevan', async () => {
  jest.useFakeTimers();
  // 23:59:30 in Yerevan (UTC+4) on 5 January 2030, before the first booking day rolls over.
  jest.setSystemTime(new Date('2030-01-05T19:59:30Z'));
  await render(<Probe />);
  const before = shownRef.current;
  expect(before).not.toContain('2030-01-05');
  expect(before.length).toBeGreaterThan(0);

  await act(() => jest.advanceTimersByTimeAsync(61_000));
  expect(shownRef.current).not.toEqual(before);
  expect(shownRef.current.at(-1)! > before.at(-1)!).toBe(true);
});

it('keeps the same array while the days do not change', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2030-01-05T06:00:00Z'));
  await render(<Probe />);
  const before = shownRef.current;
  await act(() => jest.advanceTimersByTimeAsync(5 * 60_000));
  expect(shownRef.current).toBe(before);
});
