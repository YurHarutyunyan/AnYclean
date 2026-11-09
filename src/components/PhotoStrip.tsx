import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Text } from '@/components/Text';
import { Icon, IconName } from '@/components/Icon';
import type { PhotoFile } from '@/lib/api';
import { continuous, font, makeStyles, radius, spacing, useColors } from '@/theme';

const THUMB = 76;

// selectionLimit 0 = no limit: people can add as many photos as they like.
const LIBRARY_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  quality: 0.6,
  allowsMultipleSelection: true,
  selectionLimit: 0,
};
const CAMERA_OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6 };

/** Optional photos of the home: add from the gallery or camera, remove with the × on a thumbnail. */
export function PhotoStrip({ photos, onChange }: { photos: PhotoFile[]; onChange: (photos: PhotoFile[]) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);

  const pick = async (source: 'library' | 'camera') => {
    setError(null);
    const permission =
      source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setError(t('photos.permissionDenied'));
      return;
    }
    const result =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync(CAMERA_OPTIONS)
        : await ImagePicker.launchImageLibraryAsync(LIBRARY_OPTIONS);
    if (!result.canceled) {
      const added = result.assets
        .filter((a) => !photos.some((p) => p.uri === a.uri))
        .map(({ uri, mimeType, fileName }) => ({ uri, mimeType, fileName }));
      onChange([...photos, ...added]);
    }
  };

  return (
    <View style={{ gap: spacing.sm }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
        <AddTile icon="gallery" label={t('photos.gallery')} onPress={() => pick('library')} />
        <AddTile icon="camera" label={t('photos.camera')} onPress={() => pick('camera')} />
        {photos.map((photo, i) => (
          <View key={photo.uri}>
            <Image
              source={{ uri: photo.uri }}
              style={styles.thumb}
              contentFit="cover"
              transition={150}
              accessibilityLabel={t('photos.photoN', { n: i + 1 })}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('photos.removePhoto', { n: i + 1 })}
              onPress={() => onChange(photos.filter((p) => p.uri !== photo.uri))}
              hitSlop={11}
              style={styles.remove}
            >
              <Icon name="close" size={12} color={colors.white} />
            </Pressable>
          </View>
        ))}
      </ScrollView>
      {error ? (
        <Text style={styles.error} selectable>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function AddTile({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.addTile, pressed && { backgroundColor: colors.primarySoft }]}
    >
      <Icon name={icon} size={22} color={colors.primaryDark} />
      <Text style={styles.addLabel} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  strip: { gap: spacing.sm },
  // Grows past a square when the label is long (Armenian "gallery" is twice the English word).
  addTile: {
    minWidth: THUMB,
    paddingHorizontal: spacing.sm,
    height: THUMB,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    ...continuous,
  },
  addLabel: { fontSize: font.xs, fontWeight: '600', color: colors.primaryDark },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.md, backgroundColor: colors.border },
  remove: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  error: { color: colors.danger, fontSize: font.sm },
}));
