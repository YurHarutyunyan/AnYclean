import { useEffect } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { District } from '@shared/districts';
import type { ApartmentSize } from '@shared/pricing';
import { Text } from '@/components/Text';
import { Chip } from '@/components/ui';
import { slotsFor } from '@/lib/dates';
import { selectionFeedback } from '@/lib/haptics';
import { useBookableDates } from '@/lib/useBookableDates';
import { useDayLabel } from '@/lib/useDayLabel';
import { useSlots } from '@/lib/useSlots';
import { font, makeStyles, spacing, TOUCH_TARGET } from '@/theme';

type Props = {
  date: string;
  onDateChange: (date: string) => void;
  time: string | null;
  onTimeChange: (time: string | null) => void;
  /** The job the free cleaners are checked for. */
  job: { size: ApartmentSize | null; areaM2?: number | null; deep: boolean; windows: boolean; district: District | null; preferred?: number | null };
  /** The order being moved: it doesn't hold a cleaner against itself. */
  exclude?: number;
  /** Change it to ask the server again, e.g. after it said the picked time was just taken. */
  refreshKey?: number;
  /** What to say when the day has no free time (default: pick another day). */
  noSlotsText?: string;
};

/**
 * Day and start-time picker used by the new order form and "Change time". Free cleaners for the day and job come
 * from the server; too-soon slots are closed here as well. If the server can't be asked, every not-too-soon slot
 * stays open: the server still checks when the order is sent.
 */
export function SlotPicker({ date, onDateChange, time, onTimeChange, job, exclude, refreshKey, noSlotsText }: Props) {
  const styles = useStyles();
  const { t } = useTranslation();
  const dayLabel = useDayLabel();
  const dates = useBookableDates();
  const freeSlots = useSlots({ date, ...job, exclude }, refreshKey);
  const slots = slotsFor(date).map((s) => {
    if (freeSlots.failed) return s;
    const free = freeSlots.slots?.find((f) => f.time === s.time)?.available ?? false;
    return { ...s, available: s.available && free };
  });
  const noSlots = !freeSlots.loading && !slots.some((s) => s.available);
  const pickedGone = !!time && !freeSlots.loading && !slots.find((s) => s.time === time)?.available;

  // The picked day has gone by (the screen was open past midnight): move to the first bookable one.
  const dayGone = dates.length > 0 && !dates.includes(date);
  useEffect(() => {
    if (dayGone) onDateChange(dates[0]);
  }, [dayGone, dates, onDateChange]);

  // A picked time that is no longer free (another day, a longer job, another district) is dropped.
  useEffect(() => {
    if (pickedGone) onTimeChange(null);
  }, [pickedGone, onTimeChange]);

  const chooseDate = (d: string) => {
    onDateChange(d);
    if (time && !slotsFor(d).find((s) => s.time === time)?.available) onTimeChange(null);
  };
  const retry = () => {
    selectionFeedback();
    freeSlots.retry();
  };

  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dates}>
        {dates.map((d) => (
          <Chip
            key={d}
            sublabel={dayLabel.weekday(d)}
            label={dayLabel.short(d)}
            selected={d === date}
            onPress={() => chooseDate(d)}
          />
        ))}
      </ScrollView>
      <View style={styles.slots}>
        {slots.map((s) => (
          <View key={s.time} style={styles.slot}>
            <Chip
              label={s.time}
              selected={s.time === time}
              disabled={!s.available}
              onPress={() => onTimeChange(s.time)}
            />
          </View>
        ))}
      </View>
      {freeSlots.loading ? (
        <Text style={styles.note} accessibilityLiveRegion="polite">
          {t('order.slotsLoading')}
        </Text>
      ) : freeSlots.failed ? (
        <View style={styles.row}>
          <Text style={[styles.note, styles.flex]} accessibilityLiveRegion="polite">
            {t('order.slotsError')}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={retry}
            hitSlop={spacing.sm}
            style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
          >
            <Text style={styles.action}>{t('order.slotsRetry')}</Text>
          </Pressable>
        </View>
      ) : noSlots ? (
        <Text style={styles.note} accessibilityLiveRegion="polite">
          {noSlotsText ?? t('order.noSlotsDay')}
        </Text>
      ) : null}
    </>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dates: { gap: spacing.sm, paddingVertical: 2 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -spacing.xs },
  slot: { width: '33.333%', padding: spacing.xs },
  note: { fontSize: font.sm, color: colors.textMuted, lineHeight: 18 },
  action: { fontSize: font.sm, fontWeight: '600', color: colors.primary },
  retry: { minHeight: TOUCH_TARGET, justifyContent: 'center' },
}));
