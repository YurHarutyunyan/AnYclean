// The day and start-time picker: free times come from the server, too-soon ones are closed here.
import { act, useEffect, useState } from 'react';

import { SlotPicker } from '@/components/SlotPicker';
import { ApiError, api } from '@/lib/api';
import { TIME_SLOTS } from '@shared/booking';
import { flush, render } from '@/test/render';

jest.mock('react-i18next', () => {
  const t = (key: string, o?: { returnObjects?: boolean }) =>
    o?.returnObjects
      ? key === 'time.months'
        ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
        : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : key;
  const value = { t, i18n: { language: 'en' } };
  return { useTranslation: () => value };
});
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), api: { slots: jest.fn() } }));

const mocked = api as unknown as { slots: jest.Mock };
const job = { size: '2' as const, deep: false, windows: false, district: null };

// Wednesday 12:00 in Yerevan: slots up to 13:00 are too soon, 14:00 and later are open.
const NOW = new Date('2026-10-28T08:00:00Z');
const reply = (free: string[]) => ({
  date: '2026-10-28',
  hours: 3,
  slots: TIME_SLOTS.map((time) => ({ time, available: free.includes(time) })),
});

const changes = { date: '', time: null as string | null };
function Harness({ initialTime = null, date = '2026-10-28', refreshKey, exclude }: { initialTime?: string | null; date?: string; refreshKey?: number; exclude?: number }) {
  const [d, setD] = useState(date);
  const [time, setTime] = useState<string | null>(initialTime);
  useEffect(() => {
    changes.date = d;
    changes.time = time;
  });
  return <SlotPicker date={d} onDateChange={setD} time={time} onTimeChange={setTime} job={job} refreshKey={refreshKey} exclude={exclude} />;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
      'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
      'setTimeout', 'clearTimeout',
    ],
  });
});
afterEach(() => jest.useRealTimers());

const isOpen = (screen: Awaited<ReturnType<typeof render>>, time: string) =>
  screen.root.container.queryAll(
    (n) => n.props.accessibilityState && n.props.accessibilityState.disabled === false && JSON.stringify(n.toJSON()).includes(`"${time}"`),
  ).length > 0;

describe('SlotPicker', () => {
  it('asks for the day\'s free times for the job and opens only those that are free and not too soon', async () => {
    mocked.slots.mockResolvedValue(reply(['10:00', '14:00', '16:00']));
    const screen = await render(<Harness exclude={9} />);
    expect(mocked.slots).toHaveBeenCalledWith({ date: '2026-10-28', ...job, exclude: 9 });
    // 10:00 is free for a cleaner but already too soon; 15:00 is not too soon but nobody is free.
    expect(isOpen(screen, '10:00')).toBe(false);
    expect(isOpen(screen, '14:00')).toBe(true);
    expect(isOpen(screen, '15:00')).toBe(false);
    expect(isOpen(screen, '16:00')).toBe(true);
  });

  it('shows a loading note, then nothing when there are free times', async () => {
    let answer: (r: unknown) => void = () => {};
    mocked.slots.mockReturnValue(new Promise((r) => (answer = r)));
    const screen = await render(<Harness />);
    expect(screen.text()).toContain('order.slotsLoading');
    await act(async () => answer(reply(['14:00'])));
    expect(screen.text()).not.toContain('order.slotsLoading');
    expect(screen.text()).not.toContain('order.noSlotsDay');
  });

  it('says so when the day has no free time', async () => {
    mocked.slots.mockResolvedValue(reply([]));
    const screen = await render(<Harness />);
    expect(screen.text()).toContain('order.noSlotsDay');
  });

  it('picks a time on tap', async () => {
    mocked.slots.mockResolvedValue(reply(['14:00']));
    const screen = await render(<Harness />);
    await screen.pressText('14:00');
    expect(changes.time).toBe('14:00');
  });

  it('when the server cannot be asked, keeps every not-too-soon time open and offers a retry', async () => {
    mocked.slots.mockRejectedValueOnce(new ApiError('network', 0));
    const screen = await render(<Harness />);
    expect(screen.text()).toContain('order.slotsError');
    expect(isOpen(screen, '10:00')).toBe(false);
    expect(isOpen(screen, '14:00')).toBe(true);
    expect(isOpen(screen, '18:00')).toBe(true);

    mocked.slots.mockResolvedValue(reply(['14:00']));
    await screen.pressText('order.slotsRetry');
    expect(mocked.slots).toHaveBeenCalledTimes(2);
    expect(screen.text()).not.toContain('order.slotsError');
    expect(isOpen(screen, '18:00')).toBe(false);
  });

  it('drops a picked time that is no longer free', async () => {
    mocked.slots.mockResolvedValue(reply(['16:00']));
    await render(<Harness initialTime="14:00" />);
    expect(changes.time).toBeNull();
  });

  it('keeps a picked time that is still free', async () => {
    mocked.slots.mockResolvedValue(reply(['14:00']));
    await render(<Harness initialTime="14:00" />);
    expect(changes.time).toBe('14:00');
  });

  it('moves to the first bookable day when the picked day has gone by', async () => {
    mocked.slots.mockResolvedValue(reply(['14:00']));
    await render(<Harness date="2026-10-20" />);
    expect(changes.date).toBe('2026-10-28');
  });

  it('asks again when the refresh key changes (the server said the time was just taken)', async () => {
    mocked.slots.mockResolvedValue(reply(['14:00']));
    const screen = await render(<Harness refreshKey={0} />);
    expect(mocked.slots).toHaveBeenCalledTimes(1);
    await screen.root.render(<Harness refreshKey={1} />);
    await flush();
    expect(mocked.slots).toHaveBeenCalledTimes(2);
  });
});
