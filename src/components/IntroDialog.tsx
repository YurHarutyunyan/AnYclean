// The welcome dialog: what Maven is, that every cleaner is verified, and that the price is fixed and shown before booking.
// Shown once per device (when closed it is remembered), on top of the Home tab.
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { Text } from '@/components/Text';
import { IconBadge } from '@/components/ui';
import { loadIntroSeen, saveIntroSeen } from '@/lib/introStorage';
import { useFocusOnOpen } from '@/lib/useFocusOnOpen';
import { colors, continuous, font, radius, shadow, spacing } from '@/theme';

const POINTS: { key: string; icon: IconName }[] = [
  { key: 'verified', icon: 'checkCircle' },
  { key: 'price', icon: 'check' },
  { key: 'pay', icon: 'check' },
];

export function IntroDialog() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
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

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={t('intro.close')} accessibilityRole="button" />
        <View style={styles.card} accessibilityViewIsModal accessibilityRole="alert">
          <IconBadge name="sparkles" tone="solid" />
          <Text ref={titleRef} style={styles.title} accessibilityRole="header">
            {t('intro.title')}
          </Text>
          <Text style={styles.lead}>{t('intro.lead')}</Text>
          {POINTS.map((p) => (
            <View key={p.key} style={styles.point}>
              <Icon name={p.icon} size={20} color={colors.fresh} />
              <Text style={styles.pointText}>{t(`intro.${p.key}`)}</Text>
            </View>
          ))}
          <View style={styles.buttons}>
            <Button label={t('home.cta')} onPress={order} />
            <Button label={t('intro.close')} variant="secondary" onPress={close} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.xl,
    gap: spacing.md,
    boxShadow: shadow.raised,
    ...continuous,
  },
  title: { fontSize: font.xl, fontWeight: '700', color: colors.text },
  lead: { fontSize: font.md, lineHeight: 22, color: colors.textMuted },
  point: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  pointText: { flex: 1, fontSize: font.md, lineHeight: 21, color: colors.text },
  buttons: { gap: spacing.sm, marginTop: spacing.sm },
});
