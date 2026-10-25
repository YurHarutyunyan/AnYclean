// Small presentational building blocks shared by the screens.
import { ReactNode, Ref, useState } from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  type TextInput as RNTextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { Icon, IconName } from '@/components/Icon';
import { Text, TextInput } from '@/components/Text';
import { selectionFeedback } from '@/lib/haptics';
import { colors, continuous, font, radius, spacing, TOUCH_TARGET } from '@/theme';

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {children}
      </Text>
      {hint ? <Text style={styles.sectionHint}>{hint}</Text> : null}
    </View>
  );
}

/** Rounded square holding an icon, used at the start of list rows. */
export function IconBadge({ name, tone = 'soft' }: { name: IconName; tone?: 'soft' | 'solid' }) {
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
}) {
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
      ]}
    >
      {sublabel ? <Text style={[styles.chipSub, selected && styles.chipTextSelected]}>{sublabel}</Text> : null}
      <Text style={[styles.chipLabel, selected && styles.chipTextSelected, disabled && styles.chipTextDisabled]}>
        {label}
      </Text>
      {caption ? <Text style={[styles.chipSub, selected && styles.chipTextSelected]}>{caption}</Text> : null}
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

type FieldProps = TextInputProps & { label: string; error?: string; hint?: string; ref?: Ref<RNTextInput> };

export function Field({ label, error, hint, ref, ...input }: FieldProps) {
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        ref={ref}
        placeholderTextColor={colors.disabled}
        accessibilityLabel={label}
        {...input}
        style={[styles.input, input.multiline && styles.inputMultiline, error ? styles.inputError : null]}
      />
      {error ? (
        <Text style={styles.error} selectable>
          {error}
        </Text>
      ) : hint ? (
        <Text style={styles.sectionHint}>{hint}</Text>
      ) : null}
    </View>
  );
}

/** Password input with a show/hide toggle. */
export function PasswordField({ label, error, ref, ...input }: Omit<FieldProps, 'secureTextEntry'>) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View>
        <TextInput
          ref={ref}
          placeholderTextColor={colors.disabled}
          accessibilityLabel={label}
          autoCapitalize="none"
          autoCorrect={false}
          {...input}
          secureTextEntry={!visible}
          style={[styles.input, { paddingRight: TOUCH_TARGET + spacing.sm }, error ? styles.inputError : null]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={visible ? t('a11y.hidePassword') : t('a11y.showPassword')}
          onPress={() => setVisible((v) => !v)}
          style={styles.eye}
        >
          <Icon name={visible ? 'eyeOff' : 'eye'} size={20} color={colors.textMuted} />
        </Pressable>
      </View>
      {error ? (
        <Text style={styles.error} selectable>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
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
  chipSub: { fontSize: 11, color: colors.textMuted, fontVariant: ['tabular-nums'] },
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
  error: { color: colors.danger, fontSize: font.sm },
  eye: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: TOUCH_TARGET + spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
