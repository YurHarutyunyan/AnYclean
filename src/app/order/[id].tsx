import { Image } from 'expo-image';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Text } from '@/components/Text';
import { formatAMD } from '@shared/pricing';
import { CANCELLABLE, isFinal, type OrderDetail, STATUS_FLOW } from '@shared/types';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Card, Field, IconBadge, SectionTitle } from '@/components/ui';
import { api, photoUrl } from '@/lib/api';
import { errorMessage } from '@/lib/errorMessage';
import { payForOrder } from '@/lib/payments';
import { selectionFeedback, successFeedback } from '@/lib/haptics';
import { formatDateTime, formatElapsed, formatWhen, STATUS_ICONS } from '@/lib/orderFormat';
import { colors, continuous, font, fonts, radius, spacing, statusColors, TOUCH_TARGET } from '@/theme';

const POLL_MS = 5000;

export default function OrderStatus() {
  const { t } = useTranslation();
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastStatus = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api.getOrder(id);
      if (lastStatus.current && lastStatus.current !== next.status) successFeedback();
      lastStatus.current = next.status;
      setOrder(next);
      setError(null);
    } catch (err) {
      setError(errorMessage(t, err));
    }
  }, [id, t]);

  const final = order ? isFinal(order.status) : false;

  // Poll while the screen is visible and the order can still change.
  useFocusEffect(
    useCallback(() => {
      load();
      if (final) return;
      const timer = setInterval(load, POLL_MS);
      return () => clearInterval(timer);
    }, [load, final]),
  );

  if (!order) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: t('status.title', { id }) }} />
        {error ? (
          <>
            <Text style={styles.error} selectable>
              {error}
            </Text>
            <Button label={t('common.retry')} variant="secondary" onPress={load} />
          </>
        ) : (
          <ActivityIndicator color={colors.primary} size="large" />
        )}
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
      <Stack.Screen options={{ title: t('status.title', { id }) }} />

      <View style={[styles.hero, order.status === 'cancelled' && { backgroundColor: colors.border }]}>
        <View style={[styles.heroIcon, { backgroundColor: statusColors[order.status].fg }]}>
          {order.status === 'searching' ? (
            <ActivityIndicator color={colors.onPrimary} />
          ) : (
            <Icon name={STATUS_ICONS[order.status]} size={28} color={colors.onPrimary} />
          )}
        </View>
        <Text style={styles.heroTitle} accessibilityRole="header" accessibilityLiveRegion="polite">
          {t(`status.${order.status}.title`)}
        </Text>
        <Text style={styles.heroText}>{t(`status.${order.status}.text`)}</Text>
        {order.status === 'in_progress' ? <Elapsed since={eventTime(order, 'in_progress')} /> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>

      {order.cleaner ? (
        <Card style={styles.row}>
          <IconBadge name="person" tone="solid" />
          <View style={styles.flex}>
            <Text style={styles.label}>{order.cleaner.name}</Text>
            <View style={styles.ratingRow}>
              <Icon name="star" size={14} color={colors.star} />
              <Text style={styles.sub}>{order.cleaner.rating.toFixed(1)}</Text>
            </View>
          </View>
          {!final ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('status.call', { name: order.cleaner.name })}
              onPress={() => Linking.openURL(`tel:${order.cleaner!.phone}`)}
              style={styles.callButton}
            >
              <Icon name="phone" size={20} color={colors.onPrimary} />
            </Pressable>
          ) : null}
        </Card>
      ) : null}

      {order.status === 'done' ? <RateCard order={order} onRated={setOrder} /> : null}

      <Card style={{ gap: spacing.md }}>
        <SectionTitle>{t('status.progress')}</SectionTitle>
        <Timeline order={order} />
      </Card>

      <Card style={{ gap: spacing.md }}>
        <SectionTitle>{t('status.details')}</SectionTitle>
        <DetailRow icon="location" label={t('order.address')} value={order.address} />
        <DetailRow icon="calendar" label={t('order.when')} value={formatWhen(t, order.scheduledAt)} />
        <DetailRow
          icon="home"
          label={t('order.size')}
          value={[
            t(`order.sizesLong.${order.apartmentSize}`),
            order.deep ? t('order.addons.deep') : null,
            order.windows ? t('order.addons.windows') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        />
        {order.notes ? <DetailRow icon="info" label={t('status.notes')} value={order.notes} /> : null}
        {order.photos.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
            {order.photos.map((p, i) => (
              <Image
                key={p}
                source={{ uri: photoUrl(p) }}
                style={styles.thumb}
                contentFit="cover"
                accessibilityLabel={t('photos.photoN', { n: i + 1 })}
              />
            ))}
          </ScrollView>
        ) : null}
        <View style={styles.divider} />
        {(
          [
            [t(`order.sizesLong.${order.apartmentSize}`), order.basePrice],
            [t('order.addons.deep'), order.deepPrice],
            [t('order.addons.windows'), order.windowsPrice],
          ] as const
        )
          .filter(([, amount]) => amount > 0)
          .map(([label, amount]) => (
            <View key={label} style={styles.priceLine}>
              <Text style={styles.sub}>{label}</Text>
              <Text style={styles.sub}>{formatAMD(amount)}</Text>
            </View>
          ))}
        {order.weekendSurcharge > 0 ? (
          <View style={styles.priceLine}>
            <Text style={styles.sub}>{t('status.weekend')}</Text>
            <Text style={styles.sub}>{formatAMD(order.weekendSurcharge)}</Text>
          </View>
        ) : null}
        <View style={styles.priceLine}>
          <Text style={styles.label}>{t('status.total')}</Text>
          <Text style={styles.total}>{formatAMD(order.total)}</Text>
        </View>
        <PaymentInfo order={order} onPaid={load} />
      </Card>

      {CANCELLABLE.includes(order.status) ? <CancelButton orderId={order.id} onCancelled={setOrder} /> : null}
      <Button label={t('status.home')} variant="secondary" icon="home" onPress={() => router.dismissTo('/')} />
    </ScrollView>
  );
}

