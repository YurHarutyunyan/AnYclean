// useSlots: which of a day's start times have a free cleaner.
import { act, useEffect } from 'react';

import { ApiError, api } from '@/lib/api';
import { type SlotQuery, useSlots } from '@/lib/useSlots';
import { render } from '@/test/render';

jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), api: { slots: jest.fn() } }));
const mocked = api as unknown as { slots: jest.Mock };

type Seen = ReturnType<typeof useSlots>;
let seen: Seen;
function Probe({ query, refreshKey = 0 }: { query: SlotQuery | null; refreshKey?: number }) {
  const result = useSlots(query, refreshKey);
  useEffect(() => {
    seen = result;
  });
  return null;
}

const base: SlotQuery = { date: '2026-10-28', size: '2', deep: false, windows: false, district: null };
const answer = (date: string, times: string[]) => ({
  date,
  hours: 3,
  slots: times.map((time) => ({ time, available: true })),
});
const deferred = () => {
  let resolve: (v: unknown) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

beforeEach(() => jest.clearAllMocks());

describe('useSlots', () => {
  it('asks nothing without a query', async () => {
    await render(<Probe query={null} />);
    expect(mocked.slots).not.toHaveBeenCalled();
    expect(seen).toMatchObject({ slots: null, loading: false, failed: false });
  });

  it('loads, then gives the day\'s slots', async () => {
    const pending = deferred();
    mocked.slots.mockReturnValue(pending.promise);
    await render(<Probe query={base} />);
    expect(seen).toMatchObject({ slots: null, loading: true, failed: false });
    await act(async () => pending.resolve(answer('2026-10-28', ['14:00'])));
    expect(seen.loading).toBe(false);
    expect(seen.slots).toEqual([{ time: '14:00', available: true }]);
  });

  it('reports a failure and retries', async () => {
    mocked.slots.mockRejectedValueOnce(new ApiError('network', 0));
    await render(<Probe query={base} />);
    expect(seen).toMatchObject({ slots: null, loading: false, failed: true });

    mocked.slots.mockResolvedValueOnce(answer('2026-10-28', ['15:00']));
    await act(async () => seen.retry());
    expect(mocked.slots).toHaveBeenCalledTimes(2);
    expect(seen.failed).toBe(false);
    expect(seen.slots).toEqual([{ time: '15:00', available: true }]);
  });

  it('keeps the last answer for the same day while asking again for a changed job', async () => {
    mocked.slots.mockResolvedValueOnce(answer('2026-10-28', ['14:00']));
    const screen = await render(<Probe query={base} />);
    const next = deferred();
    mocked.slots.mockReturnValue(next.promise);
    await act(async () => screen.root.render(<Probe query={{ ...base, deep: true }} />));
    expect(seen.loading).toBe(true);
    expect(seen.slots).toEqual([{ time: '14:00', available: true }]);

    await act(async () => next.resolve(answer('2026-10-28', ['16:00'])));
    expect(seen.slots).toEqual([{ time: '16:00', available: true }]);
  });

  it('shows no old slots for another day while the new day loads', async () => {
    mocked.slots.mockResolvedValueOnce(answer('2026-10-28', ['14:00']));
    const screen = await render(<Probe query={base} />);
    mocked.slots.mockReturnValue(deferred().promise);
    await act(async () => screen.root.render(<Probe query={{ ...base, date: '2026-10-29' }} />));
    expect(seen.slots).toBeNull();
    expect(seen.loading).toBe(true);
  });

  it('ignores a late answer for a query that has been replaced', async () => {
    const slow = deferred();
    mocked.slots.mockReturnValueOnce(slow.promise);
    const screen = await render(<Probe query={base} />);
    mocked.slots.mockResolvedValue(answer('2026-10-29', ['09:00']));
    await act(async () => screen.root.render(<Probe query={{ ...base, date: '2026-10-29' }} />));
    await act(async () => slow.resolve(answer('2026-10-28', ['14:00'])));
    expect(seen.slots).toEqual([{ time: '09:00', available: true }]);
  });

  it('asks again when the refresh key changes', async () => {
    mocked.slots.mockResolvedValue(answer('2026-10-28', ['14:00']));
    const screen = await render(<Probe query={base} refreshKey={0} />);
    await act(async () => screen.root.render(<Probe query={base} refreshKey={1} />));
    expect(mocked.slots).toHaveBeenCalledTimes(2);
  });

  it('does not ask again for a query that is equal but a new object', async () => {
    mocked.slots.mockResolvedValue(answer('2026-10-28', ['14:00']));
    const screen = await render(<Probe query={base} />);
    await act(async () => screen.root.render(<Probe query={{ ...base }} />));
    expect(mocked.slots).toHaveBeenCalledTimes(1);
  });
});
