// "No worker found near you": shown once per order when nobody free was found nearby and a worker from the reserve
// is being sent. Mount it only while the order is searching with fromReserve; closing it remembers the order id.
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Text } from '@/components/Text';
import { IconBadge } from '@/components/ui';
import { loadNoWorkerSeen, saveNoWorkerSeen } from '@/lib/noWorkerStorage';
import { useFocusOnOpen } from '@/lib/useFocusOnOpen';
import { continuous, font, makeStyles, radius, shadow, spacing } from '@/theme';

export function NoWorkerDialog({ orderId }: { orderId: number }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const titleRef = useFocusOnOpen(open);

  useEffect(() => {
    let alive = true;
    loadNoWorkerSeen(orderId).then((seen) => {
      if (alive && !seen) setOpen(true);
    });
    return () => {
      alive = false;
    };
  }, [orderId]);

  const close = () => {
    setOpen(false);
    void saveNoWorkerSeen(orderId);
  };

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={t('noWorker.ok')} accessibilityRole="button" />
        <View style={styles.card} accessibilityViewIsModal accessibilityRole="alert">
          <IconBadge name="clean" tone="solid" />
          <Text ref={titleRef} style={styles.title} accessibilityRole="header">
            {t('noWorker.title')}
          </Text>
          <Text style={styles.text}>{t('noWorker.text')}</Text>
          <View style={styles.buttons}>
            <Button label={t('noWorker.ok')} onPress={close} />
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
    padding: spacing.xl,
    gap: spacing.md,
    boxShadow: shadow.raised,
    ...continuous,
  },
  title: { fontSize: font.xl, fontWeight: '700', color: colors.text },
  text: { fontSize: font.md, lineHeight: 22, color: colors.textMuted },
  buttons: { marginTop: spacing.sm },
}));