function PaymentInfo({ order, onPaid }: { order: OrderDetail; onPaid: () => void }) {
  const { t } = useTranslation();
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (order.paymentMethod === 'cash') return <Text style={styles.sub}>{t('order.paymentNote')}</Text>;
  if (order.paymentStatus === 'paid')
    return <Text style={[styles.sub, { color: colors.fresh }]}>{t('payment.paid')}</Text>;
  if (order.status === 'cancelled') return null;

  const pay = async () => {
    setPaying(true);
    setError(null);
    try {
      await payForOrder(order.id);
      onPaid();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setPaying(false);
    }
  };
  return (
    <View style={{ gap: spacing.sm }}>
      <Text style={[styles.sub, { color: colors.amber }]}>
        {order.paymentStatus === 'failed' ? t('payment.failed') : t('payment.pending')}
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Button label={t('payment.payNow', { price: formatAMD(order.total) })} onPress={pay} loading={paying} />
    </View>
  );
}

function eventTime(order: OrderDetail, status: OrderDetail['status']): string | undefined {
  return order.events.findLast((e) => e.status === status)?.at;
}

function Elapsed({ since }: { since?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!since) return null;
  return (
    <View style={styles.ratingRow}>
      <Icon name="timer" size={16} color={colors.primaryDark} />
      <Text style={styles.elapsed}>{formatElapsed(now - new Date(since).getTime())}</Text>
    </View>
  );
}

