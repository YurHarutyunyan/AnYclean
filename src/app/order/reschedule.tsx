import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { FREE_CANCEL_HOURS, isLateChange } from '@shared/policy';
import { calculatePrice, formatAMD } from '@shared/pricing';
import { CANCELLABLE, type OrderDetail } from '@shared/types';
import { Button } from '@/components/Button';
import { FormScreen } from '@/components/FormScreen';
import { Icon, type IconName } from '@/components/Icon';
import { SlotPicker } from '@/components/SlotPicker';
import { Text } from '@/components/Text';
import { Section } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { bookableDates, slotOf, slotToISO } from '@/lib/dates';
import { errorMessage } from '@/lib/errorMessage';
import { successFeedback } from '@/lib/haptics';
import { formatWhen } from '@/lib/orderFormat';
import { useDayLabel } from '@/lib/useDayLabel';
import { colors, continuous, font, radius, spacing } from '@/theme';

/** "Change time": the same day and time picker as the new order form, for an order not yet under way. */
export default function Reschedule() {
  const { t } = useTranslation();
  const dayLabel = useDayLabel();
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [date, setDate] = useState(() => bookableDates()[0]);
  const [time, setTime] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    api.getOrder(id).then(
      (o) => {
        if (!current) return;
        setOrder(o);
        // Start on the order's own day, so moving by an hour or two is one tap.
        const day = o.scheduledAt ? slotOf(o.scheduledAt).date : null;
        if (day && bookableDates().includes(day)) setDate(day);
      },
      (err) => current && setLoadError(errorMessage(t, err)),
    );
    return () => {
      current = false;
    };
  }, [id, t, attempt]);

  const load = useCallback(() => {
    setLoadError(null);
    setAttempt((n) => n + 1);
  }, []);

  if (!order) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: t('reschedule.title') }} />
        {loadError ? (
          <>
            <Text style={styles.error}>{loadError}</Text>
            <Button label={t('common.retry')} variant="secondary" onPress={load} />
          </>
        ) : (
          <ActivityIndicator color={colors.primary} size="large" />
        )}
      </View>
    );
  }

  const scheduledAt = time ? slotToISO(date, time) : null;
  const unchanged =
    !!scheduledAt && !!order.scheduledAt && new Date(scheduledAt).getTime() === new Date(order.scheduledAt).getTime();
  const changeable = CANCELLABLE.includes(order.status);
  const newPrice = scheduledAt
    ? calculatePrice({ size: order.apartmentSize, addons: { deep: order.deep, windows: order.windows }, scheduledAt })
    : null;
  const late = isLateChange(order);

  const submit = async () => {
    if (!scheduledAt || unchanged) return;
    setSaving(true);
    setError(null);
    try {
      await api.rescheduleOrder(order.id, scheduledAt);
      successFeedback();
      // The order screen reloads when it comes back into view.
      router.back();
    } catch (err) {
      // Someone took the time meanwhile: show what is free now.
      if (err instanceof ApiError && err.code === 'slot_unavailable') {
        setTime(null);
        setRefresh((n) => n + 1);
      }
      setError(errorMessage(t, err));
      setSaving(false);
    }
  };

  return (
    <FormScreen
      title={t('reschedule.title')}
      submitLabel={time ? t('reschedule.submit', { when: `${dayLabel.short(date)}, ${time}` }) : t('reschedule.title')}
      onSubmit={submit}
      submitDisabled={!changeable || !time || unchanged}
      submitLoading={saving}
      hint={
        error ??
        (!changeable
          ? t('errors.invalid_transition')
          : !time
            ? t('order.needTime')
            : unchanged
              ? t('reschedule.sameTime')
              : undefined)
      }
      footerExtra={
        newPrice && newPrice.total !== order.total ? (
          <View style={styles.priceRow}>
            <Text style={styles.note}>{t('reschedule.newPrice')}</Text>
            <Text style={styles.price}>{formatAMD(newPrice.total)}</Text>
          </View>
        ) : undefined
      }
    >
      <Section title={t('reschedule.current')}>
        <Text style={styles.current}>{formatWhen(t, order.scheduledAt)}</Text>
      </Section>

      <Section title={t('reschedule.newTime')}>
        <SlotPicker
          date={date}
          onDateChange={setDate}
          time={time}
          onTimeChange={setTime}
          job={{ size: order.apartmentSize, deep: order.deep, windows: order.windows, district: order.district }}
          exclude={order.id}
          refreshKey={refresh}
        />
        {newPrice && newPrice.weekendSurcharge !== order.weekendSurcharge ? (
          <Text style={styles.note}>{t('order.weekendNote')}</Text>
        ) : null}
      </Section>

      <View style={styles.notes}>
        {order.status === 'assigned' && order.cleaner ? (
          <Note icon="person" text={t('reschedule.cleanerNote', { name: order.cleaner.name })} />
        ) : null}
        {order.repeat?.active ? <Note icon="repeat" text={t('reschedule.repeatNote')} /> : null}
        {late ? <Note icon="info" text={t('reschedule.lateNote', { count: FREE_CANCEL_HOURS })} warn /> : null}
      </View>
    </FormScreen>
  );
}

function Note({ icon, text, warn }: { icon: IconName; text: string; warn?: boolean }) {
  return (
    <View style={[styles.noteBox, warn && styles.warn]}>
      <Icon name={icon} size={18} color={warn ? colors.amber : colors.textMuted} />
      <Text style={styles.noteText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.xl },
  error: { color: colors.danger, fontSize: font.sm, textAlign: 'center' },
  current: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  note: { fontSize: font.sm, color: colors.textMuted, lineHeight: 18 },
  notes: { gap: spacing.sm, marginTop: -spacing.lg },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    ...continuous,
  },
  warn: { backgroundColor: colors.amberSoft },
  noteText: { flex: 1, fontSize: font.sm, lineHeight: 18, color: colors.text },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  price: { fontSize: font.xl, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
});
