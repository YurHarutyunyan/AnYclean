import { Href, Link } from 'expo-router';
import { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { LanguageToggle } from '@/components/LanguageToggle';
import { colors, continuous, font, radius, spacing, TOUCH_TARGET } from '@/theme';

type Props = {
  title: string;
  subtitle: string;
  children: ReactNode;
  submitLabel: string;
  onSubmit: () => void;
  loading?: boolean;
  /** Error from the server, shown above the button. */
  error?: string | null;
  /** Small banner under the header, e.g. that test mode is on. */
  notice?: string;
  switchText: string;
  switchLink: string;
  switchHref: Href;
};

/** Shared layout for the login and register screens. */
export function AuthScreen({
  title,
  subtitle,
  children,
  submitLabel,
  onSubmit,
  loading,
  error,
  notice,
  switchText,
  switchLink,
  switchHref,
}: Props) {
  const { t } = useTranslation();
  return (
    <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={process.env.EXPO_OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.topBar}>
            <Text style={styles.brand}>{t('appName')}</Text>
            <LanguageToggle />
          </View>

          <View style={styles.header}>
            <View style={styles.logo}>
              <Icon name="sparkles" size={32} color={colors.onPrimary} />
            </View>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            <Text style={styles.subtitle}>{subtitle}</Text>
          </View>

          {notice ? (
            <View style={styles.notice}>
              <Icon name="info" size={18} color={colors.primaryDark} />
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}

          <View style={styles.form}>{children}</View>

          {error ? (
            <Text style={styles.error} selectable accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          <Button label={submitLabel} onPress={onSubmit} loading={loading} />

          <View style={styles.switchRow}>
            <Text style={styles.switchText}>{switchText}</Text>
            <Link href={switchHref} replace style={styles.switchLink} accessibilityRole="link">
              {switchLink}
            </Link>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, padding: spacing.lg, gap: spacing.lg },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  brand: { fontSize: font.lg, fontWeight: '700', color: colors.primaryDark },
  header: { alignItems: 'center', gap: spacing.sm, marginTop: spacing.xl },
  logo: {
    width: 72,
    height: 72,
    borderRadius: radius.lg,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
    ...continuous,
  },
  title: { fontSize: font.xxl, fontWeight: '800', color: colors.text, textAlign: 'center' },
  subtitle: { fontSize: font.md, color: colors.textMuted, textAlign: 'center' },
  form: { gap: spacing.md, marginTop: spacing.sm },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    ...continuous,
  },
  noticeText: { flex: 1, fontSize: font.sm, color: colors.primaryDark, lineHeight: 18 },
  error: { color: colors.danger, fontSize: font.md, textAlign: 'center' },
  switchText: { fontSize: font.md, color: colors.textMuted },
  switchLink: {
    fontSize: font.md,
    color: colors.primary,
    fontWeight: '700',
    paddingVertical: (TOUCH_TARGET - font.md * 1.3) / 2,
  },
});
