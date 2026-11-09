// Full-screen map: the client moves the map under the pin to the exact entrance. With ?locate=1 ("Use my current
// location" on the order form) it starts at the phone's position; with ?target=home a cleaner sets her home pin.
import * as ExpoLocation from 'expo-location';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import {
  type District,
  districtFromText,
  isInArmenia,
  type Location,
  provinceFromText,
} from '@shared/districts';
import { MIN_ADDRESS_LENGTH } from '@shared/validation';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { MapPicker } from '@/components/MapPicker';
import { Text } from '@/components/Text';
import { Field, IconBadge } from '@/components/ui';
import { placeLabel } from '@/lib/orderFormat';
import { YEREVAN_CENTER } from '@/lib/mapHtml';
import { usePickedPlace } from '@/store/pickedPlace';
import { continuous, font, makeStyles, radius, shadow, spacing, useColors } from '@/theme';

/** How close (in degrees, about a metre) a looked-up place must be to the pin to count as the same spot. */
const SAME_SPOT = 1e-5;

export default function MapScreen() {
  const colors = useColors();
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { locate, target } = useLocalSearchParams<{ locate?: string; target?: string }>();
  const forHome = target === 'home';
  const previous = usePickedPlace((s) => (forHome ? s.home : s.place));
  const setPlace = usePickedPlace((s) => (forHome ? s.setHome : s.set));
  const [initial] = useState<Location>(previous?.location ?? YEREVAN_CENTER);
  const [center, setCenter] = useState<Location>(initial);
  // The latest pin position, read when an address arrives: a slow lookup for an earlier spot must not win.
  const centerRef = useRef<Location>(initial);
  const [address, setAddress] = useState(previous?.address ?? '');
  const [district, setDistrict] = useState<District | null>(previous?.district ?? null);
  const [city, setCity] = useState<string | null>(previous?.city ?? null);
  const [resolving, setResolving] = useState(true);
  // The address lookup failed (e.g. no connection), as opposed to finding nothing under the pin.
  const [lookupFailed, setLookupFailed] = useState(false);
  // Typed by hand when no address could be found for the pin (no connection, or nothing under it).
  const [manualAddress, setManualAddress] = useState('');
  const [recenter, setRecenter] = useState<Location | null>(null);
  const [locating, setLocating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const findMe = async () => {
    setNotice(null);
    setLocating(true);
    try {
      const { granted } = await ExpoLocation.requestForegroundPermissionsAsync();
      if (!granted) {
        setNotice(t('map.locationDenied'));
        return;
      }
      const { coords } = await ExpoLocation.getCurrentPositionAsync({ accuracy: ExpoLocation.Accuracy.High });
      setRecenter({ lat: coords.latitude, lng: coords.longitude });
    } catch {
      setNotice(t('map.locationFailed'));
    } finally {
      setLocating(false);
    }
  };

  // Opened from "Use my current location": find the phone once, when the screen first shows.
  const located = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (locate !== '1' || located.current) return;
      located.current = true;
      findMe();
      // findMe only reads stable setters and t; run once.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [locate]),
  );

  const confirm = () => {
    setPlace({ location: center, address: address.trim() || manualAddress.trim(), district, city });
    router.back();
  };

  const lang = i18n.language;
  const inArmenia = isInArmenia(center.lat, center.lng);
  // Without a found address the pin is kept, but Confirm needs one typed here: never save an empty address.
  const needsManual = !resolving && !address.trim();
  const manualOk = manualAddress.trim().length >= MIN_ADDRESS_LENGTH;

  return (
    <View style={styles.flex}>
      <Stack.Screen options={{ title: t(forHome ? 'map.homeTitle' : 'map.title') }} />
      <MapPicker
        initial={initial}
        recenter={recenter}
        lang={lang}
        onMessage={(m) => {
          if (m.type === 'move') {
            centerRef.current = { lat: m.lat, lng: m.lng };
            setCenter(centerRef.current);
            setResolving(true);
          } else {
            const latest = centerRef.current;
            if (Math.abs(m.lat - latest.lat) > SAME_SPOT || Math.abs(m.lng - latest.lng) > SAME_SPOT) return;
            setAddress(m.address);
            setLookupFailed(!!m.failed);
            // Outside Yerevan the province is the area; inside, the city district.
            setDistrict(provinceFromText(m.province) ?? districtFromText(m.area) ?? districtFromText(m.address));
            setCity(m.city || null);
            setResolving(false);
          }
        }}
      />
      <SafeAreaView edges={['bottom']} style={styles.panel}>
        <Text style={styles.hint}>{t(forHome ? 'map.homeHint' : 'map.hint')}</Text>
        <View style={styles.addressRow} accessibilityLiveRegion="polite">
          {/* Same-size slot for the spinner and the pin, so the address doesn't jump while it loads. */}
          <View style={styles.slot}>
            {resolving ? <ActivityIndicator color={colors.primary} /> : <IconBadge name="location" tone="solid" />}
          </View>
          <View style={styles.flex}>
            <Text style={[styles.address, !address && styles.addressEmpty]} numberOfLines={2}>
              {address || (resolving ? t('map.finding') : lookupFailed ? t('map.lookupFailed') : t('map.noAddress'))}
            </Text>
            {district || city ? (
              <Text style={styles.district}>{placeLabel(district, city, lang)}</Text>
            ) : null}
          </View>
        </View>
        {needsManual ? (
          <Field
            label={t('map.street')}
            placeholder={t('order.addressPlaceholder')}
            value={manualAddress}
            onChangeText={setManualAddress}
            autoComplete="street-address"
            textContentType="fullStreetAddress"
          />
        ) : null}
        {[notice, inArmenia ? null : t('map.outside')].map((text) =>
          text ? (
            <View key={text} style={styles.notice} accessibilityRole="alert">
              <Icon name="info" size={18} color={colors.dangerDark} />
              <Text style={styles.noticeText}>{text}</Text>
            </View>
          ) : null,
        )}
        <View style={styles.buttons}>
          <Button label={t('map.myLocation')} icon="location" variant="secondary" onPress={findMe} loading={locating} />
          <Button label={t('map.confirm')} onPress={confirm} disabled={!inArmenia || resolving || (needsManual && !manualOk)} style={styles.flex} />
        </View>
      </SafeAreaView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  panel: {
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.lg,
    gap: spacing.md,
    boxShadow: shadow.raised,
  },
  hint: { fontSize: font.sm, color: colors.textMuted },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 48 },
  slot: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  address: { fontSize: font.lg, lineHeight: 24, fontWeight: '600', color: colors.text },
  addressEmpty: { fontSize: font.md, lineHeight: 21, fontWeight: '500', color: colors.textMuted },
  district: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
    ...continuous,
  },
  noticeText: { flex: 1, fontSize: font.sm, lineHeight: 18, color: colors.dangerDark },
  buttons: { flexDirection: 'row', gap: spacing.sm },
}));
