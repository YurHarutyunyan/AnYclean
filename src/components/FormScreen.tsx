import { Stack } from 'expo-router';
import { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { colors, font, shadow, spacing } from '@/theme';

type Props = {
  title: string;
  children: ReactNode;
  submitLabel: string;
  onSubmit: () => void;
  submitDisabled?: boolean;
  submitLoading?: boolean;
  /** Shown above the button, e.g. why it is disabled. */
  hint?: string;
  footerExtra?: ReactNode;
};

/** Scrollable form with a sticky footer button. */
export function FormScreen({
  title,
  children,
  submitLabel,
  onSubmit,
  submitDisabled,
  submitLoading,
  hint,
  footerExtra,
}: Props) {
  return (
    <KeyboardAvoidingView style={styles.flex} behavior={process.env.EXPO_OS === 'ios' ? 'padding' : undefined}>
      {/* The screen name lives in the native navigation bar. */}
      <Stack.Screen options={{ title }} />
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      <SafeAreaView edges={['bottom']} style={styles.footer}>
        {footerExtra}
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
        <Button label={submitLabel} onPress={onSubmit} disabled={submitDisabled} loading={submitLoading} />
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xxl + spacing.lg, gap: spacing.xxl },
  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    backgroundColor: colors.surface,
    boxShadow: shadow.raised,
    gap: spacing.sm,
  },
  hint: { color: colors.textMuted, fontSize: font.sm, textAlign: 'center' },
});
