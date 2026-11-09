// A cleaner's free times. Days are picked first; the hours are the same for all of them by default, or each day
// gets its own (one or more ranges, quick presets, "copy to the other days"). What she has already added is listed
// by day, where a day can be edited or a range removed. Hours are whole hours, set with steppers, which work the
// same in Expo Go on Android and iOS. Every change is saved right away (the parent calls the server).
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { addDays, FREE_TIME_DAYS_AHEAD, YEREVAN_OFFSET_MS } from '@shared/booking';
import type { FreePeriod, HourRange, NewFreePeriods } from '@shared/types';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { ErrorNotice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Chip, Section, Stepper } from '@/components/ui';
import { todayKey } from '@/lib/dates';
import { useDayLabel } from '@/lib/useDayLabel';
import { font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

const clock = (h: number) => `${String(h).padStart(2, '0')}:00`;
const MAX_RANGES_PER_DAY = 6;
const DEFAULT_RANGE: HourRange = { from: 9, to: 18 };

const PRESETS: { key: string; range: HourRange }[] = [
  { key: 'morning', range: { from: 8, to: 12 } },
  { key: 'afternoon', range: { from: 12, to: 17 } },
  { key: 'evening', range: { from: 17, to: 21 } },
  { key: 'allDay', range: { from: 8, to: 22 } },
];

/** The Yerevan hour now (0-23), to tell hours of today that are already over. */
const yerevanHour = () => Math.floor((((Date.now() + YEREVAN_OFFSET_MS) % 86_400_000) + 86_400_000) % 86_400_000 / 3_600_000);

/** What is wrong with a day's ranges, if anything: two overlap, or one of today's is already over. */
export function rangesProblem(date: string, ranges: HourRange[], today: string, hour: number): 'overlap' | 'over' | null {
  const sorted = [...ranges].sort((a, b) => a.from - b.from);
  if (sorted.some((r, i) => i > 0 && r.from < sorted[i - 1].to)) return 'overlap';
  if (date === today && ranges.some((r) => r.to <= hour)) return 'over';
  return null;
}

type Props = {
  periods: FreePeriod[];
  onAdd: (body: NewFreePeriods) => Promise<unknown>;
  onRemove: (id: number) => Promise<unknown>;
};

export function FreeTimeEditor({ periods, onAdd, onRemove }: Props) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const dayLabel = useDayLabel();
  const today = todayKey();
  const days = useMemo(() => Array.from({ length: FREE_TIME_DAYS_AHEAD }, (_, i) => addDays(today, i)), [today]);
  const [picked, setPicked] = useState<string[]>([]);
  const [same, setSame] = useState(true);
  const [shared, setShared] = useState<HourRange[]>([DEFAULT_RANGE]);
  const [perDay, setPerDay] = useState<Record<string, HourRange[]>>({});
  /** The day being edited: saving swaps its periods for the new ranges. */
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [removing, setRemoving] = useState<number | null>(null);

  const rangesOf = (d: string) => (same ? shared : (perDay[d] ?? shared));
  const setRangesOf = (d: string, r: HourRange[]) => (same ? setShared(r) : setPerDay((p) => ({ ...p, [d]: r })));

  const hour = yerevanHour();
  const problems = picked.map((d) => [d, rangesProblem(d, rangesOf(d), today, hour)] as const).filter(([, p]) => p);
  const totalHours = picked.reduce((sum, d) => sum + rangesOf(d).reduce((s, r) => s + r.to - r.from, 0), 0);

  const byDay = useMemo(() => {
    const map = new Map<string, FreePeriod[]>();
    for (const p of periods) map.set(p.date, [...(map.get(p.date) ?? []), p]);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [periods]);

  const toggleDay = (d: string) => {
    setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d].sort()));
    setPerDay((p) => (d in p ? p : { ...p, [d]: (picked[0] ? rangesOf(picked[0]) : shared).map((r) => ({ ...r })) }));
  };

  const switchSame = (value: boolean) => {
    if (value === same) return;
    if (value) {
      // Back to one set of hours: the first day's, so nothing she just set is lost at random.
      if (picked.length) setShared(rangesOf(picked[0]));
    } else {
      setPerDay(Object.fromEntries(picked.map((d) => [d, shared.map((r) => ({ ...r }))])));
    }
    setSame(value);
  };

  const reset = () => {
    setPicked([]);
    setEditing(null);
    setPerDay({});
    setSame(true);
  };

  const edit = (date: string) => {
    setError(null);
    const own = periods.filter((p) => p.date === date).map((p) => ({ from: p.from, to: p.to }));
    setEditing(date);
    setPicked([date]);
    setSame(true);
    setShared(own);
  };

  const copyTo = (from: string) => {
    const source = rangesOf(from);
    setPerDay((p) => ({ ...p, ...Object.fromEntries(picked.map((d) => [d, source.map((r) => ({ ...r }))])) }));
  };

  const add = async () => {
    setError(null);
    try {
      await onAdd({
        days: picked.map((d) => ({
          date: d,
          ranges: rangesOf(d),
          ...(editing ? { replace: true } : {}),
        })),
      });
      reset();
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

  const problemText = (p: 'overlap' | 'over') => t(p === 'overlap' ? 'cleaner.rangesOverlap' : 'cleaner.rangeOver');

  return (
    <Section title={t('cleaner.freeTimeTitle')} hint={t('cleaner.freeTimeHint')}>
      {byDay.length === 0 ? (
        <Text style={styles.empty}>{t('cleaner.noFreeTime')}</Text>
      ) : (
        <Card style={styles.list}>
          {byDay.map(([date, items], i) => (
            <View key={date} style={[styles.day, i > 0 && styles.divider]}>
              <View style={styles.dayHead}>
                <Icon name="calendar" size={20} color={colors.textMuted} />
                <Text style={styles.dayName}>{dayLabel.full(date)}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('cleaner.editDay', { day: dayLabel.full(date) })}
                  disabled={removing !== null}
                  onPress={() => edit(date)}
                  hitSlop={6}
                  style={({ pressed }) => [styles.editBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.editText}>{t('cleaner.edit')}</Text>
                </Pressable>
              </View>
              <View style={styles.pills}>
                {items.map((p) => (
                  <Pressable
                    key={p.id}
                    accessibilityRole="button"
                    accessibilityLabel={t('cleaner.removePeriod', {
                      day: dayLabel.full(p.date),
                      from: clock(p.from),
                      to: clock(p.to),
                    })}
                    disabled={removing !== null}
                    onPress={() => remove(p.id)}
                    style={({ pressed }) => [styles.pill, (pressed || removing === p.id) && styles.pressed]}
                  >
                    <Text style={styles.pillText}>
                      {clock(p.from)}–{clock(p.to)}
                    </Text>
                    <Icon name="close" size={16} color={colors.textMuted} />
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
        </Card>
      )}

      <Card style={styles.add}>
        <Text style={styles.addTitle}>
          {editing ? t('cleaner.editingDay', { day: dayLabel.full(editing) }) : t('cleaner.addFreeTime')}
        </Text>
        {editing ? null : (
          <>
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
          </>
        )}

        {picked.length > 1 ? (
          <View style={styles.modes}>
            <Chip label={t('cleaner.sameHours')} selected={same} onPress={() => switchSame(true)} />
            <Chip label={t('cleaner.eachDayOwn')} selected={!same} onPress={() => switchSame(false)} />
          </View>
        ) : null}

        {picked.length === 0 ? null : same ? (
          <RangesEditor
            ranges={shared}
            onChange={setShared}
            title={picked.length > 1 ? t('cleaner.hoursAllDays') : undefined}
            problem={problems[0]?.[1] ? problemText(problems[0][1]) : undefined}
          />
        ) : (
          picked.map((d) => {
            const problem = problems.find(([x]) => x === d)?.[1];
            return (
              <RangesEditor
                key={d}
                ranges={rangesOf(d)}
                onChange={(r) => setRangesOf(d, r)}
                title={dayLabel.full(d)}
                problem={problem ? problemText(problem) : undefined}
                onCopy={picked.length > 1 ? () => copyTo(d) : undefined}
              />
            );
          })
        )}

        {picked.length > 0 ? (
          <Text style={styles.summary}>{t('cleaner.summary', { days: picked.length, hours: totalHours })}</Text>
        ) : null}
        <ErrorNotice error={error} />
        <Button
          label={
            editing
              ? t('cleaner.saveDay')
              : picked.length
                ? t('cleaner.addDays', { count: picked.length })
                : t('cleaner.addFreeTime')
          }
          icon="plus"
          onPress={add}
          disabled={picked.length === 0 || problems.length > 0}
        />
        {editing ? <Button label={t('cleaner.cancelEdit')} variant="secondary" onPress={reset} /> : null}
      </Card>
    </Section>
  );
}

/** One day's (or all days') hour ranges: presets, a from-until row for each range, and adding or removing a range. */
function RangesEditor({
  ranges,
  onChange,
  title,
  problem,
  onCopy,
}: {
  ranges: HourRange[];
  onChange: (r: HourRange[]) => void;
  title?: string;
  problem?: string;
  onCopy?: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const set = (i: number, patch: Partial<HourRange>) =>
    onChange(ranges.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const last = ranges[ranges.length - 1];
  const addRange = () => {
    const from = Math.min(last.to + 1, 22);
    onChange([...ranges, { from, to: Math.min(from + 3, 24) }]);
  };
  const prefix = title ? `${title}, ` : '';
  return (
    <View style={styles.editor}>
      {title ? <Text style={styles.editorTitle}>{title}</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.days}>
        {PRESETS.map((p) => (
          <Chip
            key={p.key}
            label={t(`cleaner.preset.${p.key}`)}
            caption={`${clock(p.range.from)}–${clock(p.range.to)}`}
            accessibilityLabel={`${prefix}${t(`cleaner.preset.${p.key}`)} ${clock(p.range.from)}–${clock(p.range.to)}`}
            selected={ranges.length === 1 && ranges[0].from === p.range.from && ranges[0].to === p.range.to}
            onPress={() => onChange([{ ...p.range }])}
          />
        ))}
      </ScrollView>
      {ranges.map((r, i) => (
        <View key={i} style={styles.range}>
          <Stepper
            label={`${prefix}${t('cleaner.fromHour')}`}
            value={r.from}
            min={0}
            max={r.to - 1}
            format={clock}
            onChange={(v) => set(i, { from: v })}
          />
          <Text style={styles.dash}>–</Text>
          <Stepper
            label={`${prefix}${t('cleaner.toHour')}`}
            value={r.to}
            min={r.from + 1}
            max={24}
            format={clock}
            onChange={(v) => set(i, { to: v })}
          />
          {ranges.length > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${prefix}${t('cleaner.removeRange')}`}
              onPress={() => onChange(ranges.filter((_, j) => j !== i))}
              hitSlop={6}
              style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
            >
              <Icon name="close" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ))}
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      <View style={styles.actions}>
        {ranges.length < MAX_RANGES_PER_DAY && last.to < 23 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${prefix}${t('cleaner.addRange')}`}
            onPress={addRange}
            style={({ pressed }) => [styles.link, pressed && styles.pressed]}
          >
            <Text style={styles.linkText}>+ {t('cleaner.addRange')}</Text>
          </Pressable>
        ) : null}
        {onCopy ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${prefix}${t('cleaner.copyToOthers')}`}
            onPress={onCopy}
            style={({ pressed }) => [styles.link, pressed && styles.pressed]}
          >
            <Text style={styles.linkText}>{t('cleaner.copyToOthers')}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  empty: { fontSize: font.md, color: colors.textMuted, lineHeight: 21 },
  list: { paddingVertical: 0 },
  day: { paddingVertical: spacing.sm, gap: spacing.xs },
  dayHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: TOUCH_TARGET },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  dayName: { flex: 1, fontSize: font.md, fontWeight: '500', color: colors.text },
  editBtn: { minHeight: TOUCH_TARGET, paddingHorizontal: spacing.sm, justifyContent: 'center' },
  editText: { fontSize: font.md, fontWeight: '600', color: colors.primary },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: TOUCH_TARGET,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pillText: { fontSize: font.md, color: colors.text, fontVariant: ['tabular-nums'] },
  remove: { width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.5 },
  add: { gap: spacing.md },
  addTitle: { fontSize: font.md, fontWeight: '600', color: colors.text },
  hint: { fontSize: font.sm, color: colors.textMuted, marginTop: -spacing.sm },
  days: { gap: spacing.sm, paddingVertical: 2 },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  editor: { gap: spacing.sm },
  editorTitle: { fontSize: font.md, fontWeight: '600', color: colors.text },
  range: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dash: { fontSize: font.md, color: colors.textMuted },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  link: { minHeight: TOUCH_TARGET, justifyContent: 'center' },
  linkText: { fontSize: font.md, fontWeight: '600', color: colors.primary },
  problem: { fontSize: font.sm, color: colors.danger },
  summary: { fontSize: font.sm, color: colors.textMuted },
}));
