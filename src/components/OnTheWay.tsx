import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { OrderDetail } from '@shared/types';
import { Text } from '@/components/Text';
import { TrackMap } from '@/components/TrackMap';
import { Card, IconBadge } from '@/components/ui';
import { colors, continuous, font, radius, spacing } from '@/theme';

/** Her phone has not reported a position for this long: she may be out of signal (or the app was closed). */
export const STALE_AFTER_MINUTES = 5;

/** Where the cleaner is and about when she'll arrive, from her phone's latest position (refreshed by the polling). */
export function OnTheWay({ order }: { order: OrderDetail }) {
  const { t, i18n } = useTranslation();
  const way = order.cleanerOnTheWay!;
  // Ticks so "updated N min ago" stays right between polls.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const ago = Math.max(0, Math.round((now - new Date(way.updatedAt).getTime()) / 60_000));
  const stale = ago >= STALE_AFTER_MINUTES;
  return (
    <Card style={styles.onTheWay}>
      <View style={styles.row}>
        <IconBadge name="car" tone="solid" />
        <View style={styles.flex}>
          <Text style={styles.label} accessibilityLiveRegion="polite">
            {stale || way.etaMinutes === null ? t('tracking.onTheWay') : t('tracking.eta', { count: way.etaMinutes })}
          </Text>
          <Text style={styles.sub}>
            {[
              !stale && way.distanceKm !== null ? t('tracking.distance', { km: way.distanceKm }) : null,
              ago < 1 ? t('tracking.updatedNow') : t('tracking.updatedAgo', { count: ago }),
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
        <TrackMap home={order.location} cleaner={way.location} lang={i18n.language} />
      </View>
      <Text style={styles.sub}>{t(stale ? 'tracking.staleNote' : 'tracking.estimateNote')}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  onTheWay: { gap: spacing.md },
  trackMap: { height: 200, borderRadius: radius.md, overflow: 'hidden', ...continuous },
  dimmed: { opacity: 0.5 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  sub: { fontSize: font.sm, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  stale: { padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.dangerSoft, ...continuous },
  staleText: { fontSize: font.sm, lineHeight: 18, color: colors.danger },
});
