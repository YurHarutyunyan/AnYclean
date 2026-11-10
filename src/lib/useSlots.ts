import { useEffect, useState } from 'react';

import type { District } from '@shared/districts';
import type { ApartmentSize } from '@shared/pricing';
import { api } from '@/lib/api';
import { type Slot } from '@/lib/dates';

export type SlotQuery = {
  date: string;
  size: ApartmentSize | null;
  /** The area in m², once a valid one is typed. */
  areaM2?: number | null;
  deep: boolean;
  windows: boolean;
  district: District | null;
  /** The order being moved. */
  exclude?: number;
  /** A favourite cleaner: only the times she is free. */
  preferred?: number | null;
};

type Result = { key: string; date: string; slots: Slot[] | null };

/**
 * Which of the day's start times have a free cleaner, from the server. Asks again when the job changes;
 * meanwhile the last answer for the same day stays on screen. `query` null (e.g. "as soon as possible") asks nothing.
 * A new `refreshKey` asks again (e.g. after the server said a time was just taken).
 */
export function useSlots(query: SlotQuery | null, refreshKey = 0) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const queryKey = query ? JSON.stringify(query) : null;
  const key = queryKey ? `${queryKey}#${attempt}#${refreshKey}` : null;

  useEffect(() => {
    if (!queryKey || !key) return;
    const q = JSON.parse(queryKey) as SlotQuery;
    let current = true;
    api.slots(q).then(
      (r) => current && setResult({ key, date: q.date, slots: r.slots }),
      () => current && setResult({ key, date: q.date, slots: null }),
    );
    return () => {
      current = false;
    };
  }, [queryKey, key]);

  const done = result && result.key === key ? result : null;
  const stale = result && query && result.date === query.date && result.slots ? result.slots : null;
  return {
    /** The latest answer, or the previous one for the same day while asking again; null if none yet. */
    slots: done ? done.slots : stale,
    loading: !!key && !done,
    failed: !!done && done.slots === null,
    retry: () => setAttempt((n) => n + 1),
  };
}
