import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { FREE_CANCEL_HOURS, isLateChange } from '@shared/policy';
import { calculatePrice, formatAMD, reapplyDiscount } from '@shared/pricing';
import { CANCELLABLE, type OrderDetail } from '@shared/types';
import { FormScreen } from '@/components/FormScreen';
import { Icon, type IconName } from '@/components/Icon';
import { SlotPicker } from '@/components/SlotPicker';
import { Text } from '@/components/Text';
import { DetailSkeleton, ErrorState } from '@/components/states';
import { Section } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { bookableDates, slotOf, slotToISO } from '@/lib/dates';
import { successFeedback } from '@/lib/haptics';
import { formatWhen } from '@/lib/orderFormat';
import { useDayLabel } from '@/lib/useDayLabel';
import { continuous, font, makeStyles, radius, spacing, useColors } from '@/theme';

/** "Change time": the same day and time picker as the new order form, for an order not yet under way. */
export default function Reschedule() {
  const styles = useStyles();
  const { t } = useTranslation();
  const dayLabel = useDayLabel();
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [date, setDate] = useState(() => bookableDates()[0]);
  const [time, setTime] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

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
      (err) => current && setLoadError(err),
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
      <ScrollView contentContainerStyle={styles.loading} contentInsetAdjustmentBehavior="automatic">
        <Stack.Screen options={{ title: t('reschedule.title') }} />
        {loadError ? <ErrorState error={loadError} onRetry={load} /> : <DetailSkeleton />}
      </ScrollView>
    );
  }

  const scheduledAt = time ? slotToISO(date, time) : null;
  const unchanged =
    !!scheduledAt && !!order.scheduledAt && new Date(scheduledAt).getTime() === new Date(order.scheduledAt).getTime();
  const changeable = CANCELLABLE.includes(order.status);
  const newPrice = scheduledAt
    ? calculatePrice({ size: order.apartmentSize, addons: { deep: order.deep, windows: order.windows }, scheduledAt })
    : null;
  // A promo order keeps its discount (the server works it out the same way).
  const newTotal = !newPrice
    ? null
    : !order.promo
      ? newPrice.total
      : newPrice.total === order.promo.originalTotal
        ? order.total
        : reapplyDiscount(newPrice.total, order.promo.discount).total;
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
      setError(err);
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
      error={error}
      hint={
        !changeable
          ? t('errors.invalid_transition')
          : !time
            ? t('order.needTime')
            : unchanged
              ? t('reschedule.sameTime')
              : undefined
      }
      footerExtra={
        newTotal !== null && newTotal !== order.total ? (
          <View style={styles.priceRow}>
            <Text style={styles.note}>{t('reschedule.newPrice')}</Text>
            <Text style={styles.price}>{formatAMD(newTotal)}</Text>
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
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={[styles.noteBox, warn && styles.warn]}>
      <Icon name={icon} size={18} color={warn ? colors.amber : colors.textMuted} />
      <Text style={styles.noteText}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  loading: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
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
}));
