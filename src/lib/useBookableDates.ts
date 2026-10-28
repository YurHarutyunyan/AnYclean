import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { bookableDates } from '@/lib/dates';

/**
 * The days the client can book, kept current while the screen stays open: it moves on at midnight in Yerevan (and
 * when the last start time of today passes). Checked every minute and when the app comes back to the foreground.
 */
export function useBookableDates(): string[] {
  const [dates, setDates] = useState(() => bookableDates());
  useEffect(() => {
    const refresh = () => {
      const next = bookableDates();
      // The same days: keep the old array so nothing re-renders.
      setDates((prev) => (prev.join() === next.join() ? prev : next));
    };
    refresh();
    const timer = setInterval(refresh, 60_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);
  return dates;
}
