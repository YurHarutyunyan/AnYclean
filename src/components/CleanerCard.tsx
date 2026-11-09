import { Linking, Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { OrderCleaner } from '@shared/types';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { Card, IconBadge } from '@/components/ui';
import { font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

/** "2026-10" as the month and year the cleaner joined; null when unknown or not a month. */
function sinceOf(since: string | null | undefined) {
  const match = since ? /^(\d{4})-(\d{2})$/.exec(since) : null;
  const month = match ? Number(match[2]) : 0;
  return match && month >= 1 && month <= 12 ? { month, year: match[1] } : null;
}

/**
 * The client's card of her cleaner: name, rating, a "Verified" badge (selfie + ID checked by us), jobs done, since
 * when she is with us and her short bio. Only what the order payload carries; the call button while the order is open.
 */
export function CleanerCard({ cleaner, canCall }: { cleaner: OrderCleaner; canCall: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const since = sinceOf(cleaner.since);
  const facts = [
    cleaner.jobsDone > 0 ? t('cleanerCard.jobs', { count: cleaner.jobsDone }) : null,
    since ? t('cleanerCard.since', { month: t(`cleanerCard.months.${since.month}`), year: since.year }) : null,
  ].filter(Boolean);
  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <IconBadge name="person" tone="solid" />
        <View style={styles.flex}>
          <Text style={styles.label}>{cleaner.name}</Text>
          <View style={styles.ratingRow}>
            <Icon name="star" size={14} color={colors.star} />
            <Text style={styles.sub}>{cleaner.rating.toFixed(1)}</Text>
          </View>
        </View>
        {canCall ? (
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
      {cleaner.verified ? (
        <View style={styles.badge} accessible accessibilityLabel={t('cleanerCard.verifiedHint')}>
          <Icon name="checkCircle" size={16} color={colors.primaryDark} />
          <Text style={styles.badgeText}>{t('cleanerCard.verified')}</Text>
        </View>
      ) : null}
      {facts.length > 0 ? <Text style={styles.sub}>{facts.join(' · ')}</Text> : null}
      {cleaner.about ? <Text style={styles.about}>{cleaner.about}</Text> : null}
    </Card>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  card: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  sub: { fontSize: font.sm, color: colors.textMuted },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    backgroundColor: colors.primarySoft,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  badgeText: { fontSize: font.sm, fontWeight: '600', color: colors.primaryDark },
  about: { fontSize: font.md, lineHeight: 21, color: colors.text },
  callButton: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    borderRadius: TOUCH_TARGET / 2,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));
