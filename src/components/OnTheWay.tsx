import { useEffect, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { CleanerOnTheWay, OrderDetail } from '@shared/types';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { TrackMap } from '@/components/TrackMap';
import { Card, IconBadge } from '@/components/ui';
import { formatAge, formatClock, formatDateTime, OLD_POSITION_MINUTES } from '@/lib/orderFormat';
import { continuous, font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

/** Her phone has not reported a position for this long: she may be out of signal (or the app was closed). */
export const STALE_AFTER_MINUTES = 5;

/** Yandex's driving time (recomputed by the server every 5 minutes), when there is one; otherwise the live estimate is used. */
function roadEta(order: OrderDetail) {
  const eta = order.eta;
  if (!eta || eta.source !== 'yandex') return null;
  return { minutes: eta.minutes, km: eta.distanceM === null ? null : Math.round(eta.distanceM / 100) / 10, at: formatClock(eta.updatedAt) };
}

/**
 * What the client sees while the cleaner is on her way, always something:
 * - fresh position: the map with her dot, distance and minutes;
 * - position older than 3 hours: no map and no old estimate, just when she was last seen and a way to call her;
 * - older position (her phone stopped reporting): the last known one, dimmed, with "last seen N min ago" and the last
 *   estimate marked as old;
 * - no position yet: a time-based estimate (from her home pin, else the booked time) and the address on the map.
 */
export function OnTheWay({ order }: { order: OrderDetail }) {
  const { i18n } = useTranslation();
  if (order.cleanerOnTheWay) return <WithPosition order={order} way={order.cleanerOnTheWay} lang={i18n.language} />;
  return <WithoutPosition order={order} lang={i18n.language} />;
}

function WithPosition({ order, way, lang }: { order: OrderDetail; way: CleanerOnTheWay; lang: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  // Ticks so "last seen N min ago" stays right between polls.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const ago = Math.max(0, Math.round((now - new Date(way.updatedAt).getTime()) / 60_000));
  if (ago > OLD_POSITION_MINUTES) return <NoRecentPosition order={order} ago={ago} />;
  const stale = way.stale === true || ago >= STALE_AFTER_MINUTES;
  const road = roadEta(order);
  const minutes = road ? road.minutes : way.etaMinutes;
  const km = road ? road.km : way.distanceKm;
  const label = minutes === null ? t('tracking.onTheWay') : t(stale ? 'tracking.lastEta' : 'tracking.eta', { count: minutes });
  return (
    <Card style={styles.onTheWay}>
      <View style={styles.row}>
        <IconBadge name="car" tone="solid" />
        <View style={styles.flex}>
          <Text style={styles.label} accessibilityLiveRegion="polite">
            {label}
          </Text>
          <Text style={styles.sub}>
            {[
              km !== null ? t('tracking.distance', { km }) : null,
              stale
                ? t('tracking.lastSeen', { ago: formatAge(t, ago) })
                : road
                  ? t('tracking.etaUpdatedAt', { time: road.at })
                  : ago < 1
                    ? t('tracking.updatedNow')
                    : t('tracking.updatedAgo', { count: ago }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
      </View>
      {stale ? (
        <View style={styles.stale} accessibilityRole="alert">
          <Text style={styles.staleText}>{t('tracking.stale')}</Text>
        </View>
      ) : null}
      <View style={[styles.trackMap, stale && styles.dimmed]}>
        <TrackMap home={order.location} cleaner={way.location} lang={lang} />
      </View>
      <Text style={styles.sub}>{t(stale ? 'tracking.staleNote' : road ? 'tracking.roadNote' : 'tracking.estimateNote')}</Text>
    </Card>
  );
}

/** Her last position is days (or hours) old: nothing on a map or an estimate is true any more, so say so and offer a call. */
function NoRecentPosition({ order, ago }: { order: OrderDetail; ago: number }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const cleaner = order.cleaner;
  return (
    <Card style={styles.onTheWay}>
      <View style={styles.row}>
        <IconBadge name="car" tone="solid" />
        <View style={styles.flex}>
          <Text style={styles.label} accessibilityLiveRegion="polite">
            {t('tracking.noRecent', { ago: formatAge(t, ago) })}
          </Text>
        </View>
        {cleaner ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('status.call', { name: cleaner.name })}
            onPress={() => Linking.openURL(`tel:${cleaner.phone}`)}
            style={styles.callButton}
          >
            <Icon name="phone" size={20} color={colors.onPrimary} />
          </Pressable>
        ) : null}
      </View>
    </Card>
  );
}

/** She pressed "On my way" but her phone has not posted a position (yet): a guess, clearly labelled as one. */
function WithoutPosition({ order, lang }: { order: OrderDetail; lang: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const est = order.cleanerEstimate ?? null;
  const home = est?.basis === 'home' && est.etaMinutes !== null;
  const expected = est?.expectedAt ? formatDateTime(t, est.expectedAt) : null;
  const road = roadEta(order);
  let label = t('tracking.onTheWay');
  let note = t('tracking.waitingNote');
  if (road) {
    label = t('tracking.eta', { count: road.minutes });
    note = t('tracking.roadNote');
  } else if (home) {
    label = t('tracking.estimatedHome', { count: est.etaMinutes! });
    note = t('tracking.estimatedHomeNote');
  } else if (expected) {
    label = t('tracking.expected', { time: expected });
    note = t('tracking.expectedNote');
  }
  return (
    <Card style={styles.onTheWay}>
      <View style={styles.row}>
        <IconBadge name="car" tone="solid" />
        <View style={styles.flex}>
          <Text style={styles.label} accessibilityLiveRegion="polite">
            {label}
          </Text>
          {road ? (
            <Text style={styles.sub}>
              {[road.km !== null ? t('tracking.distance', { km: road.km }) : null, t('tracking.etaUpdatedAt', { time: road.at })]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          ) : home && est.distanceKm !== null ? (
            <Text style={styles.sub}>{t('tracking.distance', { km: est.distanceKm })}</Text>
          ) : null}
        </View>
      </View>
      {order.location ? (
        <View style={styles.trackMap}>
          <TrackMap home={order.location} cleaner={home ? est.start : null} lang={lang} />
        </View>
      ) : null}
      <Text style={styles.sub}>{note}</Text>
    </Card>
  );
}

const useStyles = makeStyles((colors) => ({
  onTheWay: { gap: spacing.md },
  trackMap: { height: 200, borderRadius: radius.md, overflow: 'hidden', ...continuous },
  callButton: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    borderRadius: TOUCH_TARGET / 2,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dimmed: { opacity: 0.5 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  sub: { fontSize: font.sm, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  stale: { padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.dangerSoft, ...continuous },
  staleText: { fontSize: font.sm, lineHeight: 18, color: colors.dangerDark },
}));
