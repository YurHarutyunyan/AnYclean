// The cleaner's before/after photos of a job: the camera only (the photo is taken now, by her, as in the verification
// screen), thumbnails of what the client will see, upload progress, and a retry when a photo did not go through.
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { MAX_WORK_PHOTOS, type WorkPhotoKind } from '@shared/types';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { ErrorNotice } from '@/components/states';
import { Text } from '@/components/Text';
import { api, type PhotoFile, photoUrl } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { font, makeStyles, radius, spacing, useColors } from '@/theme';

const THUMB = 76;

/** A photo taken in this session that is on its way to the server or did not get there. */
type Local = { photo: PhotoFile; failed: boolean };

export function WorkPhotoSection({
  jobId,
  kind,
  paths,
  required = false,
  onUploaded,
}: {
  jobId: number;
  kind: WorkPhotoKind;
  /** The photos the server already has (signed paths). */
  paths: string[];
  /** The after photos: at least one is needed to finish. */
  required?: boolean;
  onUploaded: (path: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [local, setLocal] = useState<Local[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [denied, setDenied] = useState(false);

  const send = async (photo: PhotoFile) => {
    setError(null);
    setSending(true);
    setLocal((l) => [...l.filter((x) => x.photo.uri !== photo.uri), { photo, failed: false }]);
    try {
      const { path } = await api.uploadWorkPhoto(jobId, kind, photo);
      setLocal((l) => l.filter((x) => x.photo.uri !== photo.uri));
      onUploaded(path);
      successFeedback();
    } catch (err) {
      setError(err);
      setLocal((l) => l.map((x) => (x.photo.uri === photo.uri ? { ...x, failed: true } : x)));
    } finally {
      setSending(false);
    }
  };

  const take = async () => {
    setError(null);
    setDenied(false);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setDenied(true);
        return;
      }
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
      if (result.canceled) return;
      const { uri, mimeType, fileName } = result.assets[0];
      await send({ uri, mimeType, fileName });
    } catch (err) {
      setError(err);
    }
  };

  const total = paths.length + local.length;
  return (
    <View style={styles.section}>
      <Text style={styles.title}>{t(`jobs.photos.${kind}Title`)}</Text>
      {required && paths.length === 0 ? <Text style={styles.hint}>{t('jobs.photos.afterHint')}</Text> : null}
      {total > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
          {paths.map((p, i) => (
            <Image
              key={p}
              source={{ uri: photoUrl(p) }}
              style={styles.thumb}
              contentFit="cover"
              accessibilityLabel={t('jobs.photos.photoN', { n: i + 1 })}
            />
          ))}
          {local.map((item, i) => (
            <View key={item.photo.uri}>
              <Image
                source={{ uri: item.photo.uri }}
                style={[styles.thumb, item.failed && styles.failedThumb]}
                contentFit="cover"
                accessibilityLabel={t('jobs.photos.photoN', { n: paths.length + i + 1 })}
              />
              {item.failed ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('jobs.photos.remove')}
                  onPress={() => setLocal((l) => l.filter((x) => x !== item))}
                  hitSlop={11}
                  style={styles.remove}
                >
                  <Icon name="close" size={12} color={colors.white} />
                </Pressable>
              ) : (
                <View style={styles.progress} accessibilityLabel={t('jobs.photos.uploading')}>
                  <ActivityIndicator color={colors.white} />
                </View>
              )}
            </View>
          ))}
        </ScrollView>
      ) : null}
      {local.some((x) => x.failed) ? (
        <View style={styles.failed}>
          <Text style={styles.failedText}>{t('jobs.photos.failed')}</Text>
          {local
            .filter((x) => x.failed)
            .map((x) => (
              <Button
                key={x.photo.uri}
                label={t('jobs.photos.retry')}
                variant="secondary"
                icon="refresh"
                disabled={sending}
                onPress={() => send(x.photo)}
              />
            ))}
        </View>
      ) : null}
      <ErrorNotice error={error} />
      {denied ? <Text style={styles.failedText}>{t('jobs.photos.permissionDenied')}</Text> : null}
      {total < MAX_WORK_PHOTOS ? (
        <Button
          label={total > 0 ? t('jobs.photos.takeMore') : kind === 'after' ? t('jobs.photos.takeAfter') : t('jobs.photos.take')}
          icon="camera"
          variant="secondary"
          disabled={sending}
          onPress={take}
        />
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  section: { gap: spacing.sm },
  title: { fontSize: font.md, fontWeight: '600', color: colors.text },
  hint: { fontSize: font.sm, color: colors.textMuted },
  strip: { gap: spacing.sm },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.md, backgroundColor: colors.border },
  failedThumb: { opacity: 0.5 },
  progress: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: radius.md,
    backgroundColor: colors.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
  failed: { gap: spacing.sm },
  failedText: { fontSize: font.sm, color: colors.danger },
}));
