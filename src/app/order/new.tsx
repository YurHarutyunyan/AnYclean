import { router, useLocalSearchParams } from 'expo-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  ADDON_IDS,
  type AddonId,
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
import { REPEAT_CREATE_DAYS_AHEAD, REPEAT_EVERY_DAYS, type RepeatEvery } from '@shared/policy';
import type { CreateOrderBody, FavouriteCleaner, PaymentMethod, PromoCheck } from '@shared/types';
import { MIN_ADDRESS_LENGTH } from '@shared/validation';
import { FormScreen } from '@/components/FormScreen';
import { Icon } from '@/components/Icon';
import { PhotoStrip } from '@/components/PhotoStrip';
import { PreferredCleaner } from '@/components/PreferredCleaner';
import { SlotPicker } from '@/components/SlotPicker';
import { Button } from '@/components/Button';
import { errorMessage } from '@/lib/errorMessage';
import { Card, Chip, Field, IconBadge, Section } from '@/components/ui';
import { INCLUDED_SERVICES } from '@/data/catalog';
import { api, ApiError, type PhotoFile } from '@/lib/api';
import { bookableDates, isWeekend, slotToISO } from '@/lib/dates';
import { selectionFeedback } from '@/lib/haptics';
import { placeLabel } from '@/lib/orderFormat';
import { enablePush } from '@/lib/push';
import { usePickedPlace } from '@/store/pickedPlace';
import { colors, continuous, font, radius, spacing, TOUCH_TARGET } from '@/theme';

/** A random key for one booking attempt. */
const newKey = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

/** Numbered lines under `order.addonInfo.<add-on>` that say what the add-on includes. */
const ADDON_INFO: Record<AddonId, number[]> = { deep: [1, 2, 3, 4, 5, 6], windows: [1, 2, 3, 4] };

