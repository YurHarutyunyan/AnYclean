// Verification while the application waits: a selfie, photos of the ID, and the kit (checklist plus a photo).
// The dispatcher compares the selfie with the ID and checks the kit before approving. Every step saves right away.
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { type ApplicationStep, applicationSteps, nextApplicationStep } from '@shared/applicationSteps';
import type { GuideNote } from '@shared/guided';
import { KIT_ITEMS, type KitItem } from '@shared/kit';
import { type CleanerDocument, type CleanerSelf, REQUIRED_DOCUMENTS } from '@shared/types';
import { Button } from '@/components/Button';
import { FaceCapture, type FaceCaptureResult } from '@/components/FaceCapture';
import { Icon } from '@/components/Icon';
import { ErrorNotice, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, IconBadge, Section } from '@/components/ui';
import { api, type PhotoFile } from '@/lib/api';
import { loadFaceKit } from '@/lib/faceKit';
import { selectionFeedback, successFeedback } from '@/lib/haptics';
import { continuous, font, makeStyles, radius, spacing, TOUCH_TARGET, useColors } from '@/theme';

const THUMB = 64;

/** Where the progress card sends her on the screen: her areas, her home pin, or the photos below it. */
export type ApplicationTarget = 'details' | 'home' | 'documents';

type Props = {
  cleaner: CleanerSelf;
  onChange: (c: CleanerSelf) => void;
  /** Scrolls the screen to a block (the progress card's rows and its first two actions). */
  onJump?: (target: ApplicationTarget) => void;
  /** Where the photos begin, below the progress card (relative to this component). */
  onDocumentsY?: (y: number) => void;
};

