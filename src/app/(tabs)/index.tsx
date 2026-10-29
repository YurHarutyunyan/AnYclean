// Home tab: greeting, the orders that are happening now, and a card per service we offer.
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { LanguageToggle } from '@/components/LanguageToggle';
import { ActiveOrderCard } from '@/components/OrderCards';
import { ServiceCard } from '@/components/ServiceCard';
import { ErrorState, ListSkeleton, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, IconBadge } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { api } from '@/lib/api';
import { isOffline } from '@/lib/errorMessage';
import { SERVICES } from '@/lib/services';
import { useOrderList } from '@/lib/useOrderList';
import { isFinal } from '@shared/types';
import { useAuth } from '@/store/authStore';
import { colors, font, spacing } from '@/theme';

export default function Home() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const { orders, error, loading, load } = useOrderList();
  const [refreshing, setRefreshing] = useState(false);
  const [isCleaner, setIsCleaner] = useState(false);

  // Refresh whenever the screen comes back into view (e.g. after placing an order).
  useFocusEffect(
    useCallback(() => {
      load();
      // An approved cleaner gets a shortcut to her jobs; anyone else (or no answer) just doesn't see it.
      api
        .cleaner()
        .then((r) => setIsCleaner(r.cleaner?.status === 'approved'))
        .catch(() => {});
    }, [load]),
  );

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const active = orders?.filter((o) => !isFinal(o.status)) ?? [];

  return (
    // The tab bar is below; this screen draws its own top bar, so the top safe area is handled here.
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
        </View>

        {orders === null ? (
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
          <ActiveOrderCard key={o.id} order={o} />
        ))}

        {SERVICES.map((service) => (
          <ServiceCard key={service.id} service={service} variant="summary" />
        ))}

        {isCleaner ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/cleaner')}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Card style={styles.jobs}>
              <IconBadge name="sparkles" />
              <View style={styles.flex}>
                <Text style={styles.jobsTitle}>{t('home.yourJobs')}</Text>
                <Text style={styles.jobsHint}>{t('home.yourJobsHint')}</Text>
              </View>
              <Icon name="chevronRight" size={20} color={colors.textMuted} />
            </Card>
          </Pressable>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  greeting: { flex: 1, fontSize: font.lg, fontWeight: '600', color: colors.text },
  pressed: { opacity: 0.7 },
  jobs: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  jobsTitle: { fontSize: font.md, fontWeight: '600', color: colors.text },
  jobsHint: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
});
