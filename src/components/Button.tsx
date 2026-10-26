import { useRef } from 'react';
import { ActivityIndicator, Pressable, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';

import { Text } from '@/components/Text';
import { Icon, IconName } from '@/components/Icon';
import { colors, continuous, radius, spacing } from '@/theme';

type Props = {
  label: string;
  /** May return a promise: further presses are ignored until it settles, so a double tap can't submit twice. */
  onPress: () => void | Promise<unknown>;
  variant?: 'primary' | 'secondary';
  icon?: IconName;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Button({ label, onPress, variant = 'primary', icon, disabled, loading, style }: Props) {
  const primary = variant === 'primary';
  const inactive = disabled || loading;
  const fg = primary ? colors.onPrimary : colors.primaryDark;
  const busy = useRef(false);
  const press = () => {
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
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy: loading }}
      onPress={press}
      disabled={inactive}
      style={({ pressed }) => [
        styles.base,
        primary ? styles.primary : styles.secondary,
        inactive && (primary ? styles.primaryDisabled : styles.secondaryDisabled),
        pressed && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={styles.content}>
          {icon ? <Icon name={icon} size={18} color={fg} /> : null}
          <Text style={[styles.label, { color: fg }]} numberOfLines={1}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 52,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
    ...continuous,
  },
  content: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  primary: { backgroundColor: colors.primary },
  primaryDisabled: { backgroundColor: colors.disabled },
  secondary: { backgroundColor: colors.primarySoft },
  secondaryDisabled: { opacity: 0.5 },
  pressed: { opacity: 0.8 },
  label: { fontSize: 16, fontWeight: '600' },
});
