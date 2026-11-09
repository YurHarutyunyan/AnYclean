// Shown by the root layout's ErrorBoundary when a screen fails to render: a calm explanation and "Restart",
// which re-renders the app and goes back to the start screen. The error is reported (scrubbed) if tracking is on.
import { router } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { captureError } from '@/lib/errorTracking';
import { continuous, font, fonts, makeStyles, MAX_CONTENT_WIDTH, radius, spacing, useColors } from '@/theme';

export function CrashScreen({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();

  useEffect(() => {
    captureError(error);
  }, [error]);

  const restart = async () => {
    await retry();
    // Back to the start: the screen that failed may fail again. Signed-out users land on the sign-in screen.
    try {
      router.replace('/');
    } catch {
      // The navigator isn't back yet; the app is already re-rendered, which is enough.
    }
  };

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.outer}>
        <View style={styles.card} accessibilityRole="alert">
          <View style={styles.icon}>
            <Icon name="warning" size={28} color={colors.danger} />
          </View>
          <Text style={styles.title} accessibilityRole="header">
            {t('crash.title')}
          </Text>
          <Text style={styles.text}>{t('crash.text')}</Text>
          <Button label={t('crash.restart')} icon="refresh" onPress={restart} style={styles.button} />
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const useStyles = makeStyles((colors) => ({
  outer: {
    flex: 1,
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