export function CleanerVerification({ cleaner, onChange, onJump, onDocumentsY }: Props) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  // Photos taken on this phone this time, to show them; after a reload only the tick is known.
  const [taken, setTaken] = useState<Partial<Record<CleanerDocument, string>>>({});
  const [busy, setBusy] = useState<CleanerDocument | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  // The guided face check is open (full screen).
  const [guided, setGuided] = useState(false);
  const faceKit = loadFaceKit();
  const has = (kind: CleanerDocument) => cleaner.documents.includes(kind);

  // A draft application only needs the selfie and the ID front to be sent in; the kit comes after.
  const draft = !cleaner.submitted;
  const steps = draft ? [has('selfie'), has('id_front')] : [has('selfie'), has('id_front'), has('kit')];
  const done = steps.filter(Boolean).length;
  const complete = !draft && REQUIRED_DOCUMENTS.every(has);
  const missing =
    !has('selfie') && !has('id_front') ? 'Both' : !has('selfie') ? 'Selfie' : !has('id_front') ? 'Id' : null;
  const [sending, setSending] = useState(false);

  const submit = async () => {
    setError(null);
    setSending(true);
    try {
      onChange((await api.submitApplication()).cleaner);
      successFeedback();
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  };

  const upload = async (kind: CleanerDocument, photo: PhotoFile, how: Record<string, string> = {}) => {
    onChange((await api.uploadCleanerDocument(kind, photo, how)).cleaner);
    setTaken((p) => ({ ...p, [kind]: photo.uri }));
    successFeedback();
  };

  // Always the camera, never the gallery: the photo is taken now, by her. The selfie goes through the guided face
  // check when this build has the face detector; otherwise (Expo Go, web) the plain camera, with a note saying why.
  const take = async (kind: CleanerDocument) => {
    setError(null);
    setPermissionDenied(false);
    setBusy(kind);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setPermissionDenied(true);
        return;
      }
      if (kind === 'selfie' && faceKit) {
        setGuided(true);
        return;
      }
      await takePlain(kind, kind === 'selfie' ? 'unavailable' : undefined);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };

  /** The system camera. For the selfie `note` says why it is not the guided check (sent for the dispatcher). */
  const takePlain = async (kind: CleanerDocument, note?: GuideNote) => {
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      quality: 0.7,
      cameraType: kind === 'selfie' ? ImagePicker.CameraType.front : ImagePicker.CameraType.back,
    });
    if (result.canceled) return;
    const { uri, mimeType, fileName } = result.assets[0];
    await upload(kind, { uri, mimeType, fileName }, note ? { note } : {});
  };

  // The guided check ended: with its photo, or with a request for the plain camera.
  const guidedDone = async (result: FaceCaptureResult) => {
    setGuided(false);
    setBusy('selfie');
    try {
      await upload('selfie', { uri: result.uri, mimeType: 'image/jpeg', fileName: 'selfie.jpg' }, result.how);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };
  const guidedPlain = async (note: GuideNote) => {
    setGuided(false);
    setBusy('selfie');
    try {
      await takePlain('selfie', note);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };
  const guidedClosed = () => {
    setGuided(false);
    setBusy(null);
  };

  const toggleKit = async (item: KitItem) => {
    selectionFeedback();
    setError(null);
    const items = cleaner.kitItems.includes(item)
      ? cleaner.kitItems.filter((i) => i !== item)
      : [...cleaner.kitItems, item];
    // Shown at once; put back if the server refuses.
    const before = cleaner;
    onChange({ ...cleaner, kitItems: items });
    try {
      onChange((await api.setKit(items)).cleaner);
    } catch (err) {
      onChange(before);
      setError(err);
    }
  };

  const photoButton = (kind: CleanerDocument, label: string) => (
    <PhotoRow
      label={label}
      done={has(kind)}
      uri={taken[kind]}
      loading={busy === kind}
      disabled={busy !== null}
      onPress={() => take(kind)}
    />
  );

  const jump = (step: ApplicationStep) => onJump?.(step === 'details' || step === 'home' ? step : 'documents');
  // The one button of the card: the next thing to do, done right here when it is a photo or the submit.
  const act = (step: ApplicationStep | 'kit') => {
    if (step === 'selfie') take('selfie');
    else if (step === 'id') take('id_front');
    else if (step === 'submit') submit();
    else if (step === 'kit') take('kit');
    else jump(step);
  };
  const showProgress = draft || !has('kit');

  return (
    <>
      {showProgress ? (
        <ApplicationProgress
          cleaner={cleaner}
          busy={busy !== null || sending}
          onJump={jump}
          onAct={act}
          onLayoutEnd={onDocumentsY}
        />
      ) : null}
      <Section title={t('verify.title')} hint={t('verify.progress', { done, count: steps.length })}>
        {complete ? <Notice tone="quiet" icon="checkCircle" text={t('verify.complete')} /> : null}
        {permissionDenied ? <Notice text={t('verify.cameraDenied')} /> : null}
        <ErrorNotice error={error} />
        {guided && faceKit ? (
          <FaceCapture kit={faceKit} onResult={guidedDone} onPlain={guidedPlain} onClose={guidedClosed} />
        ) : null}

        <Step n={1} title={t('verify.faceTitle')} text={t('verify.faceText')} done={has('selfie')}>
          {photoButton('selfie', t('verify.takeSelfie'))}
          {faceKit ? null : <Text style={styles.stepText}>{t('face.unavailable')}</Text>}
        </Step>

        <Step n={2} title={t('verify.idTitle')} text={t('verify.idText')} done={has('id_front')}>
          {photoButton('id_front', t('verify.idFront'))}
          {photoButton('id_back', t('verify.idBack'))}
        </Step>

        {draft ? (
          <View style={styles.submit}>
            <Text style={styles.submitHint}>{t(missing ? `verify.missing${missing}` : 'verify.submitReady')}</Text>
            <Button
              label={t('verify.submit')}
              onPress={submit}
              loading={sending}
              disabled={missing !== null || busy !== null}
            />
          </View>
        ) : (
          <Step n={3} title={t('verify.kitTitle')} text={t('verify.kitText')} done={has('kit')}>
            <View style={styles.kit}>
              {KIT_ITEMS.map((item) => {
                const checked = cleaner.kitItems.includes(item);
                return (
                  <Pressable
                    key={item}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked }}
                    onPress={() => toggleKit(item)}
                    style={({ pressed }) => [styles.kitRow, pressed && styles.pressed]}
                  >
                    <View style={[styles.box, checked && styles.boxChecked]}>
                      {checked ? <Icon name="check" size={14} color={colors.onPrimary} /> : null}
                    </View>
                    <Text style={styles.kitText}>{t(`kit.${item}`)}</Text>
                  </Pressable>
                );
              })}
            </View>
            {photoButton('kit', t('verify.kitPhoto'))}
          </Step>
        )}
      </Section>
    </>
  );
}

const STEP_LABEL: Record<ApplicationStep, string> = {
  details: 'verify.steps.stepDetails',
  home: 'verify.steps.stepHome',
  selfie: 'verify.steps.stepSelfie',
  id: 'verify.steps.stepId',
  submit: 'verify.steps.stepSubmit',
};
const STEP_NEXT: Record<ApplicationStep, string> = {
  details: 'verify.steps.nextDetails',
  home: 'verify.steps.nextHome',
  selfie: 'verify.steps.nextSelfie',
  id: 'verify.steps.nextId',
  submit: 'verify.steps.nextSubmit',
};

