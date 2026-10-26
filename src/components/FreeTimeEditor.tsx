// A cleaner's free times: pick days and hours to add them; each one in the list can be removed.
// Every change is saved right away (the parent calls the server).
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { addDays, FREE_TIME_DAYS_AHEAD } from '@shared/booking';
import type { FreePeriod } from '@shared/types';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { ErrorNotice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Chip, Section, Stepper } from '@/components/ui';
import { todayKey } from '@/lib/dates';
import { useDayLabel } from '@/lib/useDayLabel';
import { colors, font, spacing, TOUCH_TARGET } from '@/theme';

const clock = (h: number) => `${String(h).padStart(2, '0')}:00`;

type Props = {
  periods: FreePeriod[];
  onAdd: (dates: string[], from: number, to: number) => Promise<unknown>;
  onRemove: (id: number) => Promise<unknown>;
};

export function FreeTimeEditor({ periods, onAdd, onRemove }: Props) {
  const { t } = useTranslation();
  const dayLabel = useDayLabel();
  const days = useMemo(() => {
    const today = todayKey();
    return Array.from({ length: FREE_TIME_DAYS_AHEAD }, (_, i) => addDays(today, i));
  }, []);
  const [picked, setPicked] = useState<string[]>([]);
  const [from, setFrom] = useState(9);
  const [to, setTo] = useState(18);
  const [error, setError] = useState<unknown>(null);
  const [removing, setRemoving] = useState<number | null>(null);

  const toggleDay = (d: string) => setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d]));

  const add = async () => {
    setError(null);
    try {
      await onAdd(picked, from, to);
      setPicked([]);
    } catch (err) {
      setError(err);
    }
  };

  const remove = async (id: number) => {
    setError(null);
    setRemoving(id);
    try {
      await onRemove(id);
    } catch (err) {
      setError(err);
    } finally {
      setRemoving(null);
    }
  };

  return (
    <Section title={t('cleaner.freeTimeTitle')} hint={t('cleaner.freeTimeHint')}>
      {periods.length === 0 ? (
        <Text style={styles.empty}>{t('cleaner.noFreeTime')}</Text>
      ) : (
        <Card style={styles.list}>
          {periods.map((p, i) => (
            <View key={p.id} style={[styles.period, i > 0 && styles.divider]}>
              <Icon name="calendar" size={20} color={colors.textMuted} />
              <Text style={styles.periodDay}>{dayLabel.full(p.date)}</Text>
              <Text style={styles.periodHours}>
                {clock(p.from)}–{clock(p.to)}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('cleaner.removePeriod', {
                  day: dayLabel.full(p.date),
                  from: clock(p.from),
                  to: clock(p.to),
                })}
                disabled={removing !== null}
                onPress={() => remove(p.id)}
                hitSlop={6}
                style={({ pressed }) => [styles.remove, (pressed || removing === p.id) && styles.pressed]}
              >
                <Icon name="close" size={18} color={colors.textMuted} />
              </Pressable>
            </View>
          ))}
        </Card>
      )}

      <Card style={styles.add}>
        <Text style={styles.addTitle}>{t('cleaner.addFreeTime')}</Text>
        <Text style={styles.hint}>{t('cleaner.pickDays')}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.days}>
          {days.map((d) => (
            <Chip
              key={d}
              sublabel={dayLabel.weekday(d)}
              label={dayLabel.short(d)}
              selected={picked.includes(d)}
              onPress={() => toggleDay(d)}
            />
          ))}
        </ScrollView>
        <View style={styles.range}>
          <Stepper label={t('cleaner.fromHour')} value={from} min={0} max={to - 1} format={clock} onChange={setFrom} />
          <Text style={styles.dash}>–</Text>
          <Stepper label={t('cleaner.toHour')} value={to} min={from + 1} max={24} format={clock} onChange={setTo} />
        </View>
        <ErrorNotice error={error} />
        <Button
          label={picked.length ? t('cleaner.addDays', { count: picked.length }) : t('cleaner.addFreeTime')}
          icon="plus"
          onPress={add}
          disabled={picked.length === 0}
        />
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  empty: { fontSize: font.md, color: colors.textMuted, lineHeight: 21 },
  list: { paddingVertical: 0 },
  period: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: TOUCH_TARGET + spacing.sm },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  periodDay: { flex: 1, fontSize: font.md, fontWeight: '500', color: colors.text },
  periodHours: { fontSize: font.md, color: colors.text, fontVariant: ['tabular-nums'] },
  remove: { width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.5 },
  add: { gap: spacing.md },
  addTitle: { fontSize: font.md, fontWeight: '600', color: colors.text },
  hint: { fontSize: font.sm, color: colors.textMuted, marginTop: -spacing.sm },
  days: { gap: spacing.sm, paddingVertical: 2 },
  range: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dash: { fontSize: font.md, color: colors.textMuted },
});
