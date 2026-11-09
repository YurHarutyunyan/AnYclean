import { Stack } from 'expo-router';
import { type ReactNode, type Ref } from 'react';
import { KeyboardAvoidingView, ScrollView, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { ErrorNotice } from '@/components/states';
import { font, makeStyles, shadow, spacing } from '@/theme';

type Props = {
  title: string;
  children: ReactNode;
  submitLabel: string;
  onSubmit: () => void | Promise<unknown>;
  submitDisabled?: boolean;
  /** Tapped while disabled, e.g. to scroll to what is missing. */
  onDisabledSubmit?: () => void;
  /** The form's scroll view, to scroll it from outside. */
  scrollRef?: Ref<ScrollViewInstance>;
  submitLoading?: boolean;
  /** Shown above the button, e.g. why it is disabled. */
  hint?: string;
  /** A failed submit, shown right above the button (pressing it again is the retry). */
  error?: unknown;
  footerExtra?: ReactNode;
};

/** Scrollable form with a sticky footer button. */
export function FormScreen({
  title,
  children,
  submitLabel,
  onSubmit,
  submitDisabled,
  onDisabledSubmit,
  scrollRef,
  submitLoading,
  hint,
  error,
  footerExtra,
}: Props) {
  const styles = useStyles();
  return (
    <KeyboardAvoidingView style={styles.flex} behavior={process.env.EXPO_OS === 'ios' ? 'padding' : undefined}>
      {/* The screen name lives in the native navigation bar. */}
      <Stack.Screen options={{ title }} />
      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      <SafeAreaView edges={['bottom']} style={styles.footer}>
        {footerExtra}
        {error ? <ErrorNotice error={error} /> : hint ? <Text style={styles.hint}>{hint}</Text> : null}
        <Button
          label={submitLabel}
          onPress={onSubmit}
          disabled={submitDisabled}
          onDisabledPress={onDisabledSubmit}
          loading={submitLoading}
        />
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) => ({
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
}));
