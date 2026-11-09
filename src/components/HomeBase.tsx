// Where a cleaner starts from: her home pin, chosen on the map. Automatic offers go to the nearest free cleaner.
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { CleanerHome } from '@shared/types';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { IconBadge, Section } from '@/components/ui';
import { continuous, font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

export function HomeBase({ home, error }: { home: CleanerHome | null; error?: string }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Section title={t('cleaner.homeTitle')} hint={t('cleaner.homeHint')}>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push({ pathname: '/order/map', params: { target: 'home' } })}
        style={({ pressed }) => [styles.row, home && styles.rowSet, !!error && styles.rowError, pressed && styles.pressed]}
      >
        <IconBadge name="home" tone={home ? 'solid' : 'soft'} />
        <View style={styles.flex}>
          <Text style={styles.label}>{home ? home.address || t('cleaner.homePinned') : t('cleaner.homeSet')}</Text>
          {home ? <Text style={styles.sub}>{t('cleaner.homeChange')}</Text> : null}
        </View>
        <Icon name="chevronRight" color={home ? colors.textMuted : colors.primary} />
      </Pressable>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Section>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: TOUCH_TARGET + spacing.md,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    ...continuous,
  },
  rowSet: { borderStyle: 'solid', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  rowError: { borderColor: colors.danger },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  sub: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  error: { fontSize: font.sm, color: colors.danger },
}));
