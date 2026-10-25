import { ReactNode } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Text } from '@/components/Text';
import { Ararat } from '@/components/Ararat';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { LanguageToggle } from '@/components/LanguageToggle';
import { colors, continuous, font, fonts, radius, spacing, TOUCH_TARGET } from '@/theme';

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
  /** Text buttons under the main button, e.g. "Send again" and "Change number". */
  links?: { label: string; onPress: () => void; disabled?: boolean }[];
  /** Small print right under the main button, e.g. the consent to the terms. */
  footnote?: ReactNode;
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
  links = [],
  footnote,
}: Props) {
  const { t } = useTranslation();
  return (
    <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={process.env.EXPO_OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.topBar}>
            <LanguageToggle />
          </View>

          <View style={styles.hero}>
            <View style={styles.heroText}>
              <Text style={styles.brand}>{t('appName')}</Text>
              <Text style={styles.tagline}>{t('home.subtitle')}</Text>
            </View>
            <Ararat height={72} />
          </View>

          <View style={styles.header}>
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
          {footnote}

          <View style={styles.links}>
            {links.map((link) => (
              <Pressable
                key={link.label}
                accessibilityRole="button"
                accessibilityState={{ disabled: link.disabled }}
                onPress={link.onPress}
                disabled={link.disabled}
                style={styles.link}
              >
                <Text style={[styles.linkText, link.disabled && { color: colors.textMuted }]}>{link.label}</Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, padding: spacing.lg, gap: spacing.lg },
  topBar: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', marginBottom: -spacing.sm },
  hero: { backgroundColor: colors.tuff, borderRadius: radius.xl, overflow: 'hidden', ...continuous },
  heroText: { padding: spacing.xl, paddingBottom: spacing.xs, gap: spacing.sm },
  brand: { fontFamily: fonts.display, fontSize: font.display, lineHeight: 46, color: colors.text, letterSpacing: -0.5 },
  tagline: { fontSize: font.md, lineHeight: 22, color: colors.text, opacity: 0.75 },
  header: { gap: spacing.xs, marginTop: spacing.sm },
  title: { fontSize: font.xl, fontWeight: '600', color: colors.text },
  subtitle: { fontSize: font.md, color: colors.textMuted },
  form: { gap: spacing.md, marginTop: spacing.sm },
  links: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: spacing.sm },
  link: { minHeight: TOUCH_TARGET, justifyContent: 'center', paddingHorizontal: spacing.md },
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
  linkText: { fontSize: font.md, color: colors.primary, fontWeight: '600' },
});
