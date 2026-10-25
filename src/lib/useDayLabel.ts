import { useTranslation } from 'react-i18next';

import { addDays, dateParts } from '@shared/booking';
import { todayKey } from '@/lib/dates';

// Formatted by hand instead of Intl: Armenian locale data isn't reliably bundled on Android.
// Keys are Yerevan dates, so "today" is Yerevan's today too.
export function useDayLabel() {
  const { t } = useTranslation();
  const weekdays = t('time.weekdays', { returnObjects: true }) as string[];
  const months = t('time.months', { returnObjects: true }) as string[];

  return {
    weekday: (key: string) => {
      const today = todayKey();
      if (key === today) return t('time.today');
      if (key === addDays(today, 1)) return t('time.tomorrow');
      return weekdays[dateParts(key).weekday];
    },
    short: (key: string) => {
      const d = dateParts(key);
      return `${d.day} ${months[d.month]}`;
    },
    full: (key: string) => {
      const d = dateParts(key);
      return `${weekdays[d.weekday]}, ${d.day} ${months[d.month]}`;
    },
  };
}
