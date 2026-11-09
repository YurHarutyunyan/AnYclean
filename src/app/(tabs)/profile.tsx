// The signed-in client's profile tab: who they are, their password, work as a cleaner, the legal pages, help, signing out and deleting the account.
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, type TextInputInstance, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { GuestCard } from '@/components/GuestCard';
import { Icon, type IconName } from '@/components/Icon';
import { CardSection } from '@/components/CardSection';
import { ErrorNotice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Field, IconBadge, Section } from '@/components/ui';
import { type LegalDoc, openLegal, openSupport } from '@/lib/legal';
import { isValidEmail, MIN_PASSWORD_LENGTH, normalizeUsername } from '@shared/validation';
import { useAuth } from '@/store/authStore';
import { continuous, font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

const DOCS: { doc: LegalDoc; icon: IconName }[] = [
  { doc: 'terms', icon: 'receipt' },
  { doc: 'privacy', icon: 'info' },
];

export default function Profile() {
  const user = useAuth((s) => s.user);
  return user ? <Account /> : <GuestProfile />;
}

/** A guest: the sign-in card, then help and the legal pages (no account actions). */
function GuestProfile() {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <GuestCard icon="person" note={t('guest.profileNote')} />
      <HelpSections />
    </ScrollView>
  );
}

function Account() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const signOut = useAuth((s) => s.signOut);
  // Signed out, the app lands on Home as a guest.
  const logout = async () => {
    await signOut();
    router.navigate('/');
  };

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>

      <Card style={styles.profile}>
        <IconBadge name="person" />
        <View style={styles.flex}>
          <Text style={styles.name} numberOfLines={2}>
            {user?.name}
          </Text>
          <Text style={styles.phone} selectable>
            {user?.phone ?? user?.username}
          </Text>
        </View>
      </Card>

      <PasswordSection />

      <CardSection />

      <Section title={t('account.work')}>
        <View style={styles.group}>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/cleaner')}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <Icon name="clean" size={20} color={colors.textMuted} />
            <View style={styles.flex}>
              <Text style={styles.rowText}>{t('account.workAsCleaner')}</Text>
              <Text style={styles.rowHint}>{t('account.workHint')}</Text>
            </View>
            <Icon name="chevronRight" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      </Section>

      <HelpSections />

      <Button label={t('auth.logout')} icon="logout" variant="secondary" onPress={logout} />

      <DeleteAccount />
    </ScrollView>
  );
}

/** The legal pages and the way to reach support. */
function HelpSections() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <>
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

      <Section title={t('account.help')}>
        <View style={styles.group}>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={t('account.helpContact')}
            accessibilityHint={t('account.opensInBrowser')}
            onPress={openSupport}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <Icon name="phone" size={20} color={colors.textMuted} />
            <Text style={styles.rowText}>{t('account.helpContact')}</Text>
            <Icon name="chevronRight" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      </Section>
    </>
  );
}

/**
 * Sets or changes the email and password for signing in without a Telegram code (the email is also where a
 * forgotten password is reset). Opens in place, like the delete card.
 */
function PasswordSection() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const hasPassword = useAuth((s) => s.user?.hasPassword);
  const currentEmail = useAuth((s) => s.user?.email);
  const hasLoginName = useAuth((s) => !!s.user?.username);
  const setPassword = useAuth((s) => s.setPassword);
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setValue] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const tooShort = password.length < MIN_PASSWORD_LENGTH;
  // The email is optional (it only lets a forgotten password be reset), unless it is the account's only login.
  const needsEmail = !currentEmail;
  const badEmail = needsEmail && (email.trim() ? !isValidEmail(email) : !hasLoginName);

  const save = async () => {
    if (loading) return;
    setSubmitted(true);
    setError(null);
    if (tooShort || badEmail) return;
    setLoading(true);
    try {
      await setPassword(password, needsEmail && email.trim() ? email : undefined);
      setEditing(false);
      setEmail('');
      setValue('');
      setSubmitted(false);
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Section title={t('account.password')}>
      {editing ? (
        <Card style={styles.passwordForm}>
          {needsEmail ? (
            <Field
              label={t('auth.email')}
              placeholder={t('auth.emailPlaceholder')}
              value={email}
              onChangeText={setEmail}
              error={submitted && badEmail ? t('errors.invalid_email') : undefined}
              hint={t('account.emailHint')}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              returnKeyType="next"
              onSubmitEditing={() => passwordRef.current?.focus()}
            />
          ) : null}
          <Field
            ref={passwordRef}
            label={t('account.newPassword')}
            value={password}
            onChangeText={setValue}
            error={submitted && tooShort ? t('errors.weak_password') : undefined}
            hint={t('account.passwordFormHint', { count: MIN_PASSWORD_LENGTH })}
            secureTextEntry
            autoFocus={!needsEmail}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="new-password"
            textContentType="newPassword"
            returnKeyType="done"
            onSubmitEditing={save}
          />
          <ErrorNotice error={error} />
          <View style={styles.buttons}>
            <Button
              label={t('account.cancel')}
              variant="secondary"
              disabled={loading}
              onPress={() => {
                setEditing(false);
                setValue('');
                setSubmitted(false);
                setError(null);
              }}
            />
            <Button label={t('account.savePassword')} onPress={save} loading={loading} />
          </View>
        </Card>
      ) : (
        <View style={styles.group}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setSaved(false);
              setEditing(true);
            }}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <Icon name="lock" size={20} color={colors.textMuted} />
            <View style={styles.flex}>
              <Text style={styles.rowText}>{t(hasPassword ? 'account.changePassword' : 'account.setPassword')}</Text>
              <Text style={styles.rowHint}>
                {saved ? t('account.passwordSaved') : currentEmail ? currentEmail : t('account.passwordHint')}
              </Text>
            </View>
            <Icon name="chevronRight" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      )}
      <LoginName />
    </Section>
  );
}