export default function NewOrder() {
  const { t, i18n } = useTranslation();
  // `from`: "Book again" on a finished order fills the form with that order's address and job.
  const { from } = useLocalSearchParams<{ from?: string }>();
  const place = usePickedPlace((s) => s.place);
  const setPlace = usePickedPlace((s) => s.set);

  const [address, setAddress] = useState('');
  const [details, setDetails] = useState('');
  const [payment, setPayment] = useState<PaymentMethod>('cash');
  const [cardAvailable, setCardAvailable] = useState(false);
  const [asap, setAsap] = useState(true);
  const [date, setDate] = useState(() => bookableDates()[0]);
  const [time, setTime] = useState<string | null>(null);
  const [repeat, setRepeat] = useState<RepeatEvery | null>(null);
  // Bumped to ask for free times again after the server said the picked one was just taken.
  const [slotsRefresh, setSlotsRefresh] = useState(0);
  const [size, setSize] = useState<ApartmentSize | null>(null);
  const [addons, setAddons] = useState<Addons>({ deep: false, windows: false });
  const [notes, setNotes] = useState('');
  // The client's favourites and which one is asked first (null: any cleaner). "Book again" preselects the earlier one.
  const [favourites, setFavourites] = useState<FavouriteCleaner[]>([]);
  const [preferred, setPreferred] = useState<number | null>(null);
  const [photos, setPhotos] = useState<PhotoFile[]>([]);
  const [showIncluded, setShowIncluded] = useState(false);
  // Which add-on's list of what it includes is open.
  const [addonInfo, setAddonInfo] = useState<AddonId | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [promoCode, setPromoCode] = useState('');
  const [promo, setPromo] = useState<PromoCheck | null>(null);
  const [promoError, setPromoError] = useState<unknown>(null);
  const [promoChecking, setPromoChecking] = useState(false);
  // Fields the client has changed: "Book again" fills in only the others, whenever its order arrives.
  const touched = useRef(new Set<string>());
  const touch = (field: string) => void touched.current.add(field);
  const changePreferred = (v: number | null) => {
    touch('preferred');
    setPreferred(v);
  };
  const changeAddress = (v: string) => {
    touch('address');
    setAddress(v);
  };
  const changeNotes = (v: string) => {
    touch('notes');
    setNotes(v);
  };
  const changeSize = (v: ApartmentSize) => {
    touch('size');
    setSize(v);
  };
  const changeAsap = (v: boolean) => {
    touch('asap');
    setAsap(v);
  };
  const changePayment = (v: PaymentMethod) => {
    touch('payment');
    setPayment(v);
  };
  // Sent with the booking; kept for a retry of the same one (e.g. after a timeout), so it can't be created twice.
  const attempt = useRef<{ key: string; body: string } | null>(null);

  const scheduledAt = asap || !time ? null : slotToISO(date, time);
  const price = size ? calculatePrice({ size, addons, scheduledAt }) : null;
  // The checked code counts while the price it was checked against still holds (a size or extra changed: apply again).
  const appliedPromo = promo && price && promo.originalTotal === price.total ? promo : null;
  const changePromoCode = (v: string) => {
    setPromoCode(v);
    setPromo(null);
    setPromoError(null);
  };
  const applyPromo = async () => {
    if (!size || !promoCode.trim() || promoChecking) return;
    setPromoChecking(true);
    setPromoError(null);
    try {
      setPromo(await api.checkPromo({ promoCode: promoCode.trim(), apartmentSize: size, deep: addons.deep, windows: addons.windows, scheduledAt }));
    } catch (err) {
      setPromo(null);
      setPromoError(err);
    } finally {
      setPromoChecking(false);
    }
  };
  // A card order copied by "Book again" turns into cash when card payments are off.
  const paymentMethod: PaymentMethod = cardAvailable ? payment : 'cash';
  const district = place?.district ?? null;
  // Only a current favourite counts (she may have been removed since the earlier order).
  const preferredCleaner = favourites.find((f) => f.id === preferred) ?? null;

  useEffect(() => {
    if (!from) return;
    let current = true;
    api
      .getOrder(Number(from))
      .then((o) => {
        if (!current) return;
        const mine = touched.current;
        // A pin picked on the map already filled in the street: that counts as the client's own.
        const picked = usePickedPlace.getState().place;
        const addressOwn = mine.has('address') || !!picked;
        // Without an address of its own the pin would overwrite one the client has typed.
        if (o.location && !picked) {
          setPlace({ location: o.location, address: addressOwn ? '' : o.address, district: o.district, city: o.city });
        }
        if (!addressOwn) setAddress(o.address);
        if (!mine.has('size')) setSize(o.apartmentSize);
        if (!mine.has('addons')) setAddons({ deep: o.deep, windows: o.windows });
        if (!mine.has('notes')) setNotes(o.notes);
        if (!mine.has('payment')) setPayment(o.paymentMethod);
        // Booking the same cleaning again is the moment to make it a repeat, which needs a time.
        if (!mine.has('asap')) setAsap(false);
        if (!mine.has('preferred')) setPreferred(o.cleaner?.id ?? null);
      })
      .catch(() => {}); // Nothing filled in: the client fills the form as usual.
    return () => {
      current = false;
    };
  }, [from, setPlace]);

  useEffect(() => {
    api
      .favourites()
      .then(setFavourites)
      .catch(() => {}); // No chips: the order is for any cleaner, as before.
  }, []);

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
    touch('addons');
    setAddons({ ...addons, [id]: on });
  };

  const missing = !size
    ? t('order.needSize')
    : address.trim().length < MIN_ADDRESS_LENGTH
      ? t('order.needAddress')
      : !asap && !time
        ? t('order.needTime')
        : null;

  const submit = async () => {
    if (missing || !size || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const body: CreateOrderBody = {
        address: [address.trim(), details.trim()].filter(Boolean).join(', '),
        location: place?.location ?? null,
        district: place?.district ?? null,
        city: place?.city ?? null,
        scheduledAt,
        apartmentSize: size,
        deep: addons.deep,
        windows: addons.windows,
        notes: notes.trim(),
        paymentMethod,
        repeatEvery: asap ? null : repeat,
        ...(preferredCleaner ? { preferredCleanerId: preferredCleaner.id } : {}),
        ...(appliedPromo ? { promoCode: appliedPromo.code } : {}),
      };
      const json = JSON.stringify(body);
      if (attempt.current?.body !== json) attempt.current = { key: newKey(), body: json };
      const order = await api.createOrder(body, attempt.current.key);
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
          ...(paymentMethod === 'card' ? { pay: '1' } : {}),
          ...(photosFailed ? { photos: 'failed' } : {}),
        },
      });
      // A good moment to offer notifications: the client now waits for a cleaner. Card orders ask after paying.
      if (paymentMethod === 'cash') enablePush({ ask: true });
    } catch (err) {
      // Someone took the time meanwhile: show what is free now.
      if (err instanceof ApiError && err.code === 'slot_unavailable') {
        setTime(null);
        setSlotsRefresh((n) => n + 1);
      }
      setError(err);
      setSubmitting(false);
    }
  };

  return (
    <FormScreen
      title={from ? t('order.titleAgain') : t('order.title')}
      submitLabel={t('order.submitNoPrice')}
      onSubmit={submit}
      submitDisabled={!!missing}
      submitLoading={submitting}
      error={error}
      hint={missing ?? undefined}
      footerExtra={
        price ? (
          <View style={styles.priceRow}>
            <Text style={styles.priceCalc}>
              {t('order.durationValue', { count: price.hours })}
              {price.weekendSurcharge > 0 ? ` · ${t('order.weekendShort')}` : ''}
            </Text>
            <Text style={styles.priceTotal}>{formatAMD(appliedPromo?.total ?? price.total)}</Text>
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
              {place ? placeLabel(place.district, place.city, i18n.language) || place.address : t('map.pinHint')}
            </Text>
          </View>
          {place ? <Text style={styles.pinAction}>{t('map.change')}</Text> : null}
          <Icon name="chevronRight" color={place ? colors.textMuted : colors.primary} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityHint={t('map.useMyLocationHint')}
          onPress={() => router.push({ pathname: '/order/map', params: { locate: '1' } })}
          hitSlop={4}
          style={({ pressed }) => [styles.myLocation, pressed && styles.pressed]}
        >
          <Icon name="location" size={18} color={colors.primary} />
          <Text style={styles.myLocationText}>{t('map.useMyLocation')}</Text>
        </Pressable>
        <Field
          label={t('map.street')}
          placeholder={t('order.addressPlaceholder')}
          value={address}
          onChangeText={changeAddress}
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

      {favourites.length > 0 ? (
        <Section title={t('favourites.prefer')}>
          <PreferredCleaner favourites={favourites} value={preferredCleaner?.id ?? null} onChange={changePreferred} />
        </Section>
      ) : null}

      <Section title={t('order.when')}>
        <View style={styles.row}>
          <View style={styles.flex}>
            <Chip label={t('order.asap')} selected={asap} onPress={() => changeAsap(true)} />
          </View>
          <View style={styles.flex}>
            <Chip label={t('order.schedule')} selected={!asap} onPress={() => changeAsap(false)} />
          </View>
        </View>
        {asap ? (
          <Text style={styles.note}>{t('order.asapHint')}</Text>
        ) : (
          <>
            <SlotPicker
              date={date}
              onDateChange={setDate}
              time={time}
              onTimeChange={setTime}
              job={{ size, deep: addons.deep, windows: addons.windows, district, preferred: preferredCleaner?.id }}
              refreshKey={slotsRefresh}
              noSlotsText={t('order.noSlots')}
            />
            {preferredCleaner ? (
              <View style={styles.row}>
                <Text style={[styles.note, styles.flex]}>{t('favourites.slotsNote', { name: preferredCleaner.name })}</Text>
                <Chip label={t('favourites.anyone')} onPress={() => changePreferred(null)} />
              </View>
            ) : null}
            <View style={styles.repeat}>
              <Text style={styles.label}>{t('repeat.title')}</Text>
              <View style={styles.row}>
                <View style={styles.flex}>
                  <Chip label={t('repeat.once')} selected={repeat === null} onPress={() => setRepeat(null)} />
                </View>
                {REPEAT_EVERY_DAYS.map((n) => (
                  <View key={n} style={styles.flex}>
                    <Chip label={t(`repeat.every${n}`)} selected={repeat === n} onPress={() => setRepeat(n)} />
                  </View>
                ))}
              </View>
              {repeat ? <Text style={styles.note}>{t('repeat.hint', { count: REPEAT_CREATE_DAYS_AHEAD })}</Text> : null}
            </View>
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
                onPress={() => changeSize(s)}
              />
            </View>
          ))}
        </View>

        <Card style={styles.extras}>
          {ADDON_IDS.map((id) => (
            <Fragment key={id}>
            <View style={styles.row}>
              <IconBadge name={id} tone={addons[id] ? 'solid' : 'soft'} />
              <View style={styles.flex}>
                <View style={styles.labelRow}>
                  <Text style={styles.label}>{t(`order.addons.${id}`)}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('order.addonInfoLabel', { name: t(`order.addons.${id}`) })}
                    accessibilityState={{ expanded: addonInfo === id }}
                    hitSlop={12}
                    onPress={() => setAddonInfo((open) => (open === id ? null : id))}
                    style={({ pressed }) => [styles.infoButton, pressed && styles.pressed]}
                  >
                    <Icon name="info" size={18} color={addonInfo === id ? colors.primary : colors.textMuted} />
                  </Pressable>
                </View>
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
            {addonInfo === id ? (
              <View style={styles.included}>
                {ADDON_INFO[id].map((n) => (
                  <View key={n} style={styles.includedRow}>
                    <Icon name="check" size={16} color={colors.primary} />
                    <Text style={styles.includedText}>{t(`order.addonInfo.${id}.${n}`)}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            </Fragment>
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
          onChangeText={changeNotes}
          multiline
        />
      </Section>

      <Section title={t('payment.title')}>
        {cardAvailable ? (
          <View style={styles.row}>
            <View style={styles.flex}>
              <Chip
                label={t('payment.cash')}
                selected={paymentMethod === 'cash'}
                onPress={() => changePayment('cash')}
              />
            </View>
            <View style={styles.flex}>
              <Chip
                label={t('payment.card')}
                selected={paymentMethod === 'card'}
                onPress={() => changePayment('card')}
              />
            </View>
          </View>
        ) : null}
        <Text style={styles.note}>{paymentMethod === 'card' ? t('payment.cardNote') : t('order.paymentNote')}</Text>
        <Field
          label={t('promo.label')}
          placeholder={t('promo.placeholder')}
          value={promoCode}
          onChangeText={changePromoCode}
          autoCapitalize="characters"
          autoCorrect={false}
          error={promoError ? errorMessage(t, promoError) : undefined}
          hint={
            appliedPromo
              ? `${t('promo.applied', { code: appliedPromo.code, saving: formatAMD(appliedPromo.discount) })}. ${t('promo.youPay', { total: formatAMD(appliedPromo.total) })}`
              : undefined
          }
        />
        <Button
          label={t('promo.apply')}
          variant="secondary"
          onPress={applyPromo}
          disabled={!size || !promoCode.trim()}
          loading={promoChecking}
        />
      </Section>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  myLocation: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    alignSelf: 'flex-start',
    minHeight: TOUCH_TARGET,
  },
  myLocationText: { fontSize: font.md, fontWeight: '600', color: colors.primary },
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  repeat: { gap: spacing.sm, marginTop: spacing.sm },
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
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  infoButton: { padding: 2 },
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
  priceRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  priceCalc: { fontSize: font.sm, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  priceTotal: { fontSize: font.xl, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
});
