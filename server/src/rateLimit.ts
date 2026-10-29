/** Counts per key in one-hour windows, kept in memory (a restart forgets them). */
export function hourlyCounter(limit: number) {
  const counts = new Map<string, { start: number; count: number }>();
  const current = (key: string) => {
    const now = Date.now();
    if (counts.size > 10_000) {
      for (const [k, v] of counts) if (now - v.start >= 3_600_000) counts.delete(k);
    }
    const prev = counts.get(key);
    const used = prev && now - prev.start < 3_600_000 ? prev : { start: now, count: 0 };
    counts.set(key, used);
    return used;
  };
  return {
    full: (key: string) => current(key).count >= limit,
    add: (key: string) => void current(key).count++,
    remove: (key: string) => void current(key).count--,
  };
}
