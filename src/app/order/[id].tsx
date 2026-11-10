import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { Text } from '@/components/Text';
import { FREE_CANCEL_HOURS, isLateChange, REPEAT_CREATE_DAYS_AHEAD } from '@shared/policy';
import { areaText, formatAMD } from '@shared/pricing';
import {
  CANCELLABLE,
  type EditableField,
  type EditChanges,
  type EventKind,
  isFinal,
  type OrderDetail,
  type OrderEvent,
  STATUS_FLOW,
} from '@shared/types';
import { CleanerCard } from '@/components/CleanerCard';
import { FavouriteHeart } from '@/components/FavouriteHeart';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { DetailSkeleton, ErrorNotice, ErrorState, Notice } from '@/components/states';
import { NoWorkerDialog } from '@/components/NoWorkerDialog';
import { OnTheWay } from '@/components/OnTheWay';
import { CheckCard, ResultState, WorkGallery } from '@/components/ResultCard';
import { Card, Field, IconBadge, SectionTitle } from '@/components/ui';
import { api, ApiError, photoUrl } from '@/lib/api';
import { isOffline } from '@/lib/errorMessage';
import { payForOrder } from '@/lib/payments';
import { enablePush } from '@/lib/push';
import { usePolling } from '@/lib/usePolling';
import { selectionFeedback, successFeedback } from '@/lib/haptics';
import { formatDateTime, formatElapsed, formatWhen, STATUS_ICONS } from '@/lib/orderFormat';
import { continuous, font, fonts, makeStyles, radius, spacing, statusColorsFor, TOUCH_TARGET, useColors } from '@/theme';

const POLL_MS = 5000;

