// A thin strip at the top of the signed-in app while the server can't be reached: the app opened from the cached
// user and keeps retrying in the background (see authStore.checkSession). It disappears by itself once it connects.
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { font, makeStyles, spacing, useColors } from '@/theme';

export function OfflineBanner() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { top } = useSafeAreaInsets();
  return (
    <View
      style={[styles.bar, { paddingTop: top + spacing.xs }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <Icon name="offline" size={16} color={colors.amber} />
      <Text style={styles.text}>{t('offline.banner')}</Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  bar: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
    backgroundColor: colors.amberSoft,
  },
  text: { fontSize: font.sm, color: colors.amber, flexShrink: 1, textAlign: 'center' },
}));
