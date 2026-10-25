import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon, IconName } from '@/components/Icon';
import { LanguageToggle } from '@/components/LanguageToggle';
import { Card, IconBadge, SectionTitle } from '@/components/ui';
import { formatAMD } from '@shared/pricing';
import { isFinal, type OrderSummary } from '@shared/types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errorMessage';
import { formatWhen, STATUS_ICONS } from '@/lib/orderFormat';
import { useAuth } from '@/store/authStore';
import { colors, continuous, font, radius, spacing, TOUCH_TARGET } from '@/theme';

const HOW_IT_WORKS: { icon: IconName; key: string }[] = [
  { icon: 'home', key: 'home.how1' },
  { icon: 'clock', key: 'home.how2' },
  { icon: 'sparkles', key: 'home.how3' },
];

export default function Home() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const signOut = useAuth((s) => s.signOut);
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setOrders(await api.listOrders());
      setError(null);
    } catch (err) {
      setError(errorMessage(t, err));
    }
  }, [t]);

  // Refresh whenever the screen comes back into view (e.g. after placing an order).
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  // Active orders first, then the rest; each group newest first (the server sends newest first).
  const sorted = orders ? [...orders].sort((a, b) => Number(isFinal(a.status)) - Number(isFinal(b.status))) : [];

  return (
    // No navigation bar on this screen, so the safe area is handled here (works on Android too).
    <SafeAreaView style={styles.flex} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
      >
        <View style={styles.topBar}>
          <Text style={styles.greeting} numberOfLines={1}>
            {user?.name ? t('home.helloName', { name: user.name }) : t('home.hello')}
          </Text>
          <LanguageToggle />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('auth.logout')}
            onPress={signOut}
            style={styles.iconButton}
          >
            <Icon name="logout" size={20} color={colors.textMuted} />
          </Pressable>
        </View>

        <View style={styles.hero}>
          <View style={styles.heroIcon}>
            <Icon name="sparkles" size={28} color={colors.onPrimary} />
          </View>
          <Text style={styles.title}>{t('home.title')}</Text>
          <Text style={styles.subtitle}>{t('home.subtitle')}</Text>
          <Button label={t('home.cta')} icon="sparkles" onPress={() => router.push('/order/new')} style={styles.cta} />
        </View>

        {error ? (
          <Text style={styles.error} selectable>
            {error}
          </Text>
        ) : null}

        {sorted.length > 0 ? (
          <>
            <SectionTitle>{t('home.myOrders')}</SectionTitle>
            {sorted.map((o) => (
              <OrderRow key={o.id} order={o} />
            ))}
          </>
        ) : null}

        <SectionTitle>{t('home.howItWorks')}</SectionTitle>
        <Card style={{ gap: spacing.lg }}>
          {HOW_IT_WORKS.map((step, i) => (
            <View key={step.key} style={styles.howRow}>
              <IconBadge name={step.icon} />
              <View style={styles.flex}>
                <Text style={styles.howStep}>{t('common.stepN', { n: i + 1 })}</Text>
                <Text style={styles.howText}>{t(step.key)}</Text>
              </View>
            </View>
          ))}
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

function OrderRow({ order }: { order: OrderSummary }) {
  const { t } = useTranslation();
  const active = !isFinal(order.status);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/order/[id]', params: { id: String(order.id) } })}
      style={({ pressed }) => pressed && { opacity: 0.7 }}
    >
      <Card style={styles.orderRow}>
        <IconBadge name={STATUS_ICONS[order.status]} tone={active ? 'solid' : 'soft'} />
        <View style={styles.flex}>
          <Text style={[styles.orderStatus, !active && { color: colors.textMuted }]}>
            {t(`status.${order.status}.short`)}
          </Text>
          <Text style={styles.orderMeta} numberOfLines={1}>
            {formatWhen(t, order.scheduledAt)} · {t('order.hoursShort', { count: order.hours })} ·{' '}
            {formatAMD(order.total)}
          </Text>
          <Text style={styles.orderMeta} numberOfLines={1}>
            {order.address}
          </Text>
        </View>
        <Icon name="chevronRight" size={18} color={colors.textMuted} />
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.lg },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  greeting: { flex: 1, fontSize: font.lg, fontWeight: '700', color: colors.text },
  iconButton: { width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  hero: {
    backgroundColor: colors.primarySoft,
    borderRadius: radius.lg,
    padding: spacing.xl,
    gap: spacing.sm,
    ...continuous,
  },
  heroIcon: {
    width: 52,
    height: 52,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
    ...continuous,
  },
  title: { fontSize: font.xxl, fontWeight: '800', color: colors.text, lineHeight: 34 },
  subtitle: { fontSize: font.md, color: colors.textMuted, lineHeight: 21 },
  cta: { marginTop: spacing.md },
  howRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  howStep: { fontSize: font.sm, color: colors.textMuted, fontWeight: '600' },
  howText: { fontSize: font.md, color: colors.text, marginTop: 2 },
  error: { color: colors.danger, fontSize: font.sm, textAlign: 'center' },
  orderRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  orderStatus: { fontSize: font.md, fontWeight: '700', color: colors.text },
  orderMeta: { fontSize: font.sm, color: colors.textMuted, marginTop: 2, fontVariant: ['tabular-nums'] },
});
