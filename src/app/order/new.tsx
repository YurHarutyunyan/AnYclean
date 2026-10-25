import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  ADDON_HOURS,
  ADDON_IDS,
  type Addons,
  APARTMENT_SIZES,
  type ApartmentSize,
  calculatePrice,
  formatAMD,
  MAX_HOURS,
  MIN_HOURS,
  suggestedHours,
} from '@shared/pricing';
import { MIN_ADDRESS_LENGTH } from '@shared/validation';
import { FormScreen } from '@/components/FormScreen';
import { Icon } from '@/components/Icon';
import { PhotoStrip } from '@/components/PhotoStrip';
import { Card, Chip, Field, IconBadge, SectionTitle, Stepper } from '@/components/ui';
import { INCLUDED_SERVICES } from '@/data/catalog';
import { api, type PhotoFile } from '@/lib/api';
import { isWeekend, slotsFor, slotToISO, upcomingDates } from '@/lib/dates';
import { errorMessage } from '@/lib/errorMessage';
import { selectionFeedback } from '@/lib/haptics';
import { useDayLabel } from '@/lib/useDayLabel';
import { colors, font, spacing } from '@/theme';

export default function NewOrder() {
  const { t } = useTranslation();
  const dayLabel = useDayLabel();

  const [address, setAddress] = useState('');
  const [asap, setAsap] = useState(true);
  const dates = useMemo(() => upcomingDates().filter((d) => slotsFor(d).some((s) => s.available)), []);
  const [date, setDate] = useState(dates[0]);
  const [time, setTime] = useState<string | null>(null);
  const [size, setSize] = useState<ApartmentSize | null>(null);
  const [addons, setAddons] = useState<Addons>({ deep: false, windows: false });
  const [hours, setHours] = useState(MIN_HOURS);
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<PhotoFile[]>([]);
  const [showIncluded, setShowIncluded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scheduledAt = asap || !time ? null : slotToISO(date, time);
  const price = calculatePrice({ hours, scheduledAt });

  // Picking the size or an add-on resets the hours to our suggestion; the client can still adjust it.
  const chooseSize = (s: ApartmentSize) => {
    setSize(s);
    setHours(suggestedHours(s, addons));
  };
  const toggleAddon = (id: keyof Addons, on: boolean) => {
    selectionFeedback();
    const next = { ...addons, [id]: on };
    setAddons(next);
    if (size) setHours(suggestedHours(size, next));
  };
  const chooseDate = (d: string) => {
    setDate(d);
    if (time && !slotsFor(d).find((s) => s.time === time)?.available) setTime(null);
  };

  const missing = !size
    ? t('order.needSize')
    : address.trim().length < MIN_ADDRESS_LENGTH
      ? t('order.needAddress')
      : !asap && !time
        ? t('order.needTime')
        : null;

  const submit = async () => {
    if (missing || !size) return;
    setSubmitting(true);
    setError(null);
    try {
      const order = await api.createOrder({
        address: address.trim(),
        scheduledAt,
        apartmentSize: size,
        hours,
        deep: addons.deep,
        windows: addons.windows,
        notes: notes.trim(),
      });
      // Photos are a bonus: the order already exists, so a failed upload doesn't block it.
      for (const photo of photos) {
        await api.uploadPhoto(order.id, photo).catch((err) => console.warn('Photo upload failed', err));
      }
      router.replace({ pathname: '/order/[id]', params: { id: String(order.id) } });
    } catch (err) {
      setError(errorMessage(t, err));
      setSubmitting(false);
    }
  };

  return (
    <FormScreen
      title={t('order.title')}
      submitLabel={t('order.submit', { price: formatAMD(price.total) })}
      onSubmit={submit}
      submitDisabled={!!missing}
      submitLoading={submitting}
      hint={error ?? missing ?? undefined}
      footerExtra={
        <View style={styles.priceRow}>
          <Text style={styles.priceCalc}>
            {t('order.priceCalc', { hours, rate: formatAMD(price.rate) })}
            {price.weekendSurcharge > 0 ? ` + ${formatAMD(price.weekendSurcharge)}` : ''}
          </Text>
          <Text style={styles.priceTotal}>{formatAMD(price.total)}</Text>
        </View>
      }
    >
      <Field
        label={t('order.address')}
        placeholder={t('order.addressPlaceholder')}
        value={address}
        onChangeText={setAddress}
        autoComplete="street-address"
        textContentType="fullStreetAddress"
      />

      <View style={styles.section}>
        <SectionTitle>{t('order.when')}</SectionTitle>
        <View style={styles.row}>
          <View style={styles.flex}>
            <Chip label={t('order.asap')} selected={asap} onPress={() => setAsap(true)} />
          </View>
          <View style={styles.flex}>
            <Chip label={t('order.schedule')} selected={!asap} onPress={() => setAsap(false)} />
          </View>
        </View>
        {asap ? (
          <Text style={styles.note}>{t('order.asapHint')}</Text>
        ) : (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dates}>
              {dates.map((d) => (
                <Chip
                  key={d}
                  sublabel={dayLabel.weekday(d)}
                  label={dayLabel.short(d)}
                  selected={d === date}
                  onPress={() => chooseDate(d)}
                />
              ))}
            </ScrollView>
            <View style={styles.slots}>
              {slotsFor(date).map((s) => (
                <View key={s.time} style={styles.slot}>
                  <Chip
                    label={s.time}
                    selected={s.time === time}
                    disabled={!s.available}
                    onPress={() => setTime(s.time)}
                  />
                </View>
              ))}
            </View>
          </>
        )}
        {(!asap && isWeekend(date)) || price.weekendSurcharge > 0 ? (
          <Text style={styles.note}>{t('order.weekendNote')}</Text>
        ) : null}
      </View>

      <View style={styles.section}>
        <SectionTitle hint={t('order.sizeHint')}>{t('order.size')}</SectionTitle>
        <View style={styles.row}>
          {APARTMENT_SIZES.map((s) => (
            <View key={s} style={styles.flex}>
              <Chip label={t(`order.sizes.${s}`)} selected={s === size} onPress={() => chooseSize(s)} />
            </View>
          ))}
        </View>
      </View>

      <Card style={{ gap: spacing.lg }}>
        {ADDON_IDS.map((id) => (
          <View key={id} style={styles.row}>
            <IconBadge name={id} tone={addons[id] ? 'solid' : 'soft'} />
            <View style={styles.flex}>
              <Text style={styles.label}>{t(`order.addons.${id}`)}</Text>
              <Text style={styles.sub}>{t('order.addonHours', { count: ADDON_HOURS[id] })}</Text>
            </View>
            <Switch
              value={addons[id]}
              onValueChange={(on) => toggleAddon(id, on)}
              trackColor={{ true: colors.primary }}
              accessibilityLabel={t(`order.addons.${id}`)}
            />
          </View>
        ))}
        <View style={styles.divider} />
        <View style={styles.row}>
          <IconBadge name="clock" tone="solid" />
          <View style={styles.flex}>
            <Text style={styles.label}>{t('order.hours')}</Text>
            <Text style={styles.sub}>
              {size ? t('order.suggested', { count: suggestedHours(size, addons) }) : t('order.hoursHint')}
            </Text>
          </View>
          <Stepper
            value={hours}
            min={MIN_HOURS}
            max={MAX_HOURS}
            onChange={setHours}
            label={t('order.hours')}
            format={(h) => t('order.hoursShort', { count: h })}
          />
        </View>
      </Card>

      <Card style={{ gap: spacing.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showIncluded }}
          onPress={() => setShowIncluded((v) => !v)}
          style={styles.row}
        >
          <IconBadge name="checkCircle" />
          <View style={styles.flex}>
            <Text style={styles.label}>{t('order.included')}</Text>
            <Text style={styles.sub}>{t('order.includedHint')}</Text>
          </View>
          <Icon name={showIncluded ? 'chevronUp' : 'chevronDown'} color={colors.textMuted} />
        </Pressable>
        {showIncluded
          ? INCLUDED_SERVICES.map((id) => (
              <View key={id} style={styles.includedRow}>
                <Icon name="check" size={16} color={colors.primary} />
                <Text style={styles.includedText}>{t(`included.${id}`)}</Text>
              </View>
            ))
          : null}
      </Card>

      <View style={styles.section}>
        <SectionTitle hint={t('photos.hint')}>{t('photos.title')}</SectionTitle>
        <PhotoStrip photos={photos} onChange={setPhotos} />
      </View>

      <Field
        label={t('order.notes')}
        placeholder={t('order.notesPlaceholder')}
        value={notes}
        onChangeText={setNotes}
        multiline
      />

      <Text style={styles.note}>{t('order.paymentNote')}</Text>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  section: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dates: { gap: spacing.sm, paddingVertical: 2 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -spacing.xs },
  slot: { width: '33.333%', padding: spacing.xs },
  note: { fontSize: font.sm, color: colors.textMuted, lineHeight: 18 },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  sub: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  includedRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.xs },
  includedText: { flex: 1, fontSize: font.md, color: colors.text },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  priceCalc: { fontSize: font.sm, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  priceTotal: { fontSize: font.xl, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
});
