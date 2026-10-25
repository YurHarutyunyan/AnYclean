// Sign-in and sign-up in one flow: phone number → code from Telegram → (name, for a new account).
import { useEffect, useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';
import { useTranslation } from 'react-i18next';

import { isValidPhone } from '@shared/validation';
import { AuthScreen } from '@/components/AuthScreen';
import { CodeInput, Field } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { errorMessage } from '@/lib/errorMessage';
import { useAuth } from '@/store/authStore';

const CODE_LENGTH = 6;

type Step = 'phone' | 'code' | 'name';

export default function Login() {
  const { t } = useTranslation();
  const verify = useAuth((s) => s.verify);
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<TextInputInstance>(null);
  const nameRef = useRef<TextInputInstance>(null);
  // Set while a code is being checked, so a second change event (iOS autofill can send two) doesn't check it again.
  const verifying = useRef(false);

  // Ticks the resend countdown.
  useEffect(() => {
    if (step === 'phone' || now >= resendAt) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [step, now, resendAt]);
  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));

  const phoneError = submitted && step === 'phone' && !isValidPhone(phone) ? t('errors.invalid_phone') : undefined;
  const nameError = submitted && step === 'name' && !name.trim() ? t('errors.name_required') : undefined;

  const sendCode = async () => {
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
      setError(errorMessage(t, err));
    } finally {
      setLoading(false);
    }
  };

  // On success the guarded routes swap and the home screen appears.
  const submitCode = async (value = code, withName?: string) => {
    if (value.length !== CODE_LENGTH || verifying.current) return;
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
      setError(errorMessage(t, err));
    }
  };

  const submitName = () => {
    setSubmitted(true);
    if (name.trim()) submitCode(code, name.trim());
  };

  const changeNumber = () => {
    setStep('phone');
    setCode('');
    setError(null);
    setDevCode(null);
  };

  if (step === 'phone') {
    return (
      <AuthScreen
        title={t('auth.title')}
        subtitle={t('auth.phoneSubtitle')}
        submitLabel={t('auth.getCode')}
        onSubmit={sendCode}
        loading={loading}
        error={error}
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
