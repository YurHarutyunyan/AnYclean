// Full-screen map: the client moves the map under the pin to the exact entrance.
import * as ExpoLocation from 'expo-location';
import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { type District, DISTRICT_NAMES, districtFromText, isInArmenia, type Location } from '@shared/districts';
import { Button } from '@/components/Button';
import { MapPicker } from '@/components/MapPicker';
import { Text } from '@/components/Text';
import { YEREVAN_CENTER } from '@/lib/mapHtml';
import { usePickedPlace } from '@/store/pickedPlace';
import { colors, font, shadow, spacing } from '@/theme';

export default function MapScreen() {
  const { t, i18n } = useTranslation();
  const previous = usePickedPlace((s) => s.place);
  const setPlace = usePickedPlace((s) => s.set);
  const [initial] = useState<Location>(previous?.location ?? YEREVAN_CENTER);
  const [center, setCenter] = useState<Location>(initial);
  const [address, setAddress] = useState(previous?.address ?? '');
  const [district, setDistrict] = useState<District | null>(previous?.district ?? null);
  const [resolving, setResolving] = useState(true);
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

  const confirm = () => {
    setPlace({ location: center, address, district });
    router.back();
  };

  const lang = i18n.language;
  const inArmenia = isInArmenia(center.lat, center.lng);

  return (
    <View style={styles.flex}>
      <Stack.Screen options={{ title: t('map.title') }} />
      <MapPicker
        initial={initial}
        recenter={recenter}
        lang={lang}
        onMessage={(m) => {
          if (m.type === 'move') {
            setCenter({ lat: m.lat, lng: m.lng });
            setResolving(true);
          } else {
            setAddress(m.address);
            setDistrict(districtFromText(m.area) ?? districtFromText(m.address));
            setResolving(false);
          }
        }}
      />
      <SafeAreaView edges={['bottom']} style={styles.panel}>
        <Text style={styles.hint}>{t('map.hint')}</Text>
        <View style={styles.addressRow}>
          {resolving ? <ActivityIndicator color={colors.primary} /> : null}
          <View style={styles.flex}>
            <Text style={styles.address} numberOfLines={2}>
              {address || (resolving ? t('map.finding') : t('map.noAddress'))}
            </Text>
            {district ? (
              <Text style={styles.district}>{DISTRICT_NAMES[district][lang as 'en' | 'hy' | 'ru'] ?? DISTRICT_NAMES[district].en}</Text>
            ) : null}
          </View>
        </View>
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
        {!inArmenia ? <Text style={styles.notice}>{t('map.outside')}</Text> : null}
        <View style={styles.buttons}>
          <Button label={t('map.myLocation')} icon="location" variant="secondary" onPress={findMe} loading={locating} />
          <Button label={t('map.confirm')} onPress={confirm} disabled={!inArmenia} style={styles.flex} />
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  panel: {
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.md,
    boxShadow: shadow.raised,
  },
  hint: { fontSize: font.sm, color: colors.textMuted },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  address: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  district: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  notice: { fontSize: font.sm, color: colors.danger },
  buttons: { flexDirection: 'row', gap: spacing.sm },
});
