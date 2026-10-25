import { useTranslation } from 'react-i18next';

import { fromDateKey, toDateKey } from '@/lib/dates';

// Formatted by hand instead of Intl: Armenian locale data isn't reliably bundled on Android.
export function useDayLabel() {
  const { t } = useTranslation();
  const weekdays = t('time.weekdays', { returnObjects: true }) as string[];
  const months = t('time.months', { returnObjects: true }) as string[];

  return {
    weekday: (key: string) => {
      const now = new Date();
      if (key === toDateKey(now)) return t('time.today');
      if (key === toDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))) {
        return t('time.tomorrow');
      }
      return weekdays[fromDateKey(key).getDay()];
    },
    short: (key: string) => {
      const d = fromDateKey(key);
      return `${d.getDate()} ${months[d.getMonth()]}`;
    },
    full: (key: string) => {
      const d = fromDateKey(key);
      return `${weekdays[d.getDay()]}, ${d.getDate()} ${months[d.getMonth()]}`;
    },
  };
}
