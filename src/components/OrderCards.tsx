// An order as a card, for the Home and History tabs. Tapping opens the order.
import { router } from 'expo-router';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { Card } from '@/components/ui';
import { formatWhen, STATUS_ICONS } from '@/lib/orderFormat';
import { formatAMD } from '@shared/pricing';
import type { OrderSummary } from '@shared/types';
import { font, makeStyles, spacing, statusColorsFor, useColors } from '@/theme';

const openOrder = (id: number) => router.push({ pathname: '/order/[id]', params: { id: String(id) } });

/** An order that is still happening: status, time and address. */
export function ActiveOrderCard({ order }: { order: OrderSummary }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const tone = statusColorsFor(colors)[order.status];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t('home.current')}: ${t(`status.${order.status}.short`)}`}
      onPress={() => openOrder(order.id)}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Card style={styles.row}>
        <View style={[styles.badge, { backgroundColor: tone.bg }]}>
          <Icon name={STATUS_ICONS[order.status]} size={22} color={tone.fg} />
        </View>
        <View style={styles.flex}>
          <Text style={[styles.status, { color: tone.fg }]}>{t(`status.${order.status}.short`)}</Text>
          <Text style={styles.when}>{formatWhen(t, order.scheduledAt)}</Text>
          <Text style={styles.muted} numberOfLines={1}>
            {order.address}
          </Text>
        </View>
        <Icon name="chevronRight" size={20} color={colors.textMuted} />
      </Card>
    </Pressable>
  );
}

/** A finished or cancelled order: time, address, total and how it ended. */
export function PastOrderCard({ order }: { order: OrderSummary }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => openOrder(order.id)}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Card style={styles.row}>
        <View style={styles.flex}>
          <Text style={styles.pastWhen}>{formatWhen(t, order.scheduledAt)}</Text>
          <Text style={styles.muted} numberOfLines={1}>
            {order.address}
          </Text>
        </View>
        <View style={styles.right}>
          <Text style={styles.pastWhen}>{formatAMD(order.total)}</Text>
          <Text style={[styles.pastStatus, { color: statusColorsFor(colors)[order.status].fg }]}>
            {t(`status.${order.status}.short`)}
          </Text>
        </View>
      </Card>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  badge: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  status: { fontSize: font.sm, fontWeight: '600' },
  when: { fontSize: font.lg, fontWeight: '600', color: colors.text, marginTop: 1, fontVariant: ['tabular-nums'] },
  muted: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  pastWhen: { fontSize: font.md, fontWeight: '500', color: colors.text, fontVariant: ['tabular-nums'] },
  right: { alignItems: 'flex-end' },
  pastStatus: { fontSize: font.sm, marginTop: 2 },
}));
