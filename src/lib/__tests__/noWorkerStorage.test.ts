import * as SecureStore from 'expo-secure-store';

import { loadNoWorkerSeen, saveNoWorkerSeen } from '@/lib/noWorkerStorage';

const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockStore.set(key, value)),
}));

beforeEach(() => mockStore.clear());

describe('noWorkerStorage', () => {
  it('remembers an order id and only that one', async () => {
    await saveNoWorkerSeen(7);
    expect(await loadNoWorkerSeen(7)).toBe(true);
    expect(await loadNoWorkerSeen(8)).toBe(false);
  });

  it('keeps the last 20 ids', async () => {
    for (let id = 1; id <= 25; id++) await saveNoWorkerSeen(id);
    expect(await loadNoWorkerSeen(5)).toBe(false);
    expect(await loadNoWorkerSeen(6)).toBe(true);
    expect(await loadNoWorkerSeen(25)).toBe(true);
  });

  it('counts unreadable storage as not seen', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('locked'));
    expect(await loadNoWorkerSeen(7)).toBe(false);
  });
});
