import { useRef, useState } from 'react';
import { TextInput } from 'react-native';
import { useTranslation } from 'react-i18next';

import { isValidPhone } from '@shared/validation';
import { AuthScreen } from '@/components/AuthScreen';
import { Field, PasswordField } from '@/components/ui';
import { MOCK_AUTH } from '@/lib/api';
import { errorMessage } from '@/lib/errorMessage';
import { useAuth } from '@/store/authStore';

export default function Login() {
  const { t } = useTranslation();
  const login = useAuth((s) => s.login);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<TextInput>(null);

  // In test mode nothing is validated: any input, even empty, signs in.
  const check = submitted && !MOCK_AUTH;
  const phoneError = check && !isValidPhone(phone) ? t('errors.invalid_phone') : undefined;
  const passwordError = check && !password ? t('errors.password_required') : undefined;

  // On success the guarded routes swap and the home screen appears.
  const submit = async () => {
    setSubmitted(true);
    setError(null);
    if (!MOCK_AUTH && (!isValidPhone(phone) || !password)) return;
    setLoading(true);
    try {
      await login(phone, password);
    } catch (err) {
      setError(errorMessage(t, err));
      setLoading(false);
    }
  };

  return (
    <AuthScreen
      title={t('auth.loginTitle')}
      subtitle={t('auth.loginSubtitle')}
      submitLabel={t('auth.login')}
      onSubmit={submit}
      loading={loading}
      error={error}
      notice={MOCK_AUTH ? t('auth.mockNotice') : undefined}
      switchText={t('auth.noAccount')}
      switchLink={t('auth.register')}
      switchHref="/register"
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
        returnKeyType="next"
        onSubmitEditing={() => passwordRef.current?.focus()}
      />
      <PasswordField
        ref={passwordRef}
        label={t('auth.password')}
        value={password}
        onChangeText={setPassword}
        error={passwordError}
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
    </AuthScreen>
  );
}
