// The client's check of a finished job: the cleaner's before/after photos, then "Looks good" (with the rating) or
// "Report a problem" (a text and photos). After the answer it shows the state: confirmed, waiting for the operator,
// or the operator's decision.
import { Image } from 'expo-image';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { MAX_DISPUTE_PHOTOS, MIN_DISPUTE_TEXT, type OrderDetail } from '@shared/types';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { PhotoStrip } from '@/components/PhotoStrip';
import { ErrorNotice, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Field, SectionTitle } from '@/components/ui';
import { api, type PhotoFile, photoUrl } from '@/lib/api';
import { selectionFeedback, successFeedback } from '@/lib/haptics';
import { font, makeStyles, radius, spacing, useColors } from '@/theme';

const THUMB = 76;

/** The cleaner's photos of the work, shown once the job is done. */
export function WorkGallery({ order }: { order: OrderDetail }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const photos = order.workPhotos ?? { before: [], after: [] };
  if (photos.before.length + photos.after.length === 0) return null;
  return (
    <Card style={{ gap: spacing.md }}>
      <SectionTitle>{t('result.photosTitle')}</SectionTitle>
      {(['before', 'after'] as const).map((kind) =>
        photos[kind].length ? (
          <View key={kind} style={{ gap: spacing.xs }}>
            <Text style={styles.label}>{t(`result.${kind}`)}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
              {photos[kind].map((p, i) => (
                <Image
                  key={p}
                  source={{ uri: photoUrl(p) }}
                  style={styles.thumb}
                  contentFit="cover"
                  accessibilityLabel={`${t(`result.${kind}`)} ${i + 1}`}
                />
              ))}
            </ScrollView>
          </View>
        ) : null,
      )}
    </Card>
  );
}

/** Five stars; `value` 0 = none chosen. */
export function Stars({ value, onChange }: { value: number; onChange?: (n: number) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.stars} accessibilityRole="adjustable" accessibilityValue={{ min: 0, max: 5, now: value }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Pressable
          key={n}
          accessibilityRole="button"
          accessibilityLabel={t('status.stars', { count: n })}
          disabled={!onChange}
          onPress={() => {
            selectionFeedback();
            onChange?.(n);
          }}
          style={styles.star}
        >
          <Icon name={n <= value ? 'star' : 'starEmpty'} size={32} color={colors.star} />
        </Pressable>
      ))}
    </View>
  );
}

/** Answers pending: rate and confirm, or report a problem. */
export function CheckCard({ order, onAnswered }: { order: OrderDetail; onAnswered: (o: OrderDetail) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [reporting, setReporting] = useState(false);
  const [text, setText] = useState('');
  const [photos, setPhotos] = useState<PhotoFile[]>([]);
  const [loading, setLoading] = useState<'confirm' | 'report' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const rating = stars ? { stars, comment: comment.trim() } : null;

  const run = async (which: 'confirm' | 'report', fn: () => Promise<OrderDetail>) => {
    setLoading(which);
    setError(null);
    try {
      onAnswered(await fn());
      successFeedback();
    } catch (err) {
      setError(err);
    } finally {
      setLoading(null);
    }
  };

  return (
    <Card style={{ gap: spacing.md }}>
      <SectionTitle>{reporting ? t('result.reportTitle') : t('result.checkTitle')}</SectionTitle>
      {reporting ? (
        <>
          <Field
            label={t('result.reportTitle')}
            value={text}
            onChangeText={setText}
            multiline
            placeholder={t('result.reportPlaceholder')}
          />
          {text.trim().length < MIN_DISPUTE_TEXT ? (
            <Text style={styles.hint}>{t('result.reportMin', { count: MIN_DISPUTE_TEXT })}</Text>
          ) : null}
          <Text style={styles.label}>{t('result.reportPhotos')}</Text>
          <PhotoStrip photos={photos} onChange={(p) => setPhotos(p.slice(0, MAX_DISPUTE_PHOTOS))} />
          <ErrorNotice error={error} />
          <Button
            label={t('result.reportSend')}
            onPress={() => run('report', () => api.disputeOrder(order.id, text.trim(), photos, rating))}
            disabled={text.trim().length < MIN_DISPUTE_TEXT}
            loading={loading === 'report'}
          />
          <Button label={t('result.back')} variant="secondary" onPress={() => setReporting(false)} disabled={loading !== null} />
        </>
      ) : (
        <>
          <Text style={styles.hint}>{t('result.checkText')}</Text>
          <Stars value={stars} onChange={setStars} />
          <Field
            label={t('status.comment')}
            value={comment}
            onChangeText={setComment}
            multiline
            placeholder={t('status.commentPlaceholder')}
          />
          <ErrorNotice error={error} />
          <Button
            label={t('result.looksGood')}
            icon="check"
            onPress={() => run('confirm', () => api.confirmOrder(order.id, rating))}
            loading={loading === 'confirm'}
            disabled={loading !== null}
          />
          <Button label={t('result.report')} variant="secondary" onPress={() => setReporting(true)} disabled={loading !== null} />
        </>
      )}
    </Card>
  );
}

/** After the answer: waiting for the operator, the operator's decision, or thanks. */
export function ResultState({ order }: { order: OrderDetail }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const state = order.clientConfirmation;
  const dispute = order.dispute;
  if (state === 'disputed') {
    return (
      <Card style={{ gap: spacing.sm }}>
        <Notice tone="quiet" icon="info" text={t('result.awaitingText')} />
        <SectionTitle>{t('result.awaitingTitle')}</SectionTitle>
        {dispute ? (
          <>
            <Text style={styles.label}>{t('result.yourReport')}</Text>
            <Text style={styles.value}>{dispute.text}</Text>
          </>
        ) : null}
      </Card>
    );
  }
  const upheld = state === 'disputed_upheld';
  return (
    <Card style={{ gap: spacing.sm }}>
      <SectionTitle>{upheld ? t('result.upheldTitle') : t('result.confirmedTitle')}</SectionTitle>
      <Text style={styles.value}>{upheld ? t('result.upheldText') : t('result.confirmedText')}</Text>
      {dispute?.note ? (
        <>
          <Text style={styles.label}>{t('result.resolvedTitle')}</Text>
          <Text style={styles.value}>{dispute.note}</Text>
        </>
      ) : null}
    </Card>
  );
}

const useStyles = makeStyles((colors) => ({
  label: { fontSize: font.sm, fontWeight: '600', color: colors.textMuted },
  hint: { fontSize: font.sm, color: colors.textMuted, lineHeight: 19 },
  value: { fontSize: font.md, color: colors.text, lineHeight: 21 },
  strip: { gap: spacing.sm },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.md, backgroundColor: colors.border },
  stars: { flexDirection: 'row', gap: spacing.xs },
  star: { padding: spacing.xs },
}));