/** Chooses (or changes) the login name, for accounts that came through a Telegram code. Opens in place. */
function LoginName() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const username = useAuth((s) => s.user?.username);
  const setUsername = useAuth((s) => s.setUsername);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const login = normalizeUsername(name);

  const save = async () => {
    if (loading) return;
    setSubmitted(true);
    setError(null);
    if (!login) return;
    setLoading(true);
    try {
      await setUsername(login.name);
      setEditing(false);
      setName('');
      setSubmitted(false);
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  if (!editing) {
    return (
      <View style={styles.group}>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setSaved(false);
            setName(username ?? '');
            setEditing(true);
          }}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <Icon name="person" size={20} color={colors.textMuted} />
          <View style={styles.flex}>
            <Text style={styles.rowText}>{t('account.loginName')}</Text>
            <Text style={styles.rowHint}>
              {saved
                ? t('account.loginNameSaved')
                : username
                  ? t('account.loginNameCurrent', { name: username })
                  : t('account.loginNameHint')}
            </Text>
          </View>
          <Icon name="chevronRight" size={20} color={colors.textMuted} />
        </Pressable>
      </View>
    );
  }
  return (
    <Card style={styles.passwordForm}>
      <Field
        label={t('account.loginNameLabel')}
        value={name}
        onChangeText={setName}
        error={submitted && !login ? t('errors.invalid_name') : undefined}
        hint={t('account.loginNameHint')}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username-new"
        textContentType="username"
        returnKeyType="done"
        onSubmitEditing={save}
      />
      <ErrorNotice error={error} />
      <View style={styles.buttons}>
        <Button
          label={t('account.cancel')}
          variant="secondary"
          disabled={loading}
          onPress={() => {
            setEditing(false);
            setSubmitted(false);
            setError(null);
          }}
        />
        <Button label={t('account.saveLoginName')} onPress={save} loading={loading} />
      </View>
    </Card>
  );
}

/** Two taps to delete, without a native dialog (Alert isn't available on web). */
function DeleteAccount() {
  const styles = useStyles();
  const { t } = useTranslation();
  const deleteAccount = useAuth((s) => s.deleteAccount);
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // On success the guarded routes swap and the app lands on Home as a guest.
  // On failure the confirmation stays open with the error, so the same button is the retry.
  const remove = async () => {
    setLoading(true);
    setError(null);
    try {
      await deleteAccount();
      router.navigate('/');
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

const useStyles = makeStyles((colors) => ({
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
  rowHint: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  passwordForm: { gap: spacing.md },
  pressed: { opacity: 0.7 },
  deleteArea: { gap: spacing.xs, marginTop: spacing.md },
  deleteLink: { minHeight: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  deleteText: { color: colors.dangerDark, fontSize: font.md, fontWeight: '600' },
  // The confirmation card is already tinted red, so the error strip inside it sits on white.
  noticeOnTint: { backgroundColor: colors.surface },
  confirm: { gap: spacing.md, borderColor: colors.danger, backgroundColor: colors.dangerSoft, marginTop: spacing.md },
  confirmTitle: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  confirmText: { fontSize: font.md, lineHeight: 21, color: colors.text },
  // Stacked: the labels run long in Armenian and Russian.
  buttons: { gap: spacing.sm },
  danger: { backgroundColor: colors.danger },
}));
