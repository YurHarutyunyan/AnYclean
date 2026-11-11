// The welcome dialog: a few pages to swipe through. The first says what AnYclean is, each next one shows a step of
// ordering (size and price, when and where, a verified cleaner comes, pay after). The last page offers to order.
// Shown once per device (when closed it is remembered), on top of the Home tab.
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { Text } from '@/components/Text';
import { loadIntroSeen, saveIntroSeen } from '@/lib/introStorage';
import { useFocusOnOpen } from '@/lib/useFocusOnOpen';
import { continuous, font, makeStyles, radius, shadow, spacing, useColors } from '@/theme';

/** The order steps, one page each, after the welcome page. */
const STEPS: { key: string; icon: IconName }[] = [
  { key: 'size', icon: 'ruler' },
  { key: 'when', icon: 'calendar' },
  { key: 'cleaner', icon: 'checkCircle' },
  { key: 'pay', icon: 'cash' },
];
const PAGES = STEPS.length + 1;

export function IntroDialog() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [width, setWidth] = useState(0);
  const scroller = useRef<ScrollViewInstance>(null);
  const titleRef = useFocusOnOpen(open);

  useEffect(() => {
    let alive = true;
    loadIntroSeen().then((seen) => {
      if (alive && !seen) setOpen(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const close = () => {
    setOpen(false);
    void saveIntroSeen();
  };
  const order = () => {
    close();
    router.push('/order/new');
  };
  // The page a button tap is sliding to: until the slide gets there, scroll events in between don't change the page.
  const sliding = useRef<number | null>(null);
  const goTo = (i: number) => {
    sliding.current = i;
    // In case a finger interrupts the slide and it never lands exactly on the page.
    setTimeout(() => {
      if (sliding.current === i) sliding.current = null;
    }, 1000);
    setPage(i);
    scroller.current?.scrollTo({ x: i * width, animated: true });
  };
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!width) return;
    const x = e.nativeEvent.contentOffset.x;
    if (sliding.current !== null) {
      if (Math.abs(x - sliding.current * width) < 2) sliding.current = null;
      return;
    }
    const i = Math.round(x / width);
    if (i !== page && i >= 0 && i < PAGES) setPage(i);
  };
  const last = page === PAGES - 1;

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={t('intro.close')} accessibilityRole="button" />
        <View style={styles.card} accessibilityViewIsModal accessibilityRole="alert" onLayout={onLayout}>
          <ScrollView
            ref={scroller}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onScroll={onScroll}
            scrollEventThrottle={32}
          >
            <View style={[styles.page, { width }]}>
              <View style={styles.badge}>
                <Icon name="clean" size={32} color={colors.onPrimary} />
              </View>
              <Text ref={titleRef} style={styles.title} accessibilityRole="header">
                {t('intro.title')}
              </Text>
              <Text style={styles.body}>{t('intro.lead')}</Text>
              <Text style={styles.body}>{t('intro.verified')}</Text>
            </View>
            {STEPS.map((s, i) => (
              <View key={s.key} style={[styles.page, { width }]}>
                <View style={styles.badge}>
                  <Icon name={s.icon} size={32} color={colors.onPrimary} />
                </View>
                <Text style={styles.step}>{t('intro.stepOf', { n: i + 1, total: STEPS.length })}</Text>
                <Text style={styles.title} accessibilityRole="header">
                  {t(`intro.steps.${s.key}.title`)}
                </Text>
                <Text style={styles.body}>{t(`intro.steps.${s.key}.body`)}</Text>
              </View>
            ))}
          </ScrollView>

          <View style={styles.dots}>
            {Array.from({ length: PAGES }, (_, i) => (
              <Pressable
                key={i}
                onPress={() => goTo(i)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('intro.page', { n: i + 1, total: PAGES })}
                accessibilityState={{ selected: i === page }}
              >
                <View style={[styles.dot, i === page && styles.dotOn]} />
              </Pressable>
            ))}
          </View>

          <View style={styles.buttons}>
            {last ? (
              <>
                <Button label={t('home.cta')} onPress={order} />
                <Button label={t('intro.close')} variant="secondary" onPress={close} />
              </>
            ) : (
              <>
                <Button label={t('intro.next')} onPress={() => goTo(page + 1)} />
                <Button label={t('intro.skip')} variant="secondary" onPress={close} />
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((colors) => ({
  backdrop: { flex: 1, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingVertical: spacing.xl,
    gap: spacing.md,
    boxShadow: shadow.raised,
    overflow: 'hidden',
    ...continuous,
  },
  page: { paddingHorizontal: spacing.xl, gap: spacing.sm, alignItems: 'center' },
  badge: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  step: { fontSize: font.sm, fontWeight: '600', color: colors.primaryDark, textTransform: 'uppercase', letterSpacing: 0.5 },
  title: { fontSize: font.xl, fontWeight: '700', color: colors.text, textAlign: 'center' },
  body: { fontSize: font.md, lineHeight: 22, color: colors.textMuted, textAlign: 'center' },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.border },
  dotOn: { width: 20, backgroundColor: colors.primary },
  buttons: { gap: spacing.sm, paddingHorizontal: spacing.xl },
}));
