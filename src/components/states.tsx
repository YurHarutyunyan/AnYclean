// Shared loading and error states: placeholders while a list loads, an error block with "Try again",
// and a small notice for errors next to a button or over content that is still shown.
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { Text } from '@/components/Text';
import { errorMessage, isOffline } from '@/lib/errorMessage';
import { continuous, font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

/** Gently pulses its children while something loads; holds still when the system asks for reduced motion. */
function Pulse({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const { t } = useTranslation();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduce) => {
        if (reduce || cancelled) return;
        loop = Animated.loop(
          Animated.sequence([
            Animated.timing(opacity, { toValue: 0.45, duration: 700, useNativeDriver: true }),
            Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
          ]),
        );
        loop.start();
      });
    return () => {
      cancelled = true;
      loop?.stop();
    };
  }, [opacity]);
  return (
    <Animated.View
      style={[style, { opacity }]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t('common.loading')}
      accessibilityState={{ busy: true }}
    >
      {children}
    </Animated.View>
  );
}

/** A grey bar standing in for a line of text. */
export function SkeletonLine({ width = '100%', height = 12 }: { width?: number | `${number}%`; height?: number }) {
  const styles = useStyles();
  return <View style={[styles.line, { width, height, borderRadius: height / 2 }]} />;
}

/** Placeholder rows shaped like the order list, shown on the first load. */
export function ListSkeleton({ rows = 2, style }: { rows?: number; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  return (
    <Pulse style={[styles.group, style]}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={[styles.row, i > 0 && styles.divider]}>
          <View style={styles.dot} />
          <View style={styles.rowText}>
            <SkeletonLine width="55%" height={14} />
            <SkeletonLine width="80%" />
          </View>
        </View>
      ))}
    </Pulse>
  );
}

/** Placeholder for a whole detail screen: a hero and two cards. */
export function DetailSkeleton() {
  const styles = useStyles();
  return (
    <Pulse style={styles.detail}>
      <View style={styles.heroBlock}>
        <View style={styles.heroDot} />
        <SkeletonLine width="60%" height={20} />
        <SkeletonLine width="80%" />
      </View>
      {[0, 1].map((i) => (
        <View key={i} style={styles.card}>
          <SkeletonLine width="35%" height={16} />
          <SkeletonLine width="90%" />
          <SkeletonLine width="70%" />
        </View>
      ))}
    </Pulse>
  );
}

/**
 * Takes the place of content that couldn't load: what happened, and a way to try again.
 * A request that never reached the server reads as "No connection".
 */
export function ErrorState({
  error,
  onRetry,
  retrying,
  style,
}: {
  error: unknown;
  onRetry?: () => void | Promise<unknown>;
  retrying?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const offline = isOffline(error);
  return (
    <View style={[styles.block, style]} accessibilityRole="alert" accessibilityLiveRegion="assertive">
      <View style={[styles.blockIcon, offline && styles.blockIconOffline]}>
        <Icon name={offline ? 'offline' : 'warning'} size={24} color={offline ? colors.primaryDark : colors.danger} />
      </View>
      <Text style={styles.blockTitle} accessibilityRole="header">
        {offline ? t('states.offlineTitle') : t('states.errorTitle')}
      </Text>
      <Text style={styles.blockText}>{errorMessage(t, error)}</Text>
      {onRetry ? (
        <Button
          label={t('common.retry')}
          icon="refresh"
          variant="secondary"
          onPress={onRetry}
          loading={retrying}
          style={styles.blockButton}
        />
      ) : null}
    </View>
  );
}

type NoticeProps = {
  text: string;
  /** `danger` for a failed action, `quiet` for a problem the app is already handling (e.g. retrying). */
  tone?: 'danger' | 'quiet';
  icon?: IconName;
  action?: { label: string; onPress: () => void; loading?: boolean };
  style?: StyleProp<ViewStyle>;
};

/** A one-line strip for errors next to a button, or over content that stays on screen. */
export function Notice({ text, tone = 'danger', icon, action, style }: NoticeProps) {
  const colors = useColors();
  const styles = useStyles();
  const danger = tone === 'danger';
  const fg = danger ? colors.dangerDark : colors.primaryDark;
  return (
    <View
      style={[styles.notice, !danger && styles.noticeQuiet, style]}
      accessibilityRole="alert"
      accessibilityLiveRegion={danger ? 'assertive' : 'polite'}
    >
      <Icon name={icon ?? (danger ? 'warning' : 'info')} size={18} color={fg} />
      <Text style={[styles.noticeText, { color: fg }]} selectable>
        {text}
      </Text>
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: action.loading, disabled: action.loading }}
          disabled={action.loading}
          onPress={action.onPress}
          hitSlop={spacing.xs}
          style={({ pressed }) => [styles.noticeAction, pressed && styles.pressed]}
        >
          <Text style={[styles.noticeActionText, { color: fg }, action.loading && styles.pressed]}>
            {action.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A failed request shown as a Notice, with the offline icon when the server couldn't be reached. */
export function ErrorNotice({
  error,
  onRetry,
  retrying,
  style,
}: {
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <Notice
      text={errorMessage(t, error)}
      icon={isOffline(error) ? 'offline' : 'warning'}
      action={onRetry ? { label: t('common.retry'), onPress: onRetry, loading: retrying } : undefined}
      style={style}
    />
  );
}

const useStyles = makeStyles((colors) => ({
  pressed: { opacity: 0.6 },
  line: { backgroundColor: colors.border },
  group: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: spacing.lg,
    ...continuous,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  dot: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.border },
  rowText: { flex: 1, gap: spacing.sm },
  detail: { gap: spacing.lg },
  heroBlock: {
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    ...continuous,
  },
  heroDot: { width: 60, height: 60, borderRadius: 30, backgroundColor: colors.border },
  card: {
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...continuous,
  },
  block: {
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.xl,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...continuous,
  },
  blockIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  blockIconOffline: { backgroundColor: colors.primarySoft },
  blockTitle: { fontSize: font.lg, fontWeight: '600', color: colors.text, textAlign: 'center' },
  blockText: { fontSize: font.md, lineHeight: 21, color: colors.textMuted, textAlign: 'center' },
  blockButton: { alignSelf: 'stretch', marginTop: spacing.sm },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    minHeight: TOUCH_TARGET,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
    ...continuous,
  },
  noticeQuiet: { backgroundColor: colors.primarySoft },
  noticeText: { flex: 1, fontSize: font.sm, lineHeight: 18 },
  noticeAction: { minHeight: TOUCH_TARGET, justifyContent: 'center', paddingHorizontal: spacing.sm },
  noticeActionText: { fontSize: font.sm, fontWeight: '600', textDecorationLine: 'underline' },
}));