/** "Step N of 5": a bar, the five steps (each jumps to its place, ticked when done) and one button for the next. */
export function ApplicationProgress({
  cleaner,
  busy,
  onJump,
  onAct,
  onLayoutEnd,
}: {
  cleaner: CleanerSelf;
  busy: boolean;
  onJump: (step: ApplicationStep) => void;
  onAct: (step: ApplicationStep | 'kit') => void;
  onLayoutEnd?: (y: number) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const steps = applicationSteps(cleaner);
  const next = nextApplicationStep(cleaner);
  const done = steps.filter((s) => s.done).length;
  // Submitted, so only the kit photo is left: it is the next action.
  const action = next ?? 'kit';
  return (
    <View onLayout={(e) => onLayoutEnd?.(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}>
      <Card style={styles.progress}>
        <Text style={styles.progressTitle} accessibilityRole="header">
          {next
            ? t('verify.steps.progressTitle', { n: done + 1, total: steps.length })
            : t('verify.steps.progressDone')}
        </Text>
        <View
          style={styles.bar}
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: steps.length, now: done }}
        >
          <View style={[styles.barFill, { width: `${(done / steps.length) * 100}%` }]} />
        </View>
        {steps.map(({ key, done: ticked }, i) => (
          <Pressable
            key={key}
            accessibilityRole="button"
            accessibilityLabel={`${i + 1}. ${t(STEP_LABEL[key])}${ticked ? `, ${t('verify.steps.stepDoneA11y')}` : ''}`}
            onPress={() => onJump(key)}
            style={({ pressed }) => [
              styles.progressRow,
              key === next && styles.progressNext,
              pressed && styles.pressed,
            ]}
          >
            <View style={[styles.number, ticked && styles.numberDone]}>
              {ticked ? (
                <Icon name="check" size={16} color={colors.onPrimary} />
              ) : (
                <Text style={styles.numberText}>{i + 1}</Text>
              )}
            </View>
            <Text style={[styles.progressLabel, key === next && styles.progressLabelNext]}>{t(STEP_LABEL[key])}</Text>
          </Pressable>
        ))}
        <Button
          label={t(next ? STEP_NEXT[next] : 'verify.steps.nextKit')}
          onPress={() => onAct(action)}
          disabled={busy}
        />
      </Card>
    </View>
  );
}

function Step({
  n,
  title,
  text,
  done,
  children,
}: {
  n: number;
  title: string;
  text: string;
  done: boolean;
  children: ReactNode;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Card style={styles.step}>
      <View style={styles.stepHead}>
        <View style={[styles.number, done && styles.numberDone]}>
          {done ? <Icon name="check" size={16} color={colors.onPrimary} /> : <Text style={styles.numberText}>{n}</Text>}
        </View>
        <View style={styles.flex}>
          <Text style={styles.stepTitle} accessibilityRole="header">
            {title}
          </Text>
          <Text style={styles.stepText}>{text}</Text>
        </View>
      </View>
      {children}
    </Card>
  );
}

/** A photo to take: its thumbnail (if taken on this phone) or a camera badge, and Take / Retake. */
function PhotoRow({
  label,
  done,
  uri,
  loading,
  disabled,
  onPress,
}: {
  label: string;
  done: boolean;
  uri?: string;
  loading: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.photoRow}>
      {uri ? (
        <Image source={{ uri }} style={styles.thumb} contentFit="cover" accessibilityLabel={label} />
      ) : (
        <IconBadge name={done ? 'checkCircle' : 'camera'} tone={done ? 'solid' : 'soft'} />
      )}
      <View style={styles.flex}>
        <Text style={styles.photoLabel}>{label}</Text>
        <Text style={styles.photoStatus}>{t(done ? 'verify.sent' : 'verify.notYet')}</Text>
      </View>
      <Button
        label={t(done ? 'verify.retake' : 'verify.take')}
        accessibilityLabel={`${t(done ? 'verify.retake' : 'verify.take')}: ${label}`}
        icon="camera"
        variant={done ? 'secondary' : 'primary'}
        loading={loading}
        disabled={disabled}
        onPress={onPress}
        style={styles.takeButton}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  progress: { gap: spacing.sm },
  progressTitle: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  bar: { height: 8, borderRadius: radius.pill, backgroundColor: colors.primarySoft, overflow: 'hidden' },
  barFill: { height: 8, borderRadius: radius.pill, backgroundColor: colors.primary },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: TOUCH_TARGET,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
  },
  progressNext: { backgroundColor: colors.primarySoft },
  progressLabel: { flex: 1, fontSize: font.md, color: colors.text },
  progressLabelNext: { fontWeight: '600' },
  pressed: { opacity: 0.7 },
  step: { gap: spacing.md },
  stepHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  number: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  numberDone: { backgroundColor: colors.primary },
  numberText: { fontSize: font.sm, fontWeight: '700', color: colors.primaryDark },
  stepTitle: { fontSize: font.md, fontWeight: '600', color: colors.text },
  stepText: { fontSize: font.sm, lineHeight: 18, color: colors.textMuted, marginTop: 2 },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.md, ...continuous },
  photoLabel: { fontSize: font.md, fontWeight: '500', color: colors.text },
  photoStatus: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  takeButton: { minWidth: 112 },
  submit: { gap: spacing.sm },
  submitHint: { fontSize: font.sm, lineHeight: 18, color: colors.textMuted },
  kit: { gap: 2 },
  kitRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: TOUCH_TARGET },
  box: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxChecked: { backgroundColor: colors.primary, borderColor: colors.primary },
  kitText: { flex: 1, fontSize: font.md, lineHeight: 20, color: colors.text },
}));