function Timeline({ order }: { order: OrderDetail }) {
  const { t } = useTranslation();
  const steps =
    order.status === 'cancelled'
      ? [...STATUS_FLOW.filter((s) => eventTime(order, s)), 'cancelled' as const]
      : STATUS_FLOW;
  const currentIndex = steps.indexOf(order.status);
  return (
    <View>
      {steps.map((status, i) => {
        const at = eventTime(order, status);
        const reached = i <= currentIndex;
        const last = i === steps.length - 1;
        return (
          <View key={status} style={styles.timelineRow}>
            <View style={styles.timelineRail}>
              <View style={[styles.dot, reached && styles.dotReached, i === currentIndex && styles.dotCurrent]} />
              {!last ? <View style={[styles.line, i < currentIndex && styles.lineReached]} /> : null}
            </View>
            <View style={[styles.flex, styles.timelineText]}>
              <Text style={[styles.label, !reached && { color: colors.textMuted, fontWeight: '400' }]}>
                {t(`status.${status}.short`)}
              </Text>
              {at && reached ? <Text style={styles.sub}>{formatDateTime(t, at)}</Text> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function DetailRow({
  icon,
  label,
  value,
}: {
  icon: 'location' | 'calendar' | 'home' | 'info';
  label: string;
  value: string;
}) {
  return (
    <View style={styles.detailRow}>
      <Icon name={icon} size={18} color={colors.primaryDark} />
      <View style={styles.flex}>
        <Text style={styles.sub}>{label}</Text>
        <Text style={styles.value} selectable>
          {value}
        </Text>
      </View>
    </View>
  );
}

/** Two taps to cancel, without a native dialog (Alert isn't available on web). */
function CancelButton({ orderId, onCancelled }: { orderId: number; onCancelled: (o: OrderDetail) => void }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = async () => {
    setLoading(true);
    try {
      onCancelled(await api.cancelOrder(orderId));
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setLoading(false);
      setConfirming(false);
    }
  };

  if (!confirming) {
    return (
      <View style={{ gap: spacing.xs }}>
        <Pressable accessibilityRole="button" onPress={() => setConfirming(true)} style={styles.cancelLink}>
          <Text style={styles.cancelText}>{t('status.cancel')}</Text>
        </Pressable>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    );
  }
  return (
    <Card style={{ gap: spacing.md }}>
      <Text style={styles.label}>{t('status.cancelConfirm')}</Text>
      <View style={styles.row}>
        <Button label={t('status.keep')} variant="secondary" onPress={() => setConfirming(false)} style={styles.flex} />
        <Button label={t('status.cancelYes')} onPress={cancel} loading={loading} style={[styles.flex, styles.danger]} />
      </View>
    </Card>
  );
}

function RateCard({ order, onRated }: { order: OrderDetail; onRated: (o: OrderDetail) => void }) {
  const { t } = useTranslation();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rated = order.rating !== null;
  const shown = rated ? order.rating! : stars;

  const submit = async () => {
    setLoading(true);
    setError(null);
    try {
      onRated(await api.rateOrder(order.id, stars, comment.trim()));
      successFeedback();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card style={{ gap: spacing.md }}>
      <SectionTitle>{rated ? t('status.thanks') : t('status.rate')}</SectionTitle>
      <View style={styles.stars} accessibilityRole="adjustable" accessibilityValue={{ min: 0, max: 5, now: shown }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable
            key={n}
            accessibilityRole="button"
            accessibilityLabel={t('status.stars', { count: n })}
            disabled={rated}
            onPress={() => {
              selectionFeedback();
              setStars(n);
            }}
            style={styles.star}
          >
            <Icon name={n <= shown ? 'star' : 'starEmpty'} size={32} color={colors.star} />
          </Pressable>
        ))}
      </View>
      {rated ? (
        order.ratingComment ? (
          <Text style={styles.value}>{order.ratingComment}</Text>
        ) : null
      ) : (
        <>
          <Field
            label={t('status.comment')}
            value={comment}
            onChangeText={setComment}
            multiline
            placeholder={t('status.commentPlaceholder')}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button label={t('status.sendRating')} onPress={submit} disabled={stars === 0} loading={loading} />
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.xl },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
  hero: {
    backgroundColor: colors.tuff,
    borderRadius: 28,
    padding: spacing.xl,
    gap: spacing.sm,
    alignItems: 'center',
    ...continuous,
  },
  heroIcon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  heroTitle: { fontFamily: fonts.display, fontSize: font.xl + 2, color: colors.text, textAlign: 'center' },
  heroText: { fontSize: font.md, color: colors.text, opacity: 0.75, textAlign: 'center', lineHeight: 21 },
  elapsed: { fontSize: font.lg, fontWeight: '700', color: colors.primaryDark, fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  sub: { fontSize: font.sm, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  value: { fontSize: font.md, color: colors.text, marginTop: 2 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  callButton: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    borderRadius: TOUCH_TARGET / 2,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineRow: { flexDirection: 'row', gap: spacing.md },
  timelineRail: { width: 16, alignItems: 'center' },
  dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.border, marginTop: 4 },
  dotReached: { backgroundColor: colors.primary },
  dotCurrent: { width: 16, height: 16, borderRadius: 8, marginTop: 2, boxShadow: `0 0 0 4px ${colors.primarySoft}` },
  line: { flex: 1, width: 2, backgroundColor: colors.border, marginVertical: 2 },
  lineReached: { backgroundColor: colors.primary },
  timelineText: { paddingBottom: spacing.lg },
  detailRow: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  thumb: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.border },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  priceLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  total: { fontSize: font.lg, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  error: { color: colors.danger, fontSize: font.sm, textAlign: 'center' },
  cancelLink: { minHeight: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  cancelText: { color: colors.danger, fontSize: font.md, fontWeight: '600' },
  danger: { backgroundColor: colors.danger },
  stars: { flexDirection: 'row', justifyContent: 'center', gap: spacing.xs },
  star: { width: TOUCH_TARGET + 4, height: TOUCH_TARGET + 4, alignItems: 'center', justifyContent: 'center' },
});
