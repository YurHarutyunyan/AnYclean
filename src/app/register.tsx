import { useRef, useState } from 'react';
import { TextInput } from 'react-native';
import { useTranslation } from 'react-i18next';

import { isValidPhone, MIN_PASSWORD_LENGTH } from '@shared/validation';
import { AuthScreen } from '@/components/AuthScreen';
import { Field, PasswordField } from '@/components/ui';
import { MOCK_AUTH } from '@/lib/api';
import { errorMessage } from '@/lib/errorMessage';
import { useAuth } from '@/store/authStore';

export default function Register() {
  const { t } = useTranslation();
  const register = useAuth((s) => s.register);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const phoneRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);
  const confirmRef = useRef<TextInput>(null);

  const errors = {
    name: !name.trim() ? t('errors.name_required') : undefined,
    phone: !isValidPhone(phone) ? t('errors.invalid_phone') : undefined,
    password:
      password.length < MIN_PASSWORD_LENGTH ? t('errors.password_short', { count: MIN_PASSWORD_LENGTH }) : undefined,
    confirm: confirm !== password ? t('errors.password_mismatch') : undefined,
  };
  // In test mode nothing is validated: any input, even empty, signs in.
  const shown = (key: keyof typeof errors) => (submitted && !MOCK_AUTH ? errors[key] : undefined);

  const submit = async () => {
    setSubmitted(true);
    setError(null);
    if (!MOCK_AUTH && Object.values(errors).some(Boolean)) return;
    setLoading(true);
    try {
      await register(name.trim(), phone, password);
    } catch (err) {
      setError(errorMessage(t, err));
      setLoading(false);
    }
  };

  return (
    <AuthScreen
      title={t('auth.registerTitle')}
      subtitle={t('auth.registerSubtitle')}
      submitLabel={t('auth.register')}
      onSubmit={submit}
      loading={loading}
      error={error}
      notice={MOCK_AUTH ? t('auth.mockNotice') : undefined}
      switchText={t('auth.haveAccount')}
      switchLink={t('auth.login')}
      switchHref="/login"
    >
      <Field
        label={t('auth.name')}
        value={name}
        onChangeText={setName}
        error={shown('name')}
        autoComplete="name"
        textContentType="name"
        returnKeyType="next"
        onSubmitEditing={() => phoneRef.current?.focus()}
      />
      <Field
        ref={phoneRef}
        label={t('auth.phone')}
        placeholder={t('auth.phonePlaceholder')}
        value={phone}
        onChangeText={setPhone}
        error={shown('phone')}
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        returnKeyType="next"
        onSubmitEditing={() => passwordRef.current?.focus()}
      />
      <PasswordField
        ref={passwordRef}
        label={t('auth.password')}
        value={password}
        onChangeText={setPassword}
        error={shown('password')}
        autoComplete="new-password"
        textContentType="newPassword"
        returnKeyType="next"
        onSubmitEditing={() => confirmRef.current?.focus()}
      />
      <PasswordField
        ref={confirmRef}
        label={t('auth.confirmPassword')}
        value={confirm}
        onChangeText={setConfirm}
        error={shown('confirm')}
        autoComplete="new-password"
        textContentType="newPassword"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
    </AuthScreen>
  );
}
