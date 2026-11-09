// History tab: all the client's orders (a guest is asked to sign in) as cards, the ones happening now first, then the past ones a page at a time.
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { GuestCard } from '@/components/GuestCard';
import { ActiveOrderCard, PastOrderCard } from '@/components/OrderCards';
import { ErrorState, ListSkeleton, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, SectionTitle } from '@/components/ui';
import { isOffline } from '@/lib/errorMessage';
import { useOrderList } from '@/lib/useOrderList';
import { isFinal } from '@shared/types';
import { useAuth } from '@/store/authStore';
import { font, makeStyles, spacing, useColors } from '@/theme';

export default function History() {
  const styles = useStyles();
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  if (user) return <OrderList />;
  return (
    <View style={styles.content}>
      <GuestCard icon="receipt" title={t('guest.historyTitle')} hint={t('guest.historyHint')} note={t('guest.historyNote')} />
    </View>
  );
}

function OrderList() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { orders, hasMore, error, loading, load, moreError, loadingMore, loadMore } = useOrderList();
  const [refreshing, setRefreshing] = useState(false);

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

  // The list is virtualised: the active orders are its header, the older-orders controls its footer.
  const header = (
    <View style={styles.group}>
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

      {orders !== null && orders.length === 0 && !error ? (
        <Card style={styles.empty}>
          <Text style={styles.emptyTitle}>{t('history.empty')}</Text>
          <Text style={styles.emptyText}>{t('history.emptyHint')}</Text>
        </Card>
      ) : null}

      {active.length > 0 ? <SectionTitle>{t('history.active')}</SectionTitle> : null}
      {active.map((o) => (
        <ActiveOrderCard key={o.id} order={o} />
      ))}
      {past.length > 0 ? <SectionTitle>{t('history.past')}</SectionTitle> : null}
    </View>
  );

  const footer = (
    <View style={styles.group}>
      {moreError ? (
        <Notice
          tone="quiet"
          text={isOffline(moreError) ? t('states.staleOffline') : t('states.stale')}
          icon={isOffline(moreError) ? 'offline' : 'warning'}
          action={{ label: t('common.retry'), onPress: loadMore, loading: loadingMore }}
        />
      ) : null}
      {hasMore ? (
        <Button label={t('history.showOlder')} variant="secondary" loading={loadingMore} onPress={loadMore} />
      ) : null}
    </View>
  );

  return (
    <FlatList
      data={past}
      keyExtractor={(o) => String(o.id)}
      renderItem={({ item }) => <PastOrderCard order={item} />}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      ItemSeparatorComponent={Gap}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
    />
  );
}

function Gap() {
  const styles = useStyles();
  return <View style={styles.gap} />;
}

const useStyles = makeStyles((colors) => ({
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  group: { gap: spacing.md, marginBottom: spacing.md },
  gap: { height: spacing.md },
  empty: { gap: spacing.xs },
  emptyTitle: { fontSize: font.md, fontWeight: '600', color: colors.text },
  emptyText: { fontSize: font.md, lineHeight: 21, color: colors.textMuted },
}));
