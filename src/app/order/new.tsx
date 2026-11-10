import { router, useLocalSearchParams } from 'expo-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Pressable, type ScrollViewInstance, StyleSheet, Switch, View } from 'react-native';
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
  formatAMD,
} from '@shared/pricing';
import { AreaNote } from '@/components/AreaNote';
import { areaInitial, type AreaRange, areaValue, FlatAreaPicker } from '@/components/FlatAreaPicker';
import { Text } from '@/components/Text';
import { REPEAT_CREATE_DAYS_AHEAD, REPEAT_EVERY_DAYS, type RepeatEvery } from '@shared/policy';
import type { CreateOrderBody, FavouriteCleaner, PaymentMethod, SavedCard } from '@shared/types';
import { isValidPhone, MIN_ADDRESS_LENGTH } from '@shared/validation';
import { FormScreen } from '@/components/FormScreen';
import { Icon } from '@/components/Icon';
import { PreferredCleaner } from '@/components/PreferredCleaner';
import { SlotPicker } from '@/components/SlotPicker';
import { TrackMap } from '@/components/TrackMap';
import { Card, Chip, Field, IconBadge, Section } from '@/components/ui';
import { INCLUDED_SERVICES } from '@/data/catalog';
import { api, ApiError } from '@/lib/api';
import { bookableDates, isWeekend, slotToISO } from '@/lib/dates';
import { selectionFeedback } from '@/lib/haptics';
import { placeLabel } from '@/lib/orderFormat';
import { ADDON_INFO, NOT_INCLUDED } from '@/lib/services';
import { enablePush } from '@/lib/push';
import { useAuth } from '@/store/authStore';
import { useOrderDraft } from '@/store/orderDraft';
import { usePickedPlace } from '@/store/pickedPlace';
import { continuous, font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

/** A random key for one booking attempt. */
const newKey = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

type FormPart = 'size' | 'area' | 'address' | 'phone' | 'time';
/** What the footer says while a part is missing, in the order they are checked. */
const NEED: Record<FormPart, string> = {
  size: 'order.needSize',
  area: 'order.needArea',
  address: 'order.needAddress',
  phone: 'order.needPhone',
  time: 'order.needTime',
};

export default function NewOrder() {
  const colors = useColors();
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  // `from`: "Book again" on a finished order fills the form with that order's address and job.
  // `service=general`: a general cleaning (the deep clean is part of it, not a toggle).
  const { from, service } = useLocalSearchParams<{ from?: string; service?: string }>();
  const place = usePickedPlace((s) => s.place);
  const setPlace = usePickedPlace((s) => s.set);

  const user = useAuth((s) => s.user);
  // A guest who pressed Book and signed in comes back to what they had filled in.
  const [saved] = useState(() => (useAuth.getState().user ? useOrderDraft.getState().fresh() : null));

  const [address, setAddress] = useState(saved?.address ?? '');
  const [details, setDetails] = useState(saved?.details ?? '');
  const [savedCard, setSavedCard] = useState<SavedCard | null>(null);
  const [payment, setPayment] = useState<PaymentMethod>(saved?.payment ?? 'cash');
  const [cardAvailable, setCardAvailable] = useState(false);
  const [asap, setAsap] = useState(saved?.asap ?? true);
  const [date, setDate] = useState(() => saved?.date ?? bookableDates()[0]);
  const [time, setTime] = useState<string | null>(saved?.time ?? null);
  const [repeat, setRepeat] = useState<RepeatEvery | null>(saved?.repeat ?? null);
  // Bumped to ask for free times again after the server said the picked one was just taken.
  const [slotsRefresh, setSlotsRefresh] = useState(0);
  const [size, setSize] = useState<ApartmentSize | null>(saved?.size ?? null);
  // The area: a picked range, or the exact m² typed beside it (which wins).
  const [areaRange, setAreaRange] = useState<AreaRange | null>(saved?.areaRange ?? null);
  const [area, setArea] = useState(saved?.area ?? '');
  const [general, setGeneral] = useState(saved?.general ?? service === 'general');
  const [windows, setWindows] = useState(saved?.windows ?? false);
  const [notes, setNotes] = useState(saved?.notes ?? '');
  // The note starts collapsed; a restored or typed note keeps it open.
  const [notesOpen, setNotesOpen] = useState(false);
  const showNotes = notesOpen || notes !== '';
  // The contact number the cleaner and dispatcher call: the draft's, else the account's, until the client edits it.
  const [phoneEdit, setPhoneEdit] = useState<string | null>(saved?.phone ?? null);
  const phone = phoneEdit ?? user?.phone ?? '';
  // The client's favourites and which one is asked first (null: any cleaner). "Book again" preselects the earlier one.
  const [favourites, setFavourites] = useState<FavouriteCleaner[]>([]);
  const [preferred, setPreferred] = useState<number | null>(saved?.preferred ?? null);
  const [showIncluded, setShowIncluded] = useState(false);
  // Which add-on's list of what it includes is open.
  const [addonInfo, setAddonInfo] = useState<AddonId | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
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
  const changeArea = (v: string) => {
    touch('area');
    setArea(v);
  };
  const changeAreaRange = (v: AreaRange) => {
    touch('area');
    setAreaRange(v);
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
  const addons: Addons = { deep: general, windows };
  const areaPick = areaValue(areaRange, area);
  const areaM2 = areaPick.areaM2;
  const price = size ? calculatePrice({ size, areaM2, addons, scheduledAt }) : null;
  // A card order copied by "Book again" turns into cash when card payments are off.
  const paymentMethod: PaymentMethod = cardAvailable ? payment : 'cash';
  const district = place?.district ?? null;
  // Only a current favourite counts (she may have been removed since the earlier order).
  const preferredCleaner = favourites.find((f) => f.id === preferred) ?? null;

  useEffect(() => {
    if (!from || !user) return;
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
        if (!mine.has('area') && o.areaM2) {
          const initial = areaInitial(o.areaM2, o.areaExact !== false);
          setAreaRange(initial.range);
          setArea(initial.text);
        }
        if (!mine.has('addons')) setWindows(o.windows);
        // The earlier order decides which service it is, unless the link named one.
        if (!service) setGeneral(o.deep);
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
  }, [from, service, setPlace, user]);

  // Favourites need an account: a guest sees no chips (and gets them once signed in).
  useEffect(() => {
    if (!user) return;
    api
      .favourites()
      .then(setFavourites)
      .catch(() => {}); // No chips: the order is for any cleaner, as before.
  }, [user]);

  // The restored pin; and once signed in the draft has done its job.
  useEffect(() => {
    // Its street is already in the address field (maybe edited since), so the pin comes back without one.
    if (saved?.place) setPlace({ ...saved.place, address: '' });
  }, [saved, setPlace]);
  useEffect(() => {
    if (user) useOrderDraft.getState().clear();
  }, [user]);

  useEffect(() => {
    api
      .config()
      .then((c) => setCardAvailable(c.cardPayments))
      .catch(() => {});
  }, []);
  // A saved card pays the order at once; guests have none.
  useEffect(() => {
    if (!user) return;
    api
      .getCard()
      .then((r) => setSavedCard(r.card))
      .catch(() => {});
  }, [user]);

  // A new form starts without a pin.
  useEffect(() => () => setPlace(null), [setPlace]);
  // A pin chosen on the map fills in the street (adjusting state during render, as React recommends).
  const [syncedPlace, setSyncedPlace] = useState(place);
  if (place !== syncedPlace) {
    setSyncedPlace(place);
    if (place?.address) setAddress(place.address);
  }

  const toggleWindows = (on: boolean) => {
    selectionFeedback();
    touch('addons');
    setWindows(on);
  };

  // The first thing still missing, and the section it is in.
  const lacking: FormPart | null = !size
    ? 'size'
    : areaM2 === null
      ? 'area'
      : address.trim().length < MIN_ADDRESS_LENGTH
      ? 'address'
      : !isValidPhone(phone)
        ? 'phone'
        : !asap && !time
          ? 'time'
          : null;
  const missing = lacking ? t(NEED[lacking]) : null;

  // Where each section sits in the form, so tapping the grey Order button can scroll to what is missing.
  const scroll = useRef<ScrollViewInstance>(null);
  const tops = useRef<Partial<Record<FormPart, number>>>({});
  const showMissing = () => {
    const y = lacking ? tops.current[lacking] : undefined;
    if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - spacing.lg), animated: true });
  };

  const submit = async () => {
    if (missing || !size || areaM2 === null || submitting) return;
    // Anyone can fill in the form and see prices; the account is asked for only now. The form is kept for after.
    if (!user) {
      useOrderDraft.getState().save({
        address, details, payment, asap, date, time, repeat, size, area, areaRange, general, windows, notes, phone, preferred, place,
      });
      router.push('/login');
      return;
    }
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
        areaM2,
        areaExact: areaPick.exact,
        deep: addons.deep,
        windows: addons.windows,
        notes: notes.trim(),
        phone: phone.trim(),
        paymentMethod,
        repeatEvery: asap ? null : repeat,
        ...(preferredCleaner ? { preferredCleanerId: preferredCleaner.id } : {}),
      };
      const json = JSON.stringify(body);
      if (attempt.current?.body !== json) attempt.current = { key: newKey(), body: json };
      const order = await api.createOrder(body, attempt.current.key);
      // Card: the order screen opens the payment page right away, shows any error there and offers to pay again.
      router.replace({
        pathname: '/order/[id]',
        params: {
          id: String(order.id),
          ...(paymentMethod === 'card' ? { pay: '1' } : {}),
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
      title={
        from
          ? t(general ? 'order.titleAgainGeneral' : 'order.titleAgain')
          : t(general ? 'order.titleGeneral' : 'order.title')
      }
      submitLabel={t('order.submitNoPrice')}
      onSubmit={submit}
      submitDisabled={!!missing}
      onDisabledSubmit={showMissing}
      scrollRef={scroll}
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
            <Text style={styles.priceTotal}>{formatAMD(price.total)}</Text>
          </View>
        ) : undefined
      }
    >
      <Section
        title={t('order.size')}
        hint={t('order.sizeHint')}
        // The area field is in this section too.
        onLayout={(e) => (tops.current.size = tops.current.area = e.nativeEvent.layout.y)}
      >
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
        <FlatAreaPicker range={areaRange} text={area} onRange={changeAreaRange} onText={changeArea} />
        <Text style={styles.note}>{t('order.areaHint')}</Text>
        {size && areaM2 ? <AreaNote size={size} areaM2={areaM2} /> : null}

        <Card style={styles.extras}>
          {general ? (
            <View style={styles.row}>
              <IconBadge name="deep" tone="solid" />
              <View style={styles.flex}>
                <Text style={styles.label}>{t('order.addons.deep')}</Text>
                <Text style={styles.sub}>{size ? `+${formatAMD(addonPrice('deep', size, areaM2))}` : t('order.generalIncluded')}</Text>
              </View>
            </View>
          ) : null}
          {ADDON_IDS.filter((id) => id !== 'deep').map((id) => (
            <Fragment key={id}>
            <View style={styles.row}>
              <IconBadge name={id} tone={windows ? 'solid' : 'soft'} />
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
                  {`+${formatAMD(addonPrice(id, size ?? 'studio'))}`}
                </Text>
              </View>
              <Switch
                value={windows}
                onValueChange={toggleWindows}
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
              {general ? (
                <>
                  <Text style={styles.label}>{t('services.general.plus')}</Text>
                  {ADDON_INFO.deep.map((n) => (
                    <View key={n} style={styles.includedRow}>
                      <Icon name="check" size={16} color={colors.primary} />
                      <Text style={styles.includedText}>{t(`order.addonInfo.deep.${n}`)}</Text>
                    </View>
                  ))}
                </>
              ) : null}
              <Text style={styles.label}>{t('notIncluded.title')}</Text>
              {NOT_INCLUDED[general ? 'general' : 'cleaning'].map((n) => (
                <View key={n} style={styles.includedRow}>
                  <Icon name="close" size={16} color={colors.textMuted} />
                  <Text style={styles.includedText}>{t(`notIncluded.${general ? 'general' : 'cleaning'}.${n}`)}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Card>
      </Section>

      <Section title={t('order.when')} onLayout={(e) => (tops.current.time = e.nativeEvent.layout.y)}>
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
              job={{ size, areaM2, deep: addons.deep, windows: addons.windows, district, preferred: preferredCleaner?.id }}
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

      <Section title={t('order.address')} hint={t('map.formHint')} onLayout={(e) => (tops.current.address = e.nativeEvent.layout.y)}>
        {place?.location ? (
          // The picked spot, so the client sees where the pin is without opening the map; tap to move it.
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('map.change')}
            onPress={() => router.push('/order/map')}
            style={({ pressed }) => [styles.mapPreview, pressed && styles.pressed]}
          >
            <View style={styles.flex} pointerEvents="none">
              {/* Keyed by the spot: the map page is built once, so a new pin needs a new page. */}
              <TrackMap
                key={`${place.location.lat},${place.location.lng}`}
                home={place.location}
                cleaner={null}
                lang={i18n.language}
              />
            </View>
          </Pressable>
        ) : null}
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

      <Section title={t('order.phoneTitle')} onLayout={(e) => (tops.current.phone = e.nativeEvent.layout.y)}>
        <Field
          label={t('auth.phone')}
          placeholder={t('auth.phonePlaceholder')}
          value={phone}
          onChangeText={setPhoneEdit}
          error={phone.trim() && !isValidPhone(phone) ? t('errors.invalid_phone') : undefined}
          hint={t('order.phoneHint')}
          keyboardType="phone-pad"
          autoComplete="tel"
          textContentType="telephoneNumber"
        />
      </Section>

      {favourites.length > 0 ? (
        <Section title={t('favourites.prefer')}>
          <PreferredCleaner favourites={favourites} value={preferredCleaner?.id ?? null} onChange={changePreferred} />
        </Section>
      ) : null}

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
                label={savedCard ? t('card.orderCard', { last4: savedCard.last4 }) : t('payment.card')}
                selected={paymentMethod === 'card'}
                onPress={() => changePayment('card')}
              />
            </View>
          </View>
        ) : null}
        <Text style={styles.note}>
          {paymentMethod === 'card' ? (savedCard ? t('card.orderNote') : t('payment.cardNote')) : t('order.paymentNote')}
        </Text>
        {cardAvailable && user && !savedCard ? (
          <Pressable
            accessibilityRole="link"
            onPress={() => router.push('/profile')}
            style={styles.cardLink}
          >
            <Text style={styles.cardLinkText}>{t('card.addInProfile')}</Text>
          </Pressable>
        ) : null}
      </Section>

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: showNotes }}
        onPress={() => setNotesOpen((v) => !v)}
        style={({ pressed }) => [styles.row, styles.toggleRow, pressed && styles.pressed]}
      >
        <IconBadge name="edit" />
        <View style={styles.flex}>
          <Text style={styles.label}>{t('order.addNote')}</Text>
        </View>
        <Icon name={showNotes ? 'chevronUp' : 'chevronDown'} color={colors.textMuted} />
      </Pressable>
      {showNotes ? (
        <Section title={t('order.notesTitle')} hint={t('order.notesHint')}>
          <Field
            label={t('order.notes')}
            placeholder={t('order.notesPlaceholder')}
            value={notes}
            onChangeText={changeNotes}
            multiline
          />
        </Section>
      ) : null}
    </FormScreen>
  );
}

const useStyles = makeStyles((colors) => ({
  cardLink: { minHeight: TOUCH_TARGET, justifyContent: 'center' },
  cardLinkText: { fontSize: font.md, fontWeight: '600', color: colors.primary },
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
  mapPreview: {
    height: 160,
    borderRadius: radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    ...continuous,
  },
  pinRowSet: { borderStyle: 'solid', borderWidth: 1, borderColor: colors.border },
  pinAction: { fontSize: font.sm, fontWeight: '600', color: colors.primary },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  priceCalc: { fontSize: font.sm, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  priceTotal: { fontSize: font.xl, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
}));
