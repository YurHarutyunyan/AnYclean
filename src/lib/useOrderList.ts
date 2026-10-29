import { useCallback, useState } from 'react';

import { api, type OrderPage } from '@/lib/api';

/** Orders per page: the first load, and each "Show older orders". */
export const ORDER_PAGE = 20;

const NOTHING: OrderPage = { orders: [], hasMore: false };

/**
 * Joins a page into the list: newest first, no duplicates (the page's copy of an order wins). `hasMore` is the page's
 * answer, unless the list already reaches back past the page (a refresh of the first page after older pages were
 * loaded): then the list's answer stands.
 */
export function mergeOrderPage(list: OrderPage, page: OrderPage): OrderPage {
  const oldest = page.orders.at(-1)?.id;
  const reachesBack = oldest !== undefined && list.orders.some((o) => o.id < oldest);
  const byId = new Map([...list.orders, ...page.orders].map((o) => [o.id, o]));
  return {
    orders: [...byId.values()].sort((a, b) => b.id - a.id),
    hasMore: reachesBack ? list.hasMore : page.hasMore,
  };
}

/**
 * The client's orders, a page at a time. `load` fetches the first page (a refresh keeps the older pages already
 * loaded); `loadMore` fetches the page before the oldest order shown. On failure the last loaded list stays.
 */
export function useOrderList() {
  const [list, setList] = useState<OrderPage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const page = await api.listOrdersPage({ limit: ORDER_PAGE });
      setList((prev) => mergeOrderPage(prev ?? NOTHING, page));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    const oldest = list?.orders.at(-1);
    if (!list?.hasMore || !oldest) return;
    setLoadingMore(true);
    try {
      const page = await api.listOrdersPage({ limit: ORDER_PAGE, before: oldest.id });
      setList((prev) => mergeOrderPage(prev ?? NOTHING, page));
      setMoreError(null);
    } catch (err) {
      setMoreError(err);
    } finally {
      setLoadingMore(false);
    }
  }, [list]);

  return {
    orders: list?.orders ?? null,
    hasMore: list?.hasMore ?? false,
    error,
    loading,
    load,
    moreError,
    loadingMore,
    loadMore,
  };
}
