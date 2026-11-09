// Shown on launch when the saved session can't be checked because the server can't be reached. The session is
// kept (signing in again isn't needed); the app keeps retrying in the background and "Try again" does it now.
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { continuous, font, fonts, makeStyles, MAX_CONTENT_WIDTH, radius, spacing, useColors } from '@/theme';

export function OfflineScreen({ onRetry }: { onRetry: () => Promise<void> }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <SafeAreaView style={styles.outer}>
      <View style={styles.card} accessibilityRole="alert">
        <View style={styles.icon}>
          <Icon name="warning" size={28} color={colors.danger} />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          {t('offline.title')}
        </Text>
        <Text style={styles.text}>{t('offline.text')}</Text>
        <Button label={t('offline.retry')} icon="refresh" onPress={onRetry} style={styles.button} />
      </View>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((colors) => ({
  outer: {
    flex: 1,
    width: '100%',
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  card: {
    width: '100%',
    maxWidth: MAX_CONTENT_WIDTH,
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...continuous,
  },
  icon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontFamily: fonts.display, fontSize: font.xl, color: colors.text, textAlign: 'center' },
  text: { fontSize: font.md, lineHeight: 22, color: colors.textMuted, textAlign: 'center' },
  button: { alignSelf: 'stretch', marginTop: spacing.sm },
}));
