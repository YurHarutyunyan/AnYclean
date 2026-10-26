import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  ADDON_IDS,
  addonPrice,
  type Addons,
  APARTMENT_SIZES,
  type ApartmentSize,
  BASE_PRICES,
  calculatePrice,
  DEEP_EXTRA,
  formatAMD,
} from '@shared/pricing';
import { Text } from '@/components/Text';
import { DISTRICT_NAMES } from '@shared/districts';
import type { PaymentMethod } from '@shared/types';
import { MIN_ADDRESS_LENGTH } from '@shared/validation';
import { FormScreen } from '@/components/FormScreen';
import { Icon } from '@/components/Icon';
import { PhotoStrip } from '@/components/PhotoStrip';
import { Card, Chip, Field, IconBadge, Section } from '@/components/ui';
import { INCLUDED_SERVICES } from '@/data/catalog';
import { api, ApiError, type PhotoFile } from '@/lib/api';
import { isWeekend, slotsFor, slotToISO, upcomingDates } from '@/lib/dates';
import { useSlots } from '@/lib/useSlots';
import { errorMessage } from '@/lib/errorMessage';
import { selectionFeedback } from '@/lib/haptics';
import { enablePush } from '@/lib/push';
import { useDayLabel } from '@/lib/useDayLabel';
import { usePickedPlace } from '@/store/pickedPlace';
import { colors, continuous, font, radius, spacing, TOUCH_TARGET } from '@/theme';

