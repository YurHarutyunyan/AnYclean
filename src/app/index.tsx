import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Ararat } from '@/components/Ararat';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { LanguageToggle } from '@/components/LanguageToggle';
import { ErrorState, ListSkeleton, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { SectionTitle } from '@/components/ui';
import { BASE_PRICES, formatAMD } from '@shared/pricing';
import { isFinal, type OrderSummary } from '@shared/types';
import { api } from '@/lib/api';
import { isOffline } from '@/lib/errorMessage';
import { formatWhen, STATUS_ICONS } from '@/lib/orderFormat';
import { useAuth } from '@/store/authStore';
import { colors, continuous, font, fonts, radius, spacing, statusColors, TOUCH_TARGET } from '@/theme';

const HOW_IT_WORKS = ['home.how1', 'home.how2', 'home.how3'];
const FROM_PRICE = Math.min(...Object.values(BASE_PRICES));
/** Past orders shown at first, and added by each "Show more" (the list can grow for years). */
const PAST_PAGE = 5;

export default function Home() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pastShown, setPastShown] = useState(PAST_PAGE);

  // On failure the last loaded list stays on screen.
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setOrders(await api.listOrders());
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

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

  // The server sends newest first.
  const active = orders?.filter((o) => !isFinal(o.status)) ?? [];
  const past = orders?.filter((o) => isFinal(o.status)) ?? [];

  const pastVisible = past.slice(0, pastShown);

  // The list is virtualised: everything above the past orders is the header, what follows them the footer.
  const header = (
    <View style={styles.header}>
      <View style={styles.topBar}>
        <Text style={styles.greeting} numberOfLines={1}>
          {user?.name ? t('home.helloName', { name: user.name }) : t('home.hello')}
        </Text>
        <LanguageToggle />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('account.open')}
          onPress={() => router.push('/account')}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        >
          <Icon name="person" size={22} color={colors.textMuted} />
        </Pressable>
      </View>

      <View style={styles.hero}>
        <View style={styles.heroText}>
          <Text style={styles.title} accessibilityRole="header">
            {t('home.title')}
          </Text>
          <Text style={styles.subtitle}>{t('home.subtitle')}</Text>
          <View style={styles.ctaRow}>
            <Button label={t('home.cta')} onPress={() => router.push('/order/new')} />
            <Text style={styles.fromPrice}>{t('home.fromPrice', { price: formatAMD(FROM_PRICE) })}</Text>
          </View>
        </View>
        <Ararat />
      </View>

      {orders === null ? (
        // First load: a placeholder where the orders go, or what went wrong with a way to try again.
        error ? (
          <ErrorState error={error} onRetry={load} retrying={loading} />
        ) : (
          <ListSkeleton />
        )
      ) : error ? (
        <Notice
          tone="quiet"
          text={isOffline(error) ? t('states.staleOffline') : t('states.stale')}
          icon={isOffline(error) ? 'offline' : 'warning'}
          action={{ label: t('common.retry'), onPress: load, loading }}
        />
      ) : null}

      {active.map((o) => (
        <ActiveOrder key={o.id} order={o} />
      ))}

      {past.length > 0 ? <SectionTitle>{t('home.past')}</SectionTitle> : null}
    </View>
  );

  const footer = (
    <View style={styles.footer}>
      {past.length > pastShown ? (
        <Button label={t('home.showMore')} variant="secondary" onPress={() => setPastShown((n) => n + PAST_PAGE * 2)} />
      ) : null}
      <View style={styles.section}>
        <SectionTitle>{t('home.howItWorks')}</SectionTitle>
        <View style={styles.steps}>
          {HOW_IT_WORKS.map((key, i) => (
            <View key={key} style={styles.step}>
              <View style={styles.stepNumber}>
                <Text style={styles.stepNumberText}>{i + 1}</Text>
              </View>
              <Text style={styles.stepText}>{t(key)}</Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );

  return (
    // No navigation bar on this screen, so the safe area is handled here (works on Android too).
    <SafeAreaView style={styles.flex} edges={['top']}>
      <FlatList
        data={pastVisible}
        keyExtractor={(o) => String(o.id)}
        renderItem={({ item, index }) => (
          <PastOrder order={item} first={index === 0} last={index === pastVisible.length - 1} />
        )}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
      />
    </SafeAreaView>
  );
}

const openOrder = (id: number) => router.push({ pathname: '/order/[id]', params: { id: String(id) } });

/** An order that is still happening: shown big, above everything else. */
function ActiveOrder({ order }: { order: OrderSummary }) {
  const { t } = useTranslation();
  const tone = statusColors[order.status];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t('home.current')}: ${t(`status.${order.status}.short`)}`}
      onPress={() => openOrder(order.id)}
      style={({ pressed }) => [styles.active, pressed && styles.pressed]}
    >
      <View style={[styles.activeBadge, { backgroundColor: tone.bg }]}>
        <Icon name={STATUS_ICONS[order.status]} size={22} color={tone.fg} />
      </View>
      <View style={styles.flex}>
        <Text style={[styles.activeStatus, { color: tone.fg }]}>{t(`status.${order.status}.short`)}</Text>
        <Text style={styles.activeWhen}>{formatWhen(t, order.scheduledAt)}</Text>
        <Text style={styles.muted} numberOfLines={1}>
          {order.address}
        </Text>
      </View>
      <Icon name="chevronRight" size={20} color={colors.textMuted} />
    </Pressable>
  );
}

/** One row of the past orders; together the rows look like one grouped card. */
function PastOrder({ order, first, last }: { order: OrderSummary; first: boolean; last: boolean }) {
  const { t } = useTranslation();
  return (
    <View style={[styles.groupRow, first && styles.groupFirst, last && styles.groupLast]}>
      <Pressable
        accessibilityRole="button"
        onPress={() => openOrder(order.id)}
        style={({ pressed }) => [styles.pastRow, !first && styles.pastDivider, pressed && styles.pressed]}
      >
        <View style={styles.flex}>
          <Text style={styles.pastWhen}>{formatWhen(t, order.scheduledAt)}</Text>
          <Text style={styles.muted} numberOfLines={1}>
            {order.address}
          </Text>
        </View>
        <View style={styles.pastRight}>
          <Text style={styles.pastTotal}>{formatAMD(order.total)}</Text>
          <Text style={[styles.pastStatus, { color: statusColors[order.status].fg }]}>
            {t(`status.${order.status}.short`)}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  header: { gap: spacing.xl, marginBottom: spacing.md },
  footer: { gap: spacing.xl, marginTop: spacing.xl },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: -spacing.sm },
  greeting: { flex: 1, fontSize: font.md, fontWeight: '500', color: colors.textMuted },
  iconButton: { width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.7 },

  hero: { backgroundColor: colors.tuff, borderRadius: radius.xl, overflow: 'hidden', ...continuous },
  heroText: { padding: spacing.xl, paddingBottom: spacing.sm, gap: spacing.md },
  title: {
    fontFamily: fonts.display,
    fontSize: font.xxl,
    lineHeight: 38,
    color: colors.text,
    letterSpacing: -0.4,
  },
  subtitle: { fontSize: font.md, lineHeight: 22, color: colors.text, opacity: 0.75, maxWidth: 300 },
  ctaRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.sm, flexWrap: 'wrap' },
  fromPrice: { fontSize: font.sm, color: colors.text, opacity: 0.7, fontVariant: ['tabular-nums'] },

  active: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...continuous,
  },
  activeBadge: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeStatus: { fontSize: font.sm, fontWeight: '600' },
  activeWhen: { fontSize: font.lg, fontWeight: '600', color: colors.text, marginTop: 1, fontVariant: ['tabular-nums'] },
  muted: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },

  section: { gap: spacing.md },
  groupRow: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.lg,
  },
  groupFirst: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  groupLast: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomLeftRadius: radius.lg,
    borderBottomRightRadius: radius.lg,
  },
  pastRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md },
  pastDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  pastWhen: { fontSize: font.md, fontWeight: '500', color: colors.text, fontVariant: ['tabular-nums'] },
  pastRight: { alignItems: 'flex-end' },
  pastTotal: { fontSize: font.md, fontWeight: '500', color: colors.text, fontVariant: ['tabular-nums'] },
  pastStatus: { fontSize: font.sm, marginTop: 2 },

  steps: { gap: spacing.md },
  step: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  stepNumber: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumberText: { fontFamily: fonts.display, fontSize: font.md, color: colors.primary },
  stepText: { flex: 1, fontSize: font.md, lineHeight: 21, color: colors.text },
});
