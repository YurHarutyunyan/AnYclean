import { useRef } from 'react';
import { ActivityIndicator, Pressable, StyleProp, View, ViewStyle } from 'react-native';

import { Text } from '@/components/Text';
import { Icon, IconName } from '@/components/Icon';
import { continuous, makeStyles, radius, spacing, useColors } from '@/theme';

type Props = {
  label: string;
  /** May return a promise: further presses are ignored until it settles, so a double tap can't submit twice. */
  onPress: () => void | Promise<unknown>;
  variant?: 'primary' | 'secondary';
  icon?: IconName;
  disabled?: boolean;
  /** Called when the disabled button is tapped anyway, e.g. to show what is still missing. */
  onDisabledPress?: () => void;
  loading?: boolean;
  /** What a screen reader says, when the visible label alone is ambiguous (e.g. "Take" next to three photos). */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

export function Button({
  label,
  onPress,
  variant = 'primary',
  icon,
  disabled,
  onDisabledPress,
  loading,
  accessibilityLabel,
  style,
}: Props) {
  const colors = useColors();
  const styles = useStyles();
  const primary = variant === 'primary';
  const inactive = disabled || loading;
  const fg = inactive ? colors.text : primary ? colors.onPrimary : colors.primaryDark;
  const busy = useRef(false);
  const press = () => {
    if (disabled) return onDisabledPress?.();
    if (busy.current) return;
    const result = onPress();
    if (result instanceof Promise) {
      busy.current = true;
      result.catch(() => {}).finally(() => (busy.current = false));
    }
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: inactive, busy: loading }}
      onPress={press}
      // A disabled button with onDisabledPress still takes taps (they go there instead); a loading one never does.
      // Left undefined rather than false then, so Pressable keeps accessibilityState.disabled: it still reads as dimmed.
      disabled={loading || (disabled && !onDisabledPress) || undefined}
      style={({ pressed }) => [
        styles.base,
        primary ? styles.primary : styles.secondary,
        inactive && (primary ? styles.primaryDisabled : styles.secondaryDisabled),
        pressed && (primary && !inactive ? styles.primaryPressed : styles.pressed),
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={styles.content}>
          {icon ? <Icon name={icon} size={18} color={fg} /> : null}
          <Text style={[styles.label, { color: fg }]} numberOfLines={2}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  base: {
    minHeight: 52,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
    ...continuous,
  },
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, flexShrink: 1 },
  primary: { backgroundColor: colors.primary },
  /** Hover / pressed state of the main button. */
  primaryPressed: { backgroundColor: colors.primaryDark },
  primaryDisabled: { backgroundColor: colors.disabledFill },
  secondary: { backgroundColor: colors.primarySoft },
  secondaryDisabled: { backgroundColor: colors.border },
  pressed: { opacity: 0.8 },
  // Long Russian and Armenian labels wrap onto a second line instead of being cut.
  label: { fontSize: 16, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
}));
