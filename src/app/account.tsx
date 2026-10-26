// The signed-in client's account: who they are, the legal pages, signing out and deleting the account.
import { Stack } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { ErrorNotice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, IconBadge, Section } from '@/components/ui';
import { type LegalDoc, openLegal } from '@/lib/legal';
import { useAuth } from '@/store/authStore';
import { colors, continuous, font, radius, spacing, TOUCH_TARGET } from '@/theme';

const DOCS: { doc: LegalDoc; icon: IconName }[] = [
  { doc: 'terms', icon: 'receipt' },
  { doc: 'privacy', icon: 'info' },
];

export default function Account() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const signOut = useAuth((s) => s.signOut);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: t('account.title') }} />

      <Card style={styles.profile}>
        <IconBadge name="person" />
        <View style={styles.flex}>
          <Text style={styles.name} numberOfLines={2}>
            {user?.name}
          </Text>
          <Text style={styles.phone} selectable>
            {user?.phone}
          </Text>
        </View>
      </Card>

      <Section title={t('account.documents')}>
        <View style={styles.group}>
          {DOCS.map(({ doc, icon }, i) => (
            <Pressable
              key={doc}
              accessibilityRole="link"
              accessibilityHint={t('account.opensInBrowser')}
              onPress={() => openLegal(doc)}
              style={({ pressed }) => [styles.row, i > 0 && styles.divider, pressed && styles.pressed]}
            >
              <Icon name={icon} size={20} color={colors.textMuted} />
              <Text style={styles.rowText}>{t(`account.${doc}`)}</Text>
              <Icon name="chevronRight" size={20} color={colors.textMuted} />
            </Pressable>
          ))}
        </View>
      </Section>

      <Button label={t('auth.logout')} icon="logout" variant="secondary" onPress={signOut} />

      <DeleteAccount />
    </ScrollView>
  );
}

/** Two taps to delete, without a native dialog (Alert isn't available on web). */
function DeleteAccount() {
  const { t } = useTranslation();
  const deleteAccount = useAuth((s) => s.deleteAccount);
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // On success the guarded routes swap and the sign-in screen appears.
  // On failure the confirmation stays open with the error, so the same button is the retry.
  const remove = async () => {
    setLoading(true);
    setError(null);
    try {
      await deleteAccount();
    } catch (err) {
      setError(err);
      setLoading(false);
    }
  };

  if (!confirming) {
    return (
      <View style={styles.deleteArea}>
        <Pressable accessibilityRole="button" onPress={() => setConfirming(true)} style={styles.deleteLink}>
          <Text style={styles.deleteText}>{t('account.delete')}</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <Card style={styles.confirm}>
      <Text style={styles.confirmTitle} accessibilityRole="header">
        {t('account.deleteTitle')}
      </Text>
      <Text style={styles.confirmText}>{t('account.deleteText')}</Text>
      <ErrorNotice error={error} style={styles.noticeOnTint} />
      <View style={styles.buttons}>
        <Button
          label={t('account.keep')}
          variant="secondary"
          disabled={loading}
          onPress={() => {
            setError(null);
            setConfirming(false);
          }}
        />
        <Button label={t('account.delete')} onPress={remove} loading={loading} style={styles.danger} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl },
  profile: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  name: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  phone: { fontSize: font.md, color: colors.textMuted, marginTop: 2, fontVariant: ['tabular-nums'] },
  group: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: spacing.lg,
    ...continuous,
  },
  row: {
    minHeight: TOUCH_TARGET + spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  rowText: { flex: 1, fontSize: font.md, fontWeight: '500', color: colors.text },
  pressed: { opacity: 0.7 },
  deleteArea: { gap: spacing.xs, marginTop: spacing.md },
  deleteLink: { minHeight: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  deleteText: { color: colors.danger, fontSize: font.md, fontWeight: '600' },
  // The confirmation card is already tinted red, so the error strip inside it sits on white.
  noticeOnTint: { backgroundColor: colors.surface },
  confirm: { gap: spacing.md, borderColor: colors.danger, backgroundColor: colors.dangerSoft, marginTop: spacing.md },
  confirmTitle: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  confirmText: { fontSize: font.md, lineHeight: 21, color: colors.text },
  // Stacked: the labels run long in Armenian and Russian.
  buttons: { gap: spacing.sm },
  danger: { backgroundColor: colors.danger },
});
