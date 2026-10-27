// Sign-in and sign-up in one flow: phone number → code from Telegram → (name, for a new account).
// For people without Telegram: sign in with email + password, or create an account with name, email, phone and
// password. A forgotten password is reset on its own page (forgot-password.tsx).
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, type TextInputInstance } from 'react-native';
import { Trans, useTranslation } from 'react-i18next';

import { isValidEmail, isValidPhone, MIN_PASSWORD_LENGTH } from '@shared/validation';
import { AuthScreen } from '@/components/AuthScreen';
import { Text } from '@/components/Text';
import { CodeInput, Field } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { type LegalDoc, openLegal } from '@/lib/legal';
import { useAuth } from '@/store/authStore';
import { colors, font } from '@/theme';

const CODE_LENGTH = 6;

type Step = 'phone' | 'code' | 'name';
type Mode = 'code' | 'password' | 'register';

export default function Login() {
  const { t } = useTranslation();
  const verify = useAuth((s) => s.verify);
  const signInWithPassword = useAuth((s) => s.signInWithPassword);
  const register = useAuth((s) => s.register);
  const [mode, setMode] = useState<Mode>('code');
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const codeRef = useRef<TextInputInstance>(null);
  const nameRef = useRef<TextInputInstance>(null);
  const phoneRef = useRef<TextInputInstance>(null);
  const emailRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);
  // Set while a code is being checked, so a second change event (iOS autofill can send two) doesn't check it again.
  const verifying = useRef(false);

  // Ticks the resend countdown.
  useEffect(() => {
    if (step === 'phone' || now >= resendAt) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [step, now, resendAt]);
  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));

  const phoneError =
    submitted && step === 'phone' && mode !== 'password' && !isValidPhone(phone)
      ? t('errors.invalid_phone')
      : undefined;
  const nameError =
    submitted && (step === 'name' || mode === 'register') && !name.trim() ? t('errors.name_required') : undefined;
  const emailError =
    submitted && step === 'phone' && mode !== 'code' && !isValidEmail(email) ? t('errors.invalid_email') : undefined;
  const passwordError =
    submitted && step === 'phone' && mode !== 'code'
      ? !password
        ? t('errors.password_required')
        : mode === 'register' && password.length < MIN_PASSWORD_LENGTH
          ? t('errors.weak_password')
          : undefined
      : undefined;

  const sendCode = async () => {
    if (loading) return;
    setSubmitted(true);
    setError(null);
    if (!isValidPhone(phone)) return;
    setLoading(true);
    try {
      const res = await api.requestCode(phone);
      setDevCode(res.devCode ?? null);
      setResendAt(Date.now() + res.resendAfter * 1000);
      setNow(Date.now());
      setCode('');
      setSubmitted(false);
      setStep('code');
      setTimeout(() => codeRef.current?.focus(), 100);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  // On success the guarded routes swap and the home screen appears.
  const submitCode = async (value = code, withName?: string) => {
    if (verifying.current) return;
    if (value.length !== CODE_LENGTH) {
      // Confirm pressed before all digits are in.
      setError(new ApiError('code_incomplete', 400));
      codeRef.current?.focus();
      return;
    }
    verifying.current = true;
    setError(null);
    setLoading(true);
    try {
      await verify(phone, value, withName);
    } catch (err) {
      verifying.current = false;
      setLoading(false);
      if (err instanceof ApiError && err.code === 'name_required') {
        setStep('name');
        setTimeout(() => nameRef.current?.focus(), 100);
        return;
      }
      setError(err);
      // Typing was paused while checking; put the cursor back so the code can be fixed.
      setTimeout(() => codeRef.current?.focus(), 100);
    }
  };

  // On success the guarded routes swap and the home screen appears.
  const submitPassword = async () => {
    if (loading) return;
    setSubmitted(true);
    setError(null);
    if (!isValidEmail(email) || !password) return;
    setLoading(true);
    try {
      await signInWithPassword(email, password);
    } catch (err) {
      setLoading(false);
      setError(err);
    }
  };

  // On success the guarded routes swap and the home screen appears.
  const submitRegister = async () => {
    if (loading) return;
    setSubmitted(true);
    setError(null);
    if (!name.trim() || !isValidEmail(email) || !isValidPhone(phone) || password.length < MIN_PASSWORD_LENGTH) return;
    setLoading(true);
    try {
      await register(name.trim(), email, phone, password);
    } catch (err) {
      setLoading(false);
      setError(err);
    }
  };

  const submitName = () => {
    if (loading) return;
    setSubmitted(true);
    if (name.trim()) submitCode(code, name.trim());
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setSubmitted(false);
    setError(null);
  };
  // The ways to sign in or up, shown under each first screen (not the one already open).
  const modeLinks = (current: Mode) =>
    (
      [
        { mode: 'register', label: t('auth.createWithPassword') },
        { mode: 'password', label: t('auth.usePassword') },
        { mode: 'code', label: t('auth.useCode') },
      ] as const
    )
      .filter((l) => l.mode !== current)
      .map((l) => ({ label: l.label, onPress: () => switchMode(l.mode) }));
  // An unknown email on the password screen: offer to create the account right there.
  const noAccount = error instanceof ApiError && error.code === 'no_account';

  const changeNumber = () => {
    setStep('phone');
    setCode('');
    setError(null);
    setDevCode(null);
  };

  const emailField = (next: typeof phoneRef) => (
    <Field
      ref={emailRef}
      label={t('auth.email')}
      placeholder={t('auth.emailPlaceholder')}
      value={email}
      onChangeText={setEmail}
      error={emailError}
      keyboardType="email-address"
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="email"
      textContentType="emailAddress"
      returnKeyType="next"
      onSubmitEditing={() => next.current?.focus()}
    />
  );

  if (step === 'phone' && mode === 'register') {
    return (
      <AuthScreen
        title={t('auth.registerTitle')}
        subtitle={t('auth.registerSubtitle')}
        submitLabel={t('auth.createAccount')}
        onSubmit={submitRegister}
        loading={loading}
        error={error}
        footnote={<Consent />}
        links={modeLinks('register')}
      >
        <Field
          label={t('auth.name')}
          value={name}
          onChangeText={setName}
          error={nameError}
          autoComplete="name"
          textContentType="name"
          returnKeyType="next"
          onSubmitEditing={() => emailRef.current?.focus()}
        />
        {emailField(phoneRef)}
        <Field
          ref={phoneRef}
          label={t('auth.phone')}
          placeholder={t('auth.phonePlaceholder')}
          value={phone}
          onChangeText={setPhone}
          error={phoneError}
          hint={t('auth.phoneContactHint')}
          keyboardType="phone-pad"
          autoComplete="tel"
          textContentType="telephoneNumber"
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <Field
          ref={passwordRef}
          label={t('auth.password')}
          value={password}
          onChangeText={setPassword}
          error={passwordError}
          hint={t('auth.passwordHint', { count: MIN_PASSWORD_LENGTH })}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="go"
          onSubmitEditing={submitRegister}
        />
      </AuthScreen>
    );
  }

  if (step === 'phone' && mode === 'password') {
    return (
      <AuthScreen
        title={t('auth.passwordTitle')}
        subtitle={t('auth.passwordSubtitle')}
        submitLabel={t('auth.signIn')}
        onSubmit={submitPassword}
        loading={loading}
        error={error}
        footnote={<Consent />}
        links={[
          noAccount
            ? { label: t('auth.createThisAccount'), onPress: () => switchMode('register') }
            : { label: t('auth.forgotPassword'), onPress: () => router.push('/forgot-password') },
          ...modeLinks('password').slice(noAccount ? 1 : 0),
        ]}
      >
        {emailField(passwordRef)}
        <Field
          ref={passwordRef}
          label={t('auth.password')}
          value={password}
          onChangeText={setPassword}
          error={passwordError}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="password"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={submitPassword}
        />
      </AuthScreen>
    );
  }

  if (step === 'phone') {
    return (
      <AuthScreen
        title={t('auth.title')}
        subtitle={t('auth.phoneSubtitle')}
        submitLabel={t('auth.getCode')}
        onSubmit={sendCode}
        loading={loading}
        error={error}
        footnote={<Consent />}
        links={modeLinks('code')}
      >
        <Field
          label={t('auth.phone')}
          placeholder={t('auth.phonePlaceholder')}
          value={phone}
          onChangeText={setPhone}
          error={phoneError}
          keyboardType="phone-pad"
          autoComplete="tel"
          textContentType="telephoneNumber"
          returnKeyType="go"
          onSubmitEditing={sendCode}
        />
      </AuthScreen>
    );
  }

  // A code can expire while the name is typed, so the name step offers a new one too.
  const resendLink =
    resendIn > 0
      ? { label: t('auth.resendIn', { count: resendIn }), onPress: () => {}, disabled: true }
      : { label: t('auth.resend'), onPress: sendCode };

  if (step === 'name') {
    return (
      <AuthScreen
        title={t('auth.nameTitle')}
        subtitle={t('auth.nameSubtitle')}
        submitLabel={t('auth.createAccount')}
        onSubmit={submitName}
        loading={loading}
        error={error}
        links={[resendLink, { label: t('auth.changeNumber'), onPress: changeNumber }]}
      >
        <Field
          ref={nameRef}
          label={t('auth.name')}
          value={name}
          onChangeText={setName}
          error={nameError}
          autoComplete="name"
          textContentType="name"
          returnKeyType="go"
          onSubmitEditing={submitName}
        />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title={t('auth.codeTitle')}
      subtitle={t('auth.codeSubtitle', { phone })}
      submitLabel={t('auth.confirm')}
      onSubmit={() => submitCode()}
      loading={loading}
      error={error}
      notice={devCode ? t('auth.devCode', { code: devCode }) : undefined}
      links={[resendLink, { label: t('auth.changeNumber'), onPress: changeNumber }]}
    >
      <CodeInput
        ref={codeRef}
        label={t('auth.code')}
        value={code}
        length={CODE_LENGTH}
        invalid={!!error}
        checking={loading}
        onChangeText={(v) => {
          const digits = v.replace(/\D/g, '').slice(0, CODE_LENGTH);
          setCode(digits);
          // Sign in as soon as the last digit is typed (or pasted / autofilled).
          if (digits.length === CODE_LENGTH) submitCode(digits);
        }}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
      />
    </AuthScreen>
  );
}

/** "By continuing you agree to the Terms and Privacy policy", with both names opening the page. */
function Consent() {
  const link = (doc: LegalDoc) => (
    <Text accessibilityRole="link" onPress={() => openLegal(doc)} style={styles.consentLink} />
  );
  return (
    <Text style={styles.consent}>
      <Trans i18nKey="auth.consent" components={{ terms: link('terms'), privacy: link('privacy') }} />
    </Text>
  );
}

const styles = StyleSheet.create({
  consent: { fontSize: font.sm, lineHeight: 20, color: colors.textMuted, textAlign: 'center' },
  consentLink: { color: colors.primary, fontWeight: '600', textDecorationLine: 'underline' },
});