export default function NewOrder() {
  const { t, i18n } = useTranslation();
  const dayLabel = useDayLabel();
  const place = usePickedPlace((s) => s.place);
  const setPlace = usePickedPlace((s) => s.set);

  const [address, setAddress] = useState('');
  const [details, setDetails] = useState('');
  const [payment, setPayment] = useState<PaymentMethod>('cash');
  const [cardAvailable, setCardAvailable] = useState(false);
  const [asap, setAsap] = useState(true);
  const dates = useMemo(() => upcomingDates().filter((d) => slotsFor(d).some((s) => s.available)), []);
  const [date, setDate] = useState(dates[0]);
  const [time, setTime] = useState<string | null>(null);
  const [size, setSize] = useState<ApartmentSize | null>(null);
  const [addons, setAddons] = useState<Addons>({ deep: false, windows: false });
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<PhotoFile[]>([]);
  const [showIncluded, setShowIncluded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scheduledAt = asap || !time ? null : slotToISO(date, time);
  const price = size ? calculatePrice({ size, addons, scheduledAt }) : null;

  // Free cleaners for this day and job come from the server; too-soon slots are closed here as well.
  // If the server can't be asked, every not-too-soon slot stays open: the server still checks on submit.
  const district = place?.district ?? null;
  const freeSlots = useSlots(
    asap ? null : { date, size, deep: addons.deep, windows: addons.windows, district },
  );
  const slots = slotsFor(date).map((s) => {
    if (freeSlots.failed) return s;
    const free = freeSlots.slots?.find((f) => f.time === s.time)?.available ?? false;
    return { ...s, available: s.available && free };
  });
  const noSlots = !asap && !freeSlots.loading && !slots.some((s) => s.available);
  // A picked time that is no longer free (another day, a longer job, another district) is dropped.
  if (time && !asap && !freeSlots.loading && !slots.find((s) => s.time === time)?.available) setTime(null);

  useEffect(() => {
    api
      .config()
      .then((c) => setCardAvailable(c.cardPayments))
      .catch(() => {});
  }, []);

  // A new form starts without a pin.
  useEffect(() => () => setPlace(null), [setPlace]);
  // A pin chosen on the map fills in the street (adjusting state during render, as React recommends).
  const [syncedPlace, setSyncedPlace] = useState(place);
  if (place !== syncedPlace) {
    setSyncedPlace(place);
    if (place?.address) setAddress(place.address);
  }

  const toggleAddon = (id: keyof Addons, on: boolean) => {
    selectionFeedback();
    setAddons({ ...addons, [id]: on });
  };
  const chooseDate = (d: string) => {
    setDate(d);
    if (time && !slotsFor(d).find((s) => s.time === time)?.available) setTime(null);
  };
  const retrySlots = () => {
    selectionFeedback();
    freeSlots.retry();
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
        address: [address.trim(), details.trim()].filter(Boolean).join(', '),
        location: place?.location ?? null,
        district: place?.district ?? null,
        scheduledAt,
        apartmentSize: size,
        deep: addons.deep,
        windows: addons.windows,
        notes: notes.trim(),
        paymentMethod: payment,
      });
      // Photos are a bonus: the order already exists, so a failed upload doesn't block it (the order screen says so).
      let photosFailed = false;
      for (const photo of photos) {
        await api.uploadPhoto(order.id, photo).catch((err) => {
          console.warn('Photo upload failed', err);
          photosFailed = true;
        });
      }
      // Card: the order screen opens the payment page right away, shows any error there and offers to pay again.
      router.replace({
        pathname: '/order/[id]',
        params: {
          id: String(order.id),
          ...(payment === 'card' ? { pay: '1' } : {}),
          ...(photosFailed ? { photos: 'failed' } : {}),
        },
      });
      // A good moment to offer notifications: the client now waits for a cleaner. Card orders ask after paying.
      if (payment === 'cash') enablePush({ ask: true });
    } catch (err) {
      // Someone took the time meanwhile: show what is free now.
      if (err instanceof ApiError && err.code === 'slot_unavailable') {
        setTime(null);
        freeSlots.retry();
      }
      setError(errorMessage(t, err));
      setSubmitting(false);
    }
  };

  return (
    <FormScreen
      title={t('order.title')}
      submitLabel={t('order.submitNoPrice')}
      onSubmit={submit}
      submitDisabled={!!missing}
      submitLoading={submitting}
      hint={error ?? missing ?? undefined}
      footerExtra={
        price ? (
          <View style={styles.priceRow}>
            <Text style={styles.priceCalc}>
              {t('order.durationValue', { count: price.hours })}
              {price.weekendSurcharge > 0 ? ` · ${t('order.weekendShort')}` : ''}
            </Text>
            <Text style={styles.priceTotal}>{formatAMD(price.total)}</Text>
          </View>
        ) : undefined
      }
    >
      <Section title={t('order.address')} hint={t('map.formHint')}>
        <Pressable
          accessibilityRole="button"
          accessibilityHint={place ? t('map.change') : undefined}
          onPress={() => router.push('/order/map')}
          style={({ pressed }) => [styles.pinRow, place && styles.pinRowSet, pressed && styles.pressed]}
        >
          <IconBadge name="location" tone={place ? 'solid' : 'soft'} />
          <View style={styles.flex}>
            <Text style={styles.label}>{place ? t('map.pinned') : t('map.pin')}</Text>
            <Text style={styles.sub} numberOfLines={2}>
              {place
                ? place.district
                  ? DISTRICT_NAMES[place.district][i18n.language as 'en' | 'hy' | 'ru']
                  : place.address
                : t('map.pinHint')}
            </Text>
          </View>
          {place ? <Text style={styles.pinAction}>{t('map.change')}</Text> : null}
          <Icon name="chevronRight" color={place ? colors.textMuted : colors.primary} />
        </Pressable>
        <Field
          label={t('map.street')}
          placeholder={t('order.addressPlaceholder')}
          value={address}
          onChangeText={setAddress}
          autoComplete="street-address"
          textContentType="fullStreetAddress"
        />
        <Field
          label={t('map.details')}
          placeholder={t('map.detailsPlaceholder')}
          value={details}
          onChangeText={setDetails}
        />
      </Section>

      <Section title={t('order.when')}>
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
              {slots.map((s) => (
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
            {freeSlots.loading ? (
              <Text style={styles.note} accessibilityLiveRegion="polite">
                {t('order.slotsLoading')}
              </Text>
            ) : freeSlots.failed ? (
              <View style={styles.row}>
                <Text style={[styles.note, styles.flex]} accessibilityLiveRegion="polite">
                  {t('order.slotsError')}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={retrySlots}
                  hitSlop={spacing.sm}
                  style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
                >
                  <Text style={styles.pinAction}>{t('order.slotsRetry')}</Text>
                </Pressable>
              </View>
            ) : noSlots ? (
              <Text style={styles.note} accessibilityLiveRegion="polite">
                {t('order.noSlots')}
              </Text>
            ) : null}
          </>
        )}
        {(!asap && isWeekend(date)) || (price?.weekendSurcharge ?? 0) > 0 ? (
          <Text style={styles.note}>{t('order.weekendNote')}</Text>
        ) : null}
      </Section>

      <Section title={t('order.size')} hint={t('order.sizeHint')}>
        <View style={styles.sizes}>
          {APARTMENT_SIZES.map((s) => (
            <View key={s} style={[styles.flex, s === 'studio' && styles.sizeWord]}>
              <Chip
                style={styles.sizeChip}
                label={t(`order.sizes.${s}`)}
                caption={formatAMD(BASE_PRICES[s]).replace(' ֏', '')}
                accessibilityLabel={`${t(`order.sizesLong.${s}`)}, ${formatAMD(BASE_PRICES[s])}`}
                selected={s === size}
                onPress={() => setSize(s)}
              />
            </View>
          ))}
        </View>

        <Card style={styles.extras}>
          {ADDON_IDS.map((id) => (
            <View key={id} style={styles.row}>
              <IconBadge name={id} tone={addons[id] ? 'solid' : 'soft'} />
              <View style={styles.flex}>
                <Text style={styles.label}>{t(`order.addons.${id}`)}</Text>
                <Text style={styles.sub}>
                  {size
                    ? `+${formatAMD(addonPrice(id, size))}`
                    : id === 'deep'
                      ? t('order.deepExtra', { percent: DEEP_EXTRA * 100 })
                      : `+${formatAMD(addonPrice(id, 'studio'))}`}
                </Text>
              </View>
              <Switch
                value={addons[id]}
                onValueChange={(on) => toggleAddon(id, on)}
                trackColor={{ true: colors.primary, false: colors.border }}
                thumbColor={colors.surface}
                {...{ activeThumbColor: colors.surface }}
                accessibilityLabel={t(`order.addons.${id}`)}
              />
            </View>
          ))}
          <View style={styles.divider} />
          <View style={styles.row}>
            <IconBadge name="clock" />
            <View style={styles.flex}>
              <Text style={styles.label}>{t('order.duration')}</Text>
              <Text style={styles.sub}>{price ? t('order.durationHint') : t('order.hoursHint')}</Text>
            </View>
            {price ? <Text style={styles.label}>{t('order.durationValue', { count: price.hours })}</Text> : null}
          </View>
          <View style={styles.divider} />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showIncluded }}
            onPress={() => setShowIncluded((v) => !v)}
            style={({ pressed }) => [styles.row, styles.toggleRow, pressed && styles.pressed]}
          >
            <IconBadge name="checkCircle" />
            <View style={styles.flex}>
              <Text style={styles.label}>{t('order.included')}</Text>
              <Text style={styles.sub}>{t('order.includedHint')}</Text>
            </View>
            <Icon name={showIncluded ? 'chevronUp' : 'chevronDown'} color={colors.textMuted} />
          </Pressable>
          {showIncluded ? (
            <View style={styles.included}>
              {INCLUDED_SERVICES.map((id) => (
                <View key={id} style={styles.includedRow}>
                  <Icon name="check" size={16} color={colors.primary} />
                  <Text style={styles.includedText}>{t(`included.${id}`)}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Card>
      </Section>

      <Section title={t('photos.title')} hint={t('photos.hint')}>
        <PhotoStrip photos={photos} onChange={setPhotos} />
        <Field
          label={t('order.notes')}
          placeholder={t('order.notesPlaceholder')}
          value={notes}
          onChangeText={setNotes}
          multiline
        />
      </Section>

      <Section title={t('payment.title')}>
        {cardAvailable ? (
          <View style={styles.row}>
            <View style={styles.flex}>
              <Chip label={t('payment.cash')} selected={payment === 'cash'} onPress={() => setPayment('cash')} />
            </View>
            <View style={styles.flex}>
              <Chip label={t('payment.card')} selected={payment === 'card'} onPress={() => setPayment('card')} />
            </View>
          </View>
        ) : null}
        <Text style={styles.note}>{payment === 'card' ? t('payment.cardNote') : t('order.paymentNote')}</Text>
      </Section>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dates: { gap: spacing.sm, paddingVertical: 2 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -spacing.xs },
  slot: { width: '33.333%', padding: spacing.xs },
  note: { fontSize: font.sm, color: colors.textMuted, lineHeight: 18 },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  sub: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  // Five sizes share one row, so these chips trade side padding for room for "Studio" in Armenian and Russian.
  sizes: { flexDirection: 'row', gap: spacing.xs + 2 },
  sizeChip: { paddingHorizontal: spacing.xs },
  // "Studio" is the one word among numbers; it gets the room it needs in every language.
  sizeWord: { flex: 1.6 },
  extras: { gap: spacing.lg, marginTop: spacing.xs },
  toggleRow: { minHeight: TOUCH_TARGET },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  included: { gap: spacing.sm, marginTop: -spacing.xs },
  includedRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingLeft: spacing.sm },
  includedText: { flex: 1, fontSize: font.md, lineHeight: 20, color: colors.text, marginTop: -2 },
  pinRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    ...continuous,
  },
  pinRowSet: { borderStyle: 'solid', borderWidth: 1, borderColor: colors.border },
  pinAction: { fontSize: font.sm, fontWeight: '600', color: colors.primary },
  retry: { minHeight: TOUCH_TARGET, justifyContent: 'center' },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  priceCalc: { fontSize: font.sm, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  priceTotal: { fontSize: font.xl, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
});
