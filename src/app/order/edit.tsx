import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  APARTMENT_SIZES,
  type ApartmentSize,
  BASE_PRICES,
  calculatePrice,
  formatAMD,
} from '@shared/pricing';
import { CANCELLABLE, type EditOrderBody, type OrderDetail } from '@shared/types';
import { isValidPhone, MIN_ADDRESS_LENGTH } from '@shared/validation';
import { AreaNote } from '@/components/AreaNote';
import { areaInitial, type AreaRange, areaValue, FlatAreaPicker } from '@/components/FlatAreaPicker';
import { FormScreen } from '@/components/FormScreen';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { DetailSkeleton, ErrorState } from '@/components/states';
import { Card, Chip, Field, IconBadge, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { continuous, font, makeStyles, radius, spacing, useColors } from '@/theme';

/**
 * "Edit order": the address text, notes and contact phone until the order is done or cancelled; the size, area and
 * window washing only while it is still waiting for a cleaner or assigned (they change the price and the length of the job).
 * Every change shows in the order's history with who made it and when.
 */
export default function EditOrder() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [phone, setPhone] = useState('');
  const [size, setSize] = useState<ApartmentSize>('2');
  const [areaRange, setAreaRange] = useState<AreaRange | null>(null);
  const [area, setArea] = useState('');
  const [windows, setWindows] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let current = true;
    api.getOrder(id).then(
      (o) => {
        if (!current) return;
        setOrder(o);
        setAddress(o.address);
        setNotes(o.notes);
        setSize(o.apartmentSize);
        const initial = areaInitial(o.areaM2, o.areaExact !== false);
        setAreaRange(initial.range);
        setArea(initial.text);
        setWindows(o.windows);
      },
      (err) => current && setLoadError(err),
    );
    return () => {
      current = false;
    };
  }, [id, attempt]);

  const load = useCallback(() => {
    setLoadError(null);
    setAttempt((n) => n + 1);
  }, []);

  if (!order) {
    return (
      <ScrollView contentContainerStyle={styles.loading} contentInsetAdjustmentBehavior="automatic">
        <Stack.Screen options={{ title: t('edit.title') }} />
        {loadError ? <ErrorState error={loadError} onRetry={load} /> : <DetailSkeleton />}
      </ScrollView>
    );
  }

  const jobEditable = CANCELLABLE.includes(order.status);
  const changes: EditOrderBody = {};
  if (address.trim() !== order.address) changes.address = address.trim();
  if (notes.trim() !== order.notes) changes.notes = notes.trim();
  if (phone.trim()) changes.phone = phone.trim();
  if (jobEditable && size !== order.apartmentSize) changes.apartmentSize = size;
  // Orders made before the area was asked have none: it is optional here, but a typed one must be valid.
  const areaPick = areaValue(areaRange, area);
  const areaM2 = areaPick.areaM2;
  const areaBad = areaPick.invalid || (areaRange === 'over' && areaM2 === null);
  const areaChanged =
    areaM2 !== null && (areaM2 !== (order.areaM2 ?? null) || areaPick.exact !== (order.areaExact !== false));
  if (jobEditable && areaChanged) {
    changes.areaM2 = areaM2;
    changes.areaExact = areaPick.exact;
  }
  if (jobEditable && windows !== order.windows) changes.windows = windows;
  const unchanged = Object.keys(changes).length === 0;
  const addressShort = address.trim().length < MIN_ADDRESS_LENGTH;
  const phoneBad = !!phone.trim() && !isValidPhone(phone);
  const jobChanged = changes.apartmentSize !== undefined || changes.areaM2 !== undefined || changes.windows !== undefined;
  const newPrice = jobChanged
    ? calculatePrice({ size, areaM2: areaM2 ?? order.areaM2, addons: { deep: order.deep, windows }, scheduledAt: order.scheduledAt })
    : null;

  const submit = async () => {
    if (unchanged || addressShort || phoneBad || areaBad) return;
    setSaving(true);
    setError(null);
    try {
      await api.editOrder(order.id, changes);
      successFeedback();
      // The order screen reloads when it comes back into view.
      router.back();
    } catch (err) {
      setError(err);
      setSaving(false);
    }
  };

  return (
    <FormScreen
      title={t('edit.title')}
      submitLabel={t('edit.submit')}
      onSubmit={submit}
      submitDisabled={unchanged || addressShort || phoneBad || areaBad}
      submitLoading={saving}
      error={error}
      hint={unchanged ? t('edit.nothingChanged') : addressShort ? t('edit.addressShort') : undefined}
      footerExtra={
        newPrice && newPrice.total !== order.total ? (
          <View style={styles.priceRow}>
            <Text style={styles.note}>{t('reschedule.newPrice')}</Text>
            <Text style={styles.price}>{formatAMD(newPrice.total)}</Text>
          </View>
        ) : undefined
      }
    >
      <Section title={t('order.size')}>
        <View style={styles.sizes}>
          {APARTMENT_SIZES.map((s) => (
            <View key={s} style={styles.flex}>
              <Chip
                label={t(`order.sizes.${s}`)}
                caption={formatAMD(BASE_PRICES[s]).replace(' ֏', '')}
                accessibilityLabel={`${t(`order.sizesLong.${s}`)}, ${formatAMD(BASE_PRICES[s])}`}
                selected={s === size}
                disabled={!jobEditable}
                onPress={() => setSize(s)}
              />
            </View>
          ))}
        </View>
        <FlatAreaPicker range={areaRange} text={area} onRange={setAreaRange} onText={setArea} disabled={!jobEditable} />
        {jobEditable ? <Text style={styles.note}>{t('order.areaHint')}</Text> : null}
        {jobEditable && areaM2 ? <AreaNote size={size} areaM2={areaM2} /> : null}
        <Card style={styles.row}>
          <IconBadge name="windows" tone={windows ? 'solid' : 'soft'} />
          <Text style={[styles.label, styles.flex]}>{t('order.addons.windows')}</Text>
          <Switch
            value={windows}
            onValueChange={setWindows}
            disabled={!jobEditable}
            trackColor={{ true: colors.primary, false: colors.border }}
            thumbColor={colors.surface}
            accessibilityLabel={t('order.addons.windows')}
          />
        </Card>
        {!jobEditable ? (
          <View style={styles.noteBox}>
            <Icon name="info" size={18} color={colors.textMuted} />
            <Text style={styles.noteText}>{t('edit.jobLocked')}</Text>
          </View>
        ) : null}
      </Section>

      <Section title={t('order.address')} hint={t('edit.addressHint')}>
        <Field label={t('order.address')} value={address} onChangeText={setAddress} autoComplete="street-address" />
      </Section>

      <Section title={t('order.phoneTitle')}>
        <Field
          label={t('auth.phone')}
          placeholder={t('edit.phoneKeep')}
          value={phone}
          onChangeText={setPhone}
          error={phoneBad ? t('errors.invalid_phone') : undefined}
          keyboardType="phone-pad"
          autoComplete="tel"
          textContentType="telephoneNumber"
        />
      </Section>

      <Section title={t('order.notesTitle')}>
        <Field
          label={t('order.notes')}
          placeholder={t('order.notesPlaceholder')}
          value={notes}
          onChangeText={setNotes}
          multiline
        />
      </Section>

      <View style={styles.noteBox}>
        <Icon name="clock" size={18} color={colors.textMuted} />
        <Text style={styles.noteText}>{t('edit.historyNote')}</Text>
      </View>
    </FormScreen>
  );
}

const useStyles = makeStyles((colors) => ({
  loading: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
  flex: { flex: 1 },
  sizes: { flexDirection: 'row', gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  note: { fontSize: font.sm, color: colors.textMuted, lineHeight: 18 },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    ...continuous,
  },
  noteText: { flex: 1, fontSize: font.sm, lineHeight: 19, color: colors.textMuted },
  priceRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  price: { fontSize: font.md, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
}));
