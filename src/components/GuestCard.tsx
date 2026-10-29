// "You are a guest": the card that sends someone who isn't signed in to the sign-in / register screen.
import { router } from 'expo-router';
import { StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Text } from '@/components/Text';
import { Card } from '@/components/ui';
import { colors, font, spacing } from '@/theme';

export function GuestCard({ title, hint }: { title?: string; hint?: string }) {
  const { t } = useTranslation();
  return (
    <Card style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        {title ?? t('guest.title')}
      </Text>
      <Text style={styles.hint}>{hint ?? t('guest.hint')}</Text>
      <Button label={t('guest.action')} icon="person" variant="secondary" onPress={() => router.push('/login')} />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  title: { fontSize: font.md, fontWeight: '600', color: colors.text },
  hint: { fontSize: font.md, lineHeight: 21, color: colors.textMuted },
});
