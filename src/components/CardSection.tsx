// The Profile's "Payment card": the saved card (brand, last four digits, expiry) with Remove, or a form to add one.
// The number and CVC are only in this component's state until saved, then cleared; nothing is stored on the phone.
import { useEffect, useRef, useState } from 'react';
import { type TextInputInstance, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { ErrorNotice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Field, IconBadge, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { formatCardNumber, formatExpiry, parseExpiry, validateCard, type CardFormErrors } from '@/lib/card';
import { font, makeStyles, spacing } from '@/theme';
import type { SavedCard } from '@shared/types';

export const TEST_CARD_HINT_NUMBER = '4242 4242 4242 4242';

export function CardSection() {
  const styles = useStyles();
  const { t } = useTranslation();
  // undefined while loading, null when none is saved.
  const [card, setCard] = useState<SavedCard | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [number, setNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvc, setCvc] = useState('');
  const [holder, setHolder] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // A ref as well as state: two quick taps in the same frame must not send two requests.
  const working = useRef(false);
  const expiryRef = useRef<TextInputInstance>(null);
  const cvcRef = useRef<TextInputInstance>(null);
  const holderRef = useRef<TextInputInstance>(null);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    api
      .getCard()
      .then((r) => current && setCard(r.card))
      .catch((err) => current && setLoadError(err));
    return () => {
      current = false;
    };
  }, [attempt]);
  const retry = () => {
    setLoadError(null);
    setAttempt((n) => n + 1);
  };

  const clearForm = () => {
    setNumber('');
    setExpiry('');
    setCvc('');
    setHolder('');
    setSubmitted(false);
    setError(null);
  };

  const errors: CardFormErrors = validateCard(number, expiry, cvc);
  const shown = (code?: string) => (submitted && code ? t(`errors.${code}`) : undefined);

  const save = async () => {
    if (working.current) return;
    setSubmitted(true);
    setError(null);
    const exp = parseExpiry(expiry);
    if (errors.number || errors.expiry || errors.cvc || !exp) return;
    working.current = true;
    setBusy(true);
    try {
      // The cardholder name is not sent: nothing needs it, and it is not kept anywhere.
      setCard(await api.saveCard({ number, ...exp, cvc }));
      setAdding(false);
      clearForm();
    } catch (err) {
      // The CVC never stays around after a failed try either.
      setCvc('');
      setError(err);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const remove = async () => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await api.removeCard();
      setCard(null);
    } catch (err) {
      setError(err);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  return (
    <Section title={t('card.title')}>
      <Card style={styles.card}>
        {loadError ? (
          <ErrorNotice error={loadError} onRetry={retry} />
        ) : card === undefined ? (
          <Text style={styles.muted}>{t('card.loading')}</Text>
        ) : card && !adding ? (
          <>
            <View style={styles.saved}>
              <IconBadge name="card" />
              <Text style={styles.cardText} accessibilityLabel={savedLabel(t, card)}>
                {t('card.saved', {
                  brand: t(`card.brands.${card.brand}`),
                  last4: card.last4,
                  month: String(card.expMonth).padStart(2, '0'),
                  year: String(card.expYear % 100).padStart(2, '0'),
                })}
              </Text>
            </View>
            <ErrorNotice error={error} />
            <Button label={t('card.remove')} variant="secondary" loading={busy} onPress={remove} />
          </>
        ) : adding ? (
          <>
            <Field
              label={t('card.number')}
              placeholder={TEST_CARD_HINT_NUMBER}
              value={number}
              onChangeText={(v) => setNumber(formatCardNumber(v))}
              error={shown(errors.number)}
              keyboardType="number-pad"
              autoComplete="cc-number"
              textContentType="creditCardNumber"
              autoCorrect={false}
              maxLength={23}
              autoFocus
              returnKeyType="next"
              onSubmitEditing={() => expiryRef.current?.focus()}
            />
            <View style={styles.pair}>
              <View style={styles.flex}>
                <Field
                  ref={expiryRef}
                  label={t('card.expiry')}
                  placeholder={t('card.expiryPlaceholder')}
                  value={expiry}
                  onChangeText={(v) => setExpiry(formatExpiry(v))}
                  error={shown(errors.expiry)}
                  keyboardType="number-pad"
                  autoComplete="cc-exp"
                  autoCorrect={false}
                  maxLength={5}
                  returnKeyType="next"
                  onSubmitEditing={() => cvcRef.current?.focus()}
                />
              </View>
              <View style={styles.flex}>
                <Field
                  ref={cvcRef}
                  label={t('card.cvc')}
                  placeholder="123"
                  value={cvc}
                  onChangeText={(v) => setCvc(v.replace(/\D/g, '').slice(0, 4))}
                  error={shown(errors.cvc)}
                  keyboardType="number-pad"
                  autoComplete="cc-csc"
                  textContentType="creditCardNumber"
                  secureTextEntry
                  autoCorrect={false}
                  maxLength={4}
                  returnKeyType="next"
                  onSubmitEditing={() => holderRef.current?.focus()}
                />
              </View>
            </View>
            <Field
              ref={holderRef}
              label={t('card.holder')}
              value={holder}
              onChangeText={setHolder}
              autoComplete="cc-name"
              textContentType="name"
              autoCapitalize="characters"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={save}
            />
            <Text style={styles.hint}>{t('card.testHint', { number: TEST_CARD_HINT_NUMBER })}</Text>
            <ErrorNotice error={error} />
            <View style={styles.buttons}>
              <Button
                label={t('account.cancel')}
                variant="secondary"
                disabled={busy}
                onPress={() => {
                  setAdding(false);
                  clearForm();
                }}
              />
              <Button label={t('card.save')} onPress={save} loading={busy} />
            </View>
          </>
        ) : (
          <>
            <Text style={styles.muted}>{t('card.none')}</Text>
            <Button label={t('card.add')} icon="card" variant="secondary" onPress={() => setAdding(true)} />
          </>
        )}
      </Card>
    </Section>
  );
}

function savedLabel(t: (key: string, o?: Record<string, string>) => string, card: SavedCard): string {
  return t('card.savedLabel', { brand: t(`card.brands.${card.brand}`), last4: card.last4 });
}

const useStyles = makeStyles((colors) => ({
  card: { gap: spacing.md },
  flex: { flex: 1 },
  pair: { flexDirection: 'row', gap: spacing.md },
  saved: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  cardText: { flex: 1, fontSize: font.md, fontWeight: '500', color: colors.text, fontVariant: ['tabular-nums'] },
  muted: { fontSize: font.md, lineHeight: 21, color: colors.textMuted },
  hint: { fontSize: font.sm, color: colors.textMuted },
  buttons: { gap: spacing.sm },
}));
