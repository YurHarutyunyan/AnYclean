// Forgotten password: enter the email, then the 6-digit code emailed to it and a new password. Signs in after.
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { type TextInputInstance } from 'react-native';
import { useTranslation } from 'react-i18next';

import { isValidEmail, MIN_PASSWORD_LENGTH } from '@shared/validation';
import { AuthScreen } from '@/components/AuthScreen';
import { CodeInput, Field } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/store/authStore';

const CODE_LENGTH = 6;

export default function ForgotPassword() {
  const { t, i18n } = useTranslation();
  const resetPassword = useAuth((s) => s.resetPassword);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const codeRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  // Ticks the resend countdown.
  useEffect(() => {
    if (step === 'email' || now >= resendAt) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [step, now, resendAt]);
  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));

  const emailError = submitted && step === 'email' && !isValidEmail(email) ? t('errors.invalid_email') : undefined;
  const passwordError =
    submitted && step === 'code' && password.length < MIN_PASSWORD_LENGTH ? t('errors.weak_password') : undefined;

  const sendCode = async () => {
    if (loading) return;
    setSubmitted(true);
    setError(null);
    if (!isValidEmail(email)) return;
    setLoading(true);
    try {
      const res = await api.forgotPassword(email, i18n.language);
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
  const submit = async () => {
    if (loading) return;
    setSubmitted(true);
    setError(null);
    if (code.length !== CODE_LENGTH) {
      setError(new ApiError('code_incomplete', 400));
      codeRef.current?.focus();
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) return;
    setLoading(true);
    try {
      await resetPassword(email, code, password);
    } catch (err) {
      setLoading(false);
      setError(err);
    }
  };

  const back = { label: t('auth.backToSignIn'), onPress: () => router.back() };
  // Accounts without an email can't reset by mail: they sign in with a Telegram code instead.
  const withCode = { label: t('forgot.useCode'), onPress: () => router.replace('/login') };

  if (step === 'email') {
    return (
      <AuthScreen
        title={t('forgot.title')}
        subtitle={t('forgot.subtitle')}
        submitLabel={t('forgot.sendCode')}
        onSubmit={sendCode}
        loading={loading}
        error={error}
        links={[withCode, back]}
      >
        <Field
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
          returnKeyType="go"
          onSubmitEditing={sendCode}
        />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title={t('forgot.codeTitle')}
      subtitle={t('forgot.codeSubtitle', { email: email.trim() })}
      submitLabel={t('forgot.reset')}
      onSubmit={submit}
      loading={loading}
      error={error}
      notice={devCode ? t('auth.devCode', { code: devCode }) : undefined}
      links={[
        resendIn > 0
          ? { label: t('auth.resendIn', { count: resendIn }), onPress: () => {}, disabled: true }
          : { label: t('auth.resend'), onPress: sendCode },
        { label: t('forgot.changeEmail'), onPress: () => setStep('email') },
        back,
      ]}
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
          if (digits.length === CODE_LENGTH) setTimeout(() => passwordRef.current?.focus(), 50);
        }}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
      />
      <Field
        ref={passwordRef}
        label={t('forgot.newPassword')}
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
        onSubmitEditing={submit}
      />
    </AuthScreen>
  );
}
