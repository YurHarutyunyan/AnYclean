// Small presentational building blocks shared by the screens.
import { ReactNode, Ref, useState } from 'react';
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Pressable,
  StyleProp,
  StyleSheet,
  type TextInputInstance,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { Icon, IconName } from '@/components/Icon';
import { Text, TextInput } from '@/components/Text';
import { selectionFeedback } from '@/lib/haptics';
import { continuous, font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: string }) {
  const styles = useStyles();
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {children}
      </Text>
      {hint ? <Text style={styles.sectionHint}>{hint}</Text> : null}
    </View>
  );
}

/** A titled group of form controls. Sections are spaced apart by the screen; controls inside sit closer. */
export function Section({
  title,
  hint,
  children,
  style,
  onLayout,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Where the section sits, e.g. so a form can scroll to it. */
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const styles = useStyles();
  return (
    <View style={[styles.section, style]} onLayout={onLayout}>
      <SectionTitle hint={hint}>{title}</SectionTitle>
      {children}
    </View>
  );
}

/** Rounded square holding an icon, used at the start of list rows. */
export function IconBadge({ name, tone = 'soft' }: { name: IconName; tone?: 'soft' | 'solid' }) {
  const colors = useColors();
  const styles = useStyles();
  const solid = tone === 'solid';
  return (
    <View style={[styles.badge, solid && { backgroundColor: colors.primary }]}>
      <Icon name={name} size={20} color={solid ? colors.onPrimary : colors.primaryDark} />
    </View>
  );
}

export function Chip({
  label,
  sublabel,
  caption,
  selected,
  disabled,
  onPress,
  accessibilityLabel,
  style,
}: {
  label: string;
  /** Small text above the label, e.g. the weekday above a date. */
  sublabel?: string;
  /** Small text below the label, e.g. a price. */
  caption?: string;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled }}
      onPress={() => {
        selectionFeedback();
        onPress();
      }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.chip,
        selected && styles.chipSelected,
        disabled && styles.chipDisabled,
        pressed && !selected && styles.chipPressed,
        style,
      ]}
    >
      {sublabel ? <Text style={[styles.chipSub, selected && styles.chipTextSelected]}>{sublabel}</Text> : null}
      <Text
        style={[styles.chipLabel, selected && styles.chipTextSelected, disabled && styles.chipTextDisabled]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {caption ? (
        <Text style={[styles.chipCaption, selected && styles.chipTextSelected]} numberOfLines={1} adjustsFontSizeToFit>
          {caption}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function Stepper({
  value,
  min = 0,
  max,
  onChange,
  label,
  format = String,
}: {
  value: number;
  min?: number;
  max: number;
  onChange: (v: number) => void;
  /** What is being counted, for screen readers. */
  label: string;
  /** How the value is shown, e.g. "3 h". */
  format?: (v: number) => string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const change = (v: number) => {
    selectionFeedback();
    onChange(v);
  };
  return (
    <View style={styles.stepper} accessibilityLabel={`${label}: ${format(value)}`}>
      <StepperButton
        icon="minus"
        label={t('a11y.decrease', { item: label })}
        disabled={value <= min}
        onPress={() => change(value - 1)}
      />
      <Text style={[styles.stepperValue, value === 0 && { color: colors.textMuted }]}>{format(value)}</Text>
      <StepperButton
        icon="plus"
        label={t('a11y.increase', { item: label })}
        disabled={value >= max}
        onPress={() => change(value + 1)}
      />
    </View>
  );
}

function StepperButton({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: IconName;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      style={({ pressed }) => [styles.stepperBtn, disabled && styles.chipDisabled, pressed && styles.chipPressed]}
    >
      <Icon name={icon} size={18} color={colors.primaryDark} />
    </Pressable>
  );
}

type FieldProps = TextInputProps & {
  label: string;
  error?: string;
  hint?: string;
  ref?: Ref<TextInputInstance>;
  inputStyle?: TextInputProps['style'];
};

export function Field({ label, error, hint, ref, inputStyle, ...input }: FieldProps) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        ref={ref}
        placeholderTextColor={colors.disabled}
        accessibilityLabel={label}
        // Read with the field, so a screen reader user hears what is wrong (or the rule) where they are typing.
        accessibilityHint={error ?? hint}
        {...input}
        style={[styles.input, input.multiline && styles.inputMultiline, error ? styles.inputError : null, inputStyle]}
      />
      {error ? (
        <Text style={styles.error} selectable accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : hint ? (
        <Text style={styles.sectionHint}>{hint}</Text>
      ) : null}
    </View>
  );
}

type CodeInputProps = Omit<TextInputProps, 'value' | 'onChangeText'> & {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  length: number;
  /** Outlines the boxes in red, e.g. after a wrong code. */
  invalid?: boolean;
  /** The full code is being checked: the boxes dim, a spinner says so and typing is paused. */
  checking?: boolean;
  ref?: Ref<TextInputInstance>;
};

/**
 * One box per digit, so the code reads like the one in the message.
 * A single real input lies over the boxes, which keeps paste, SMS autofill and the keyboard working as usual.
 */
export function CodeInput({ label, value, onChangeText, length, invalid, checking, ref, ...input }: CodeInputProps) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  const half = Math.ceil(length / 2);
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.codeRow}>
        {Array.from({ length }, (_, i) => {
          const current =
            !checking && focused && (i === value.length || (i === length - 1 && value.length === length));
          return (
            <View
              key={i}
              style={[
                styles.codeBox,
                i === half && styles.codeBoxGap,
                !!value[i] && styles.codeBoxFilled,
                current && styles.codeBoxCurrent,
                invalid && !checking && styles.inputError,
                checking && styles.codeBoxChecking,
              ]}
            >
              <Text style={[styles.codeDigit, checking && styles.codeDigitChecking]}>{value[i] ?? ''}</Text>
            </View>
          );
        })}
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          accessibilityState={{ busy: checking }}
          {...input}
          editable={!checking && input.editable !== false}
          value={value}
          // No maxLength: a pasted "123 456" or "123-456" is longer than the code; onChangeText keeps the digits.
          onChangeText={onChangeText}
          caretHidden
          selectionColor="transparent"
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={styles.codeInput}
        />
      </View>
      {/* Always rendered, so the layout doesn't jump when checking starts. */}
      <View style={styles.codeStatus} accessibilityLiveRegion="polite">
        {checking ? (
          <>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.codeStatusText}>{t('auth.checking')}</Text>
          </>
        ) : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  section: { gap: spacing.md },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.lg,
    ...continuous,
  },
  sectionTitle: { fontSize: font.lg, fontWeight: '600', color: colors.text, letterSpacing: -0.2 },
  sectionHint: { fontSize: font.sm, color: colors.textMuted, lineHeight: 18 },
  badge: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    ...continuous,
  },
  chip: {
    minHeight: TOUCH_TARGET,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...continuous,
  },
  chipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipDisabled: { opacity: 0.4 },
  chipPressed: { backgroundColor: colors.primarySoft },
  chipLabel: { fontSize: font.md, color: colors.text, fontWeight: '600', fontVariant: ['tabular-nums'] },
  chipSub: { fontSize: font.xs, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  // A price or a time range under the label: big enough to read at a glance, smaller than the label.
  chipCaption: { fontSize: font.sm, fontWeight: '500', color: colors.text, opacity: 0.75, fontVariant: ['tabular-nums'] },
  chipTextSelected: { color: colors.onPrimary },
  chipTextDisabled: { textDecorationLine: 'line-through' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  stepperBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperValue: {
    minWidth: 28,
    textAlign: 'center',
    fontSize: font.lg,
    fontWeight: '600',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  fieldLabel: { fontSize: font.sm, color: colors.textMuted, fontWeight: '500' },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    fontSize: font.md,
    color: colors.text,
    backgroundColor: colors.surface,
    ...continuous,
  },
  inputMultiline: { minHeight: 88, paddingTop: spacing.md, textAlignVertical: 'top' },
  inputError: { borderColor: colors.danger },
  codeRow: { flexDirection: 'row', gap: spacing.sm },
  codeBox: {
    flex: 1,
    height: 60,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...continuous,
  },
  // The code is split in two halves (482 913), like most people read it.
  codeBoxGap: { marginLeft: spacing.md },
  codeBoxFilled: { borderColor: colors.primarySoft, backgroundColor: colors.primarySoft },
  codeBoxCurrent: { borderColor: colors.primary, borderWidth: 2, backgroundColor: colors.surface },
  codeBoxChecking: { borderColor: colors.primarySoft, backgroundColor: colors.primarySoft, opacity: 0.6 },
  codeDigitChecking: { color: colors.primaryDark },
  codeStatus: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, minHeight: 20 },
  codeStatusText: { fontSize: font.sm, color: colors.primaryDark, fontWeight: '500' },
  codeDigit: { fontSize: font.xl + 4, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
  // Nearly invisible rather than hidden, so the input still takes taps, focus and autofill.
  codeInput: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0.02,
    fontSize: 1,
    color: 'transparent',
  },
  error: { color: colors.danger, fontSize: font.sm },
}));
