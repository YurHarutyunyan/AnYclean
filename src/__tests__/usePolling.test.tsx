import { act } from 'react';
import { AppState } from 'react-native';

import { usePolling } from '@/lib/usePolling';
import { render } from '@/test/render';

jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));

let appState = 'active';
let onChange: (state: string) => void = () => {};
const removed = jest.fn();

beforeEach(() => {
  jest.useFakeTimers();
  appState = 'active';
  removed.mockClear();
  Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => appState });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (s: string) => void) => {
    onChange = listener;
    return { remove: removed };
  }) as never);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function Poller({ load, poll = true }: { load: () => Promise<unknown>; poll?: boolean }) {
  usePolling(load, 1000, poll);
  return null;
}

const tick = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

describe('usePolling', () => {
  it('loads at once, then every interval', async () => {
    const load = jest.fn(async () => {});
    await render(<Poller load={load} />);
    expect(load).toHaveBeenCalledTimes(1);
    await tick(3000);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('skips a tick while the previous load is still running', async () => {
    let finish = () => {};
    const load = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    await render(<Poller load={load} />);
    await tick(3000);
    expect(load).toHaveBeenCalledTimes(1);
    finish();
    await tick(1000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not poll when told not to, but still loads once', async () => {
    const load = jest.fn(async () => {});
    await render(<Poller load={load} poll={false} />);
    await tick(5000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('pauses in the background and refreshes at once on return', async () => {
    const load = jest.fn(async () => {});
    await render(<Poller load={load} />);
    act(() => onChange('background'));
    await tick(5000);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => onChange('active'));
    expect(load).toHaveBeenCalledTimes(2);
    await tick(1000);
    expect(load).toHaveBeenCalledTimes(3);
  });
});
