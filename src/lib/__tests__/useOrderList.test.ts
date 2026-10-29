// Joining pages of the order list: order, duplicates, and whether older orders remain.
import { mergeOrderPage } from '@/lib/useOrderList';
import type { OrderSummary } from '@shared/types';

const order = (id: number, address = `Street ${id}`) => ({ id, address }) as unknown as OrderSummary;
const ids = (page: { orders: OrderSummary[] }) => page.orders.map((o) => o.id);

describe('mergeOrderPage', () => {
  it('appends an older page after the list, and takes its hasMore', () => {
    const first = { orders: [order(40), order(39)], hasMore: true };
    const older = { orders: [order(38), order(37)], hasMore: false };
    expect(mergeOrderPage(first, older)).toEqual({
      orders: [order(40), order(39), order(38), order(37)],
      hasMore: false,
    });
  });

  it('keeps one copy of an order that is in both pages, the newer copy from the page', () => {
    const list = { orders: [order(5, 'Old address')], hasMore: true };
    const page = { orders: [order(5, 'New address'), order(4)], hasMore: true };
    const merged = mergeOrderPage(list, page);
    expect(ids(merged)).toEqual([5, 4]);
    expect(merged.orders[0].address).toBe('New address');
  });

  it('keeps the list in order newest first, whatever order the pages arrive in', () => {
    const list = { orders: [order(10), order(9)], hasMore: true };
    expect(ids(mergeOrderPage(list, { orders: [order(12), order(11)], hasMore: false }))).toEqual([12, 11, 10, 9]);
  });

  it('a refresh of the first page keeps the older pages and their hasMore', () => {
    const loaded = { orders: [order(40), order(39), order(38), order(37)], hasMore: false };
    const refreshed = { orders: [order(41), order(40)], hasMore: true };
    expect(mergeOrderPage(loaded, refreshed)).toEqual({
      orders: [order(41), order(40), order(39), order(38), order(37)],
      hasMore: false,
    });
  });

  it('a refresh of the first page takes its hasMore when nothing older was loaded', () => {
    const loaded = { orders: [order(40), order(39)], hasMore: true };
    const refreshed = { orders: [order(41), order(40)], hasMore: true };
    expect(mergeOrderPage(loaded, refreshed)).toEqual({ orders: [order(41), order(40), order(39)], hasMore: true });
  });

  it('an empty page with no older orders ends the list and keeps the ones shown', () => {
    const list = { orders: [order(3), order(2)], hasMore: true };
    expect(mergeOrderPage(list, { orders: [], hasMore: false })).toEqual({
      orders: [order(3), order(2)],
      hasMore: false,
    });
  });
});