export default function OrderStatus() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  // `pay` starts the card payment right away (set by the new order form);
  // `photos=failed` says some photos from the form didn't upload.
  const params = useLocalSearchParams<{ id: string; pay?: string; photos?: string }>();
  const id = Number(params.id);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const lastStatus = useRef<string | null>(null);
  // Every response gets a number when it arrives (actions) or when its request starts (polls); an older one can't
  // overwrite a newer one, e.g. a slow poll that left before the client cancelled.
  const requestSeq = useRef(0);
  const appliedSeq = useRef(0);

  /** The one way an order reaches the screen. `announce`: a change found by polling gets the success haptic. */
  const applyOrder = useCallback((next: OrderDetail, seq: number, announce: boolean) => {
    if (seq < appliedSeq.current) return;
    appliedSeq.current = seq;
    if (announce && lastStatus.current && lastStatus.current !== next.status) successFeedback();
    lastStatus.current = next.status;
    // The same order again (most polls): keep the old object so nothing below re-renders.
    setOrder((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    setError(null);
  }, []);

  /** An order returned by the client's own action (cancel, rate, stop repeating): newer than any poll in flight. */
  const applyAction = useCallback((next: OrderDetail) => applyOrder(next, ++requestSeq.current, false), [applyOrder]);

  // A failed poll keeps the last known order on screen; the next poll tries again by itself.
  // `quiet`: a background poll doesn't show the busy state of the Retry button.
  const fetchOrder = useCallback(
    async (quiet: boolean) => {
      const seq = ++requestSeq.current;
      if (!quiet) setLoading(true);
      try {
        applyOrder(await api.getOrder(id), seq, true);
      } catch (err) {
        if (seq >= appliedSeq.current) setError(err);
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [id, applyOrder],
  );
  const load = useCallback(() => fetchOrder(false), [fetchOrder]);
  const poll = useCallback(() => fetchOrder(true), [fetchOrder]);

  const final = order ? isFinal(order.status) : false;
  const missing = error instanceof ApiError && error.code === 'not_found';

  // Poll while the screen is visible and the order can still change (not once it's final or gone).
  usePolling(poll, POLL_MS, !final && !missing);

  if (!order) {
    // An order that doesn't exist (or isn't this client's) won't appear by trying again.
    return (
      <ScrollView contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
        <Stack.Screen options={{ title: t('status.title', { id }) }} />
        {error ? (
          <>
            <ErrorState error={error} onRetry={missing ? undefined : load} retrying={loading} />
            <Button label={t('status.home')} variant="secondary" icon="home" onPress={() => router.dismissTo('/')} />
          </>
        ) : (
          <DetailSkeleton />
        )}
      </ScrollView>
    );
  }

  // A card payment still to make is the one thing the client has to do, so it moves up under the cleaner.
  const paymentDue = order.paymentMethod === 'card' && order.paymentStatus !== 'paid' && order.status !== 'cancelled';

  return (
    <ScrollView contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
      <Stack.Screen options={{ title: t(order.deep ? 'status.titleGeneral' : 'status.title', { id }) }} />
      {order.status === 'searching' && order.fromReserve ? <NoWorkerDialog orderId={id} /> : null}

      {error ? (
        <Notice
          tone="quiet"
          icon={isOffline(error) ? 'offline' : 'refresh'}
          text={
            final
              ? t('states.refreshFailed')
              : isOffline(error)
                ? t('states.pollOffline')
                : t('states.pollFailed')
          }
          action={{ label: t('common.retry'), onPress: load, loading }}
        />
      ) : null}

      <View style={[styles.hero, order.status === 'cancelled' && { backgroundColor: colors.border }]}>
        <View style={[styles.heroIcon, { backgroundColor: statusColorsFor(colors)[order.status].fg }]}>
          {order.status === 'searching' ? (
            <ActivityIndicator color={colors.onPrimary} />
          ) : (
            <Icon name={STATUS_ICONS[order.status]} size={28} color={colors.onPrimary} />
          )}
        </View>
        <Text style={styles.heroTitle} accessibilityRole="header" accessibilityLiveRegion="polite">
          {t(`status.${order.status}.title`)}
        </Text>
        <Text style={styles.heroText}>
          {order.searchingManually
            ? t('status.searching.manualText')
            : order.status === 'searching' && order.fromReserve
              ? t('status.searching.reserveText')
              : t(`status.${order.status}.text`)}
        </Text>
        {order.status === 'in_progress' ? <Elapsed since={eventTime(order, 'in_progress')} /> : null}
      </View>

      {order.status === 'on_the_way' ? <OnTheWay order={order} /> : null}

      {order.cleaner ? <CleanerCard cleaner={order.cleaner} canCall={!final} /> : null}
      {order.cleaner && order.status === 'done' ? <FavouriteHeart cleaner={order.cleaner} /> : null}

      {params.photos === 'failed' ? (
        <View style={styles.notice} accessibilityRole="alert">
          <Icon name="info" size={18} color={colors.dangerDark} />
          <Text style={styles.noticeText}>{t('photos.uploadFailed')}</Text>
        </View>
      ) : null}

      {paymentDue ? (
        <PaymentCard
          order={order}
          onPaid={load}
          autoPay={params.pay === '1'}
          // Once only: coming back to this screen (or to this page on the web) must not start another payment.
          onAutoPay={() => router.setParams({ pay: undefined })}
        />
      ) : null}

      {order.status === 'done' ? <DoneCards order={order} onChanged={applyAction} /> : null}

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
            order.areaM2 ? t('order.areaText', { area: areaText(order.areaM2, order.areaExact !== false) }) : null,
            order.deep ? t('order.addons.deep') : null,
            order.windows ? t('order.addons.windows') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        />
        {order.notes ? <DetailRow icon="info" label={t('status.notes')} value={order.notes} /> : null}
        {order.photos.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photos}>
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
      </Card>

      {!paymentDue ? <PaymentCard order={order} onPaid={load} /> : null}

      {order.repeat ? <RepeatCard order={order} onChanged={applyAction} /> : null}

      <Card style={{ gap: spacing.md }}>
        <SectionTitle>{t('changes.title')}</SectionTitle>
        <History order={order} />
      </Card>

      {!final ? (
        <Button
          label={t('edit.open')}
          variant="secondary"
          icon="edit"
          onPress={() => router.push({ pathname: '/order/edit', params: { id: String(order.id) } })}
        />
      ) : null}

      {CANCELLABLE.includes(order.status) ? (
        <Button
          label={t('reschedule.open')}
          variant="secondary"
          icon="calendar"
          onPress={() => router.push({ pathname: '/order/reschedule', params: { id: String(order.id) } })}
        />
      ) : null}
      {final ? (
        <Button
          label={t('status.bookAgain')}
          icon="repeat"
          onPress={() => router.push({ pathname: '/order/new', params: { from: String(order.id) } })}
        />
      ) : null}
      {CANCELLABLE.includes(order.status) ? <CancelButton order={order} onCancelled={applyAction} /> : null}
      <Button label={t('status.home')} variant="secondary" icon="home" onPress={() => router.dismissTo('/')} />
    </ScrollView>
  );
}

/** Price breakdown, total and how the order is paid; offers to pay when a card payment is still due. */
function PaymentCard({
  order,
  onPaid,
  autoPay,
  onAutoPay,
}: {
  order: OrderDetail;
  onPaid: () => void;
  /** Opens the payment page as soon as the card appears, e.g. right after the order is placed. */
  autoPay?: boolean;
  onAutoPay?: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const pay = useCallback(async () => {
    setPaying(true);
    setError(null);
    try {
      await payForOrder(order.id);
      onPaid();
    } catch (err) {
      setError(err);
    } finally {
      setPaying(false);
    }
  }, [order.id, onPaid]);

  const autoPayStarted = useRef(false);
  useEffect(() => {
    if (!autoPay || autoPayStarted.current) return;
    autoPayStarted.current = true;
    onAutoPay?.();
    // Right after placing the order: once back from the payment page, offer notifications (see order/new.tsx).
    pay().then(() => enablePush({ ask: true }));
  }, [autoPay, onAutoPay, pay]);

  const lines = (
    [
      [
        [t(`order.sizesLong.${order.apartmentSize}`), order.areaM2 ? t('order.areaText', { area: areaText(order.areaM2, order.areaExact !== false) }) : null]
          .filter(Boolean)
          .join(', '),
        order.basePrice,
      ],
      [t('order.addons.deep'), order.deepPrice],
      [t('order.addons.windows'), order.windowsPrice],
      [t('status.weekend'), order.weekendSurcharge],
    ] as const
  ).filter(([, amount]) => amount > 0);

  const cash = order.paymentMethod === 'cash';
  const paid = order.paymentStatus === 'paid';
  const due = !cash && !paid && order.status !== 'cancelled';
  const failed = order.paymentStatus === 'failed';
  // Paid, but the order was cancelled afterwards: the money goes back.
  const refundDue = order.paymentStatus === 'refund_due';
  // The dispatcher has sent the money back.
  const refunded = order.paymentStatus === 'refunded';

  return (
    <Card style={{ gap: spacing.md }}>
      <SectionTitle>{t('payment.title')}</SectionTitle>
      <View style={{ gap: spacing.sm }}>
        {lines.map(([label, amount]) => (
          <View key={label} style={styles.priceLine}>
            <Text style={[styles.sub, styles.flex]}>{label}</Text>
            <Text style={styles.sub}>{formatAMD(amount)}</Text>
          </View>
        ))}
      </View>
      <View style={styles.divider} />
      <View style={styles.priceLine}>
        <Text style={styles.label}>{t('status.total')}</Text>
        <Text style={styles.total}>{formatAMD(order.total)}</Text>
      </View>
      {cash ? (
        <PaymentNote icon="cash" color={colors.textMuted} text={t('order.paymentNote')} />
      ) : paid && order.extraCash ? (
        <PaymentNote icon="cash" color={colors.textMuted} text={t('payment.extraCash', { amount: formatAMD(order.extraCash) })} />
      ) : paid && order.refundOwed ? (
        <PaymentNote
          icon="card"
          color={colors.textMuted}
          text={t(order.partialRefundedAt ? 'payment.partialRefunded' : 'payment.partialRefundDue', {
            amount: formatAMD(order.refundOwed),
          })}
        />
      ) : paid ? (
        <PaymentNote icon="checkCircle" color={colors.freshDark} text={t('payment.paid')} />
      ) : refundDue ? (
        <PaymentNote icon="card" color={colors.textMuted} text={t('payment.refundDue')} />
      ) : refunded ? (
        <PaymentNote icon="checkCircle" color={colors.textMuted} text={t('payment.refunded')} />
      ) : due ? (
        <View style={[styles.due, failed && styles.dueFailed]}>
          <PaymentNote
            icon="card"
            color={failed ? colors.danger : colors.amber}
            text={failed ? t('payment.failed') : t('payment.pending')}
          />
          <ErrorNotice error={error} style={styles.noticeOnTint} />
          <Button
            label={t('payment.payNow', { price: formatAMD(order.total) })}
            icon="card"
            onPress={pay}
            loading={paying}
          />
        </View>
      ) : null}
    </Card>
  );
}

function PaymentNote({ icon, color, text }: { icon: 'cash' | 'card' | 'checkCircle'; color: string; text: string }) {
  const styles = useStyles();
  return (
    <View style={styles.paymentNote}>
      <Icon name={icon} size={18} color={color} />
      <Text style={[styles.paymentNoteText, { color }]}>{text}</Text>
    </View>
  );
}

/** When the order reached this status. Moving the order to another time isn't a new step of the progress. */
function eventTime(order: OrderDetail, status: OrderDetail['status']): string | undefined {
  return order.events.findLast((e) => e.status === status && e.kind !== 'rescheduled')?.at;
}

function Elapsed({ since }: { since?: string }) {
  const colors = useColors();
  const styles = useStyles();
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
  const colors = useColors();
  const styles = useStyles();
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
            <View style={[styles.flex, styles.timelineText, last && styles.timelineTextLast]}>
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

/** One line per change: what happened, who did it and when, newest first. */
function History({ order }: { order: OrderDetail }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const lines = [...order.events].reverse();
  return (
    <View style={{ gap: spacing.md }}>
      {lines.map((e, i) => (
        <View key={`${e.at}-${i}`} style={{ gap: 2 }}>
          <Text style={styles.value}>{historyText(t, order, e)}</Text>
          <Text style={styles.sub}>
            {e.actor ? `${t(`changes.by.${e.actor}`)} · ` : ''}
            {formatDateTime(t, e.at)}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** What an event did, in the client's words. */
function historyText(t: TFunction, order: OrderDetail, e: OrderEvent): string {
  if (e.kind === 'edited') {
    let changes: EditChanges = {};
    try {
      changes = JSON.parse(e.detail ?? '{}');
    } catch {
      // An unreadable detail still says that the order was changed.
    }
    const fields = Object.keys(changes) as EditableField[];
    const parts = fields.map((f) => {
      const [, to] = changes[f]!;
      if (f === 'apartmentSize') return `${t('changes.fields.apartmentSize')}: ${t(`order.sizesLong.${String(to)}`)}`;
      // The area's text: "68" or "51–75" (older servers stored the number).
      if (f === 'areaM2' && to !== null && to !== '') {
        return `${t('changes.fields.areaM2')}: ${t('order.areaText', { area: String(to) })}`;
      }
      if (f === 'windows') return `${t('order.addons.windows')}: ${t(to ? 'changes.added' : 'changes.removed')}`;
      if (f === 'phone' || f === 'address') return `${t(`changes.fields.${f}`)}: ${String(to ?? '')}`;
      return t(`changes.fields.${f}`);
    });
    return parts.length ? `${t('changes.edited')}: ${parts.join('; ')}` : t('changes.edited');
  }
  if (e.kind === 'rescheduled') {
    return t('changes.rescheduled', { from: formatWhen(t, e.detail) });
  }
  if (e.kind === 'remeasured') {
    try {
      const d = JSON.parse(e.detail ?? '{}') as { apartmentSize?: [string, string]; areaM2?: [string | number | null, string | number]; total?: [number, number] };
      if (d.apartmentSize && d.areaM2 && d.total) {
        return t('changes.remeasured', {
          size: t(`order.sizesLong.${d.apartmentSize[1]}`),
          area: t('order.areaText', { area: String(d.areaM2[1]) }),
          from: formatAMD(d.total[0]),
          to: formatAMD(d.total[1]),
        });
      }
    } catch {
      // Fall back to the plain label.
    }
    return t('changes.remeasuredShort');
  }
  if (e.kind && HISTORY_KINDS.includes(e.kind)) return t(`changes.kinds.${e.kind}`);
  return t(`status.${e.status}.short`);
}

const HISTORY_KINDS: EventKind[] = [
  'late_cancel',
  'repeat',
  'repeat_no_capacity',
  'cleaner_declined',
  'expired',
  'confirmed',
  'auto_confirmed',
  'disputed',
  'dispute_resolved',
];

function DetailRow({
  icon,
  label,
  value,
}: {
  icon: 'location' | 'calendar' | 'home' | 'info';
  label: string;
  value: string;
}) {
  const colors = useColors();
  const styles = useStyles();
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

/** Repeat booking: how often, the next cleaning, and stopping it (two taps, like cancelling). */
function RepeatCard({ order, onChanged }: { order: OrderDetail; onChanged: (o: OrderDetail) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const repeat = order.repeat!;

  const stop = async () => {
    setLoading(true);
    setError(null);
    try {
      onChanged(await api.stopRepeat(order.id));
      successFeedback();
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
      setConfirming(false);
    }
  };

  return (
    <Card style={{ gap: spacing.md }}>
      <View style={styles.row}>
        <IconBadge name="repeat" tone={repeat.active ? 'solid' : 'soft'} />
        <View style={styles.flex}>
          <Text style={styles.label}>{t(`repeat.every${repeat.everyDays}Long`)}</Text>
          <Text style={styles.sub}>
            {repeat.active
              ? t('repeat.next', { when: formatDateTime(t, repeat.nextAt), count: REPEAT_CREATE_DAYS_AHEAD })
              : t('repeat.stopped')}
          </Text>
        </View>
      </View>
      <ErrorNotice error={error} />
      {!repeat.active ? null : confirming ? (
        <>
          <Text style={styles.value}>{t('repeat.stopConfirm')}</Text>
          <View style={styles.row}>
            <Button label={t('repeat.keep')} variant="secondary" onPress={() => setConfirming(false)} style={styles.flex} />
            <Button label={t('repeat.stopYes')} onPress={stop} loading={loading} style={[styles.flex, styles.danger]} />
          </View>
        </>
      ) : (
        <Pressable accessibilityRole="button" onPress={() => setConfirming(true)} style={styles.cancelLink}>
          <Text style={styles.cancelText}>{t('repeat.stop')}</Text>
        </Pressable>
      )}
    </Card>
  );
}

/** Two taps to cancel, without a native dialog (Alert isn't available on web). Says whether it's still free. */
function CancelButton({ order, onCancelled }: { order: OrderDetail; onCancelled: (o: OrderDetail) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const orderId = order.id;
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // On failure the confirmation stays open with the error, so "Yes, cancel" is the retry.
  const cancel = async () => {
    setLoading(true);
    setError(null);
    try {
      onCancelled(await api.cancelOrder(orderId));
      setConfirming(false);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  if (!confirming) {
    return (
      <Pressable accessibilityRole="button" onPress={() => setConfirming(true)} style={styles.cancelLink}>
        <Text style={styles.cancelText}>{t('status.cancel')}</Text>
      </Pressable>
    );
  }
  return (
    <Card style={{ gap: spacing.md }}>
      <Text style={styles.label}>{t('status.cancelConfirm')}</Text>
      {isLateChange(order) ? (
        <View style={styles.lateNote}>
          <Icon name="info" size={18} color={colors.amber} />
          <Text style={styles.lateNoteText}>{t('status.cancelLate', { count: FREE_CANCEL_HOURS })}</Text>
        </View>
      ) : (
        <Text style={styles.sub}>{t('status.cancelFree', { count: FREE_CANCEL_HOURS })}</Text>
      )}
      <ErrorNotice error={error} />
      <View style={styles.row}>
        <Button
          label={t('status.keep')}
          variant="secondary"
          onPress={() => {
            setError(null);
            setConfirming(false);
          }}
          disabled={loading}
          style={styles.flex}
        />
        <Button label={t('status.cancelYes')} onPress={cancel} loading={loading} style={[styles.flex, styles.danger]} />
      </View>
    </Card>
  );
}

/**
 * A finished job: the cleaner's photos, then the client's check (confirm or report), then the outcome. A server
 * without the check (no `clientConfirmation`) only asks for the rating, as before.
 */
function DoneCards({ order, onChanged }: { order: OrderDetail; onChanged: (o: OrderDetail) => void }) {
  const state = order.clientConfirmation;
  if (!state) return <RateCard order={order} onRated={onChanged} />;
  return (
    <>
      <WorkGallery order={order} />
      {state === 'pending' ? <CheckCard order={order} onAnswered={onChanged} /> : <ResultState order={order} />}
      {state === 'confirmed' ? <RateCard order={order} onRated={onChanged} /> : null}
    </>
  );
}

function RateCard({ order, onRated }: { order: OrderDetail; onRated: (o: OrderDetail) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const rated = order.rating !== null;
  const shown = rated ? order.rating! : stars;

  const submit = async () => {
    setLoading(true);
    setError(null);
    try {
      onRated(await api.rateOrder(order.id, stars, comment.trim()));
      successFeedback();
    } catch (err) {
      setError(err);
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
          <ErrorNotice error={error} />
          <Button label={t('status.sendRating')} onPress={submit} disabled={stars === 0} loading={loading} />
        </>
      )}
    </Card>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
  hero: {
    backgroundColor: colors.heroSoft,
    borderRadius: radius.xl,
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
  // Steps without a time yet still get a full touch-height row, so the rail doesn't bunch up.
  timelineText: { minHeight: 44, paddingBottom: spacing.md },
  timelineTextLast: { minHeight: 0, paddingBottom: 0 },
  detailRow: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  // Lines the photos up with the text of the rows above (icon 18 + gap).
  photos: { gap: spacing.sm, paddingLeft: 18 + spacing.md },
  thumb: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.border },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  priceLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: spacing.md },
  paymentNote: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  paymentNoteText: { flex: 1, fontSize: font.sm, lineHeight: 18 },
  due: {
    gap: spacing.md,
    padding: spacing.md,
    marginHorizontal: -spacing.xs,
    borderRadius: radius.md,
    backgroundColor: colors.amberSoft,
    ...continuous,
  },
  dueFailed: { backgroundColor: colors.dangerSoft },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
    ...continuous,
  },
  noticeText: { flex: 1, fontSize: font.sm, lineHeight: 18, color: colors.dangerDark },
  // The payment box is already tinted, so the error strip inside it sits on white.
  noticeOnTint: { backgroundColor: colors.surface },
  total: { fontSize: font.lg, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  cancelLink: { minHeight: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  cancelText: { color: colors.danger, fontSize: font.md, fontWeight: '600' },
  danger: { backgroundColor: colors.danger },
  lateNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.amberSoft,
    ...continuous,
  },
  lateNoteText: { flex: 1, fontSize: font.sm, lineHeight: 18, color: colors.text },
  stars: { flexDirection: 'row', justifyContent: 'center', gap: spacing.xs },
  star: { width: TOUCH_TARGET + 4, height: TOUCH_TARGET + 4, alignItems: 'center', justifyContent: 'center' },
}));
