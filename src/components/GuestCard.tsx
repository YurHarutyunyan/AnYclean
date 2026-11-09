// "You are a guest": the card that sends someone who isn't signed in to the sign-in / register screen.
import { router } from 'expo-router';

import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { type IconName } from '@/components/Icon';
import { Text } from '@/components/Text';
import { Card, IconBadge } from '@/components/ui';
import { font, makeStyles, spacing } from '@/theme';

// `icon` and `note` (one more helpful line) are for the empty-state screens (Orders, Profile).
export function GuestCard({ title, hint, icon, note }: { title?: string; hint?: string; icon?: IconName; note?: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Card style={styles.card}>
      {icon ? <IconBadge name={icon} /> : null}
      <Text style={styles.title} accessibilityRole="header">
        {title ?? t('guest.title')}
      </Text>
      <Text style={styles.hint}>{hint ?? t('guest.hint')}</Text>
      {note ? <Text style={styles.hint}>{note}</Text> : null}
      <Button label={t('guest.action')} icon="person" variant="secondary" onPress={() => router.push('/login')} />
    </Card>
  );
}

const useStyles = makeStyles((colors) => ({
  card: { gap: spacing.sm },
  title: { fontSize: font.md, fontWeight: '600', color: colors.text },
  hint: { fontSize: font.md, lineHeight: 21, color: colors.textMuted },
}));
