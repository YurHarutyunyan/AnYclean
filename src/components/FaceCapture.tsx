// The guided selfie, full screen: the front camera with an oval, and step by step what to do (face the camera, take off
// glasses and hat, turn left, right, up, down), then the photo is taken by itself. The rules are in lib/faceCapture.ts;
// this file is the camera, the text and the buttons. Needs a development build (lib/faceKit.ts); callers check
// `loadFaceKit()` first and use the plain camera when it is null.
import { Image } from 'expo-image';
import { Component, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, AppState, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import type { CameraOutput } from 'react-native-vision-camera';

import { FACE_STEPS, type FaceStep, type GuideNote } from '@shared/guided';
import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { Text } from '@/components/Text';
import {
  advance,
  type CaptureState,
  currentStep,
  type DetectedFace,
  type FaceFrame,
  finish,
  guideFields,
  type Hint,
  OVAL,
  POSE_STEPS,
  progress,
  retake,
  start,
  toFrame,
} from '@/lib/faceCapture';
import { type FaceKit } from '@/lib/faceKit';
import { successFeedback } from '@/lib/haptics';
import { lightColors as colors, font, radius, spacing, TOUCH_TARGET } from '@/theme';

/** What the screen hands back: the final photo and the fields to send with it (see shared/guided.ts). */
export type FaceCaptureResult = { uri: string; how: Record<string, string> };

type Props = {
  kit: FaceKit;
  onResult: (result: FaceCaptureResult) => void;
  /** She can't do the poses, or the camera failed: take a plain photo instead (flagged with this note). */
  onPlain: (note: GuideNote) => void;
  onClose: () => void;
};

/** How often the state is checked between detector frames: for the 60 s limit and a hold that has just been reached. */
const TICK_MS = 400;
/** The oval's width as a fraction of the screen width; its height is OVAL_RATIO times the width. */
const OVAL_WIDTH = 0.68;
const OVAL_RATIO = 1.3;
/** A detector frame older than this is not trusted (the camera stalled). */
const STALE_MS = 1000;
const BLACK = '#000000';
/** Settings for the photo that is read back to check it; kept outside the component so they stay the same object. */
const READ_BACK = { performanceMode: 'accurate', runClassifications: true } as const;

const stepKey = (step: FaceStep) => `face.step${step[0].toUpperCase()}${step.slice(1)}`;

const POSE_ICON: Record<(typeof POSE_STEPS)[number], { name: IconName; rotate: string }> = {
  left: { name: 'chevronRight', rotate: '180deg' },
  right: { name: 'chevronRight', rotate: '0deg' },
  up: { name: 'chevronUp', rotate: '0deg' },
  down: { name: 'chevronDown', rotate: '0deg' },
};

function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduce, () => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

/** If the camera or the detector throws while drawing, ask for the plain photo instead of crashing the app. */
class Boundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function FaceCapture(props: Props) {
  const reduceMotion = useReduceMotion();
  // The camera can report an error many times; the plain camera must open only once.
  // Kept in a ref so `plain` stays the same function: the live camera must not re-render (see LiveCamera).
  const left = useRef(false);
  const onPlain = useRef(props.onPlain);
  useEffect(() => {
    onPlain.current = props.onPlain;
  });
  const plain = useCallback((note: GuideNote) => {
    if (left.current) return;
    left.current = true;
    onPlain.current(note);
  }, []);
  return (
    <Modal
      visible
      presentationStyle="fullScreen"
      animationType={reduceMotion ? 'none' : 'slide'}
      statusBarTranslucent
      onRequestClose={props.onClose}
    >
      <Boundary onFail={() => plain('unavailable')}>
        <Session {...props} onPlain={plain} reduceMotion={reduceMotion} />
      </Boundary>
    </Modal>
  );
}

type PreviewProps = {
  kit: FaceKit;
  isActive: boolean;
  outputs: CameraOutput[];
  onFaces: (faces: readonly DetectedFace[]) => void;
  onError: () => void;
};

/**
 * The live camera. Memoized on purpose: the detector output is rebuilt whenever this component renders again, so it
 * must only render when its props change, not on every detector frame the screen reacts to.
 */
const LiveCamera = memo(function LiveCamera({ kit, isActive, outputs, onFaces, onError }: PreviewProps) {
  const FaceCamera = kit.faces.Camera;
  return (
    <FaceCamera
      style={StyleSheet.absoluteFill}
      device="front"
      cameraFacing="front"
      isActive={isActive}
      outputs={outputs}
      resizeMode="cover"
      autoMode
      performanceMode="fast"
      runClassifications
      onFacesDetected={onFaces}
      onError={onError}
    />
  );
});

function Session({ kit, onResult, onPlain, onClose, reduceMotion }: Props & { reduceMotion: boolean }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  const photoOutput = kit.vision.usePhotoOutput({
    containerFormat: 'jpeg',
    targetResolution: kit.vision.CommonResolutions.FHD_4_3,
  });
  const readBack = kit.faces.useImageFaceDetector(READ_BACK);
  const outputs = useMemo(() => [photoOutput], [photoOutput]);

  // The state machine lives in a ref (detector frames come many times a second); the screen is told only when
  // something it shows has changed.
  const [shown, setShown] = useState<CaptureState>(() => start(Date.now()));
  const machine = useRef<CaptureState>(shown);
  const lastFrame = useRef<{ frame: FaceFrame; at: number }>({ frame: { faces: 0 }, at: 0 });
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [active, setActive] = useState(true);
  const [photo, setPhoto] = useState<string | null>(null);
  const [captureFailed, setCaptureFailed] = useState(false);
  const capturing = useRef(false);
  const captureRef = useRef<() => void>(() => {});

  const update = useCallback((next: CaptureState) => {
    const prev = machine.current;
    machine.current = next;
    if (next.completed.length > prev.completed.length) successFeedback();
    const changed =
      next.phase !== prev.phase ||
      next.hint !== prev.hint ||
      next.holding !== prev.holding ||
      next.completed.length !== prev.completed.length;
    if (changed) setShown(next);
    if (next.phase === 'capturing' && prev.phase !== 'capturing') captureRef.current();
  }, []);

  const boxRef = useRef(box);
  useEffect(() => {
    boxRef.current = box;
  }, [box]);
  const onFaces = useCallback(
    (faces: readonly DetectedFace[]) => {
      const size = boxRef.current.width > 0 ? boxRef.current : undefined;
      lastFrame.current = { frame: toFrame(faces, size), at: Date.now() };
      update(advance(machine.current, lastFrame.current.frame, Date.now()));
    },
    [update],
  );
  const onCameraError = useCallback(() => onPlain('unavailable'), [onPlain]);

  // Between frames: the 60 second limit, and holds that were reached while the detector was quiet.
  useEffect(() => {
    if (!active || photo) return;
    const id = setInterval(() => {
      const { frame, at } = lastFrame.current;
      const now = Date.now();
      update(advance(machine.current, now - at > STALE_MS ? { faces: 0 } : frame, now));
    }, TICK_MS);
    return () => clearInterval(id);
  }, [active, photo, update]);

  // Going to the background stops the camera; coming back starts the steps again from the first.
  const restart = useCallback(() => {
    machine.current = start(Date.now());
    lastFrame.current = { frame: { faces: 0 }, at: 0 };
    setCaptureFailed(false);
    setPhoto(null);
    setShown(machine.current);
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setActive(state === 'active');
      if (state !== 'active') restart();
    });
    return () => sub.remove();
  }, [restart]);

  /** The final photo, read back by the detector: it has to pass the same check, or we wait for a better moment. */
  async function capture() {
    if (capturing.current) return;
    capturing.current = true;
    try {
      const file = await photoOutput.capturePhotoToFile({ enableShutterSound: false }, {});
      const uri = `file://${file.filePath}`;
      const next = finish(machine.current, toFrame(readBack.detectFaces(uri)));
      machine.current = next;
      setShown(next);
      setCaptureFailed(false);
      if (next.phase === 'done') {
        setPhoto(uri);
        successFeedback();
      }
    } catch {
      machine.current = finish(machine.current, { faces: 0 });
      setShown(machine.current);
      setCaptureFailed(true);
    } finally {
      capturing.current = false;
    }
  }
  useEffect(() => {
    captureRef.current = capture;
  });

  const again = () => {
    machine.current = retake(machine.current, Date.now());
    setPhoto(null);
    setShown(machine.current);
  };

  const step = currentStep(shown);
  const { done, total } = progress(shown);
  const timedOut = shown.phase === 'timeout';
  const pose = step && (POSE_STEPS as readonly string[]).includes(step) ? (step as (typeof POSE_STEPS)[number]) : null;
  const title = step ? t(stepKey(step)) : t('face.stepDone');
  const hintKey = (hint: Hint) => (hint === 'ok' && pose && !shown.holding ? 'turnMore' : hint);
  const hintText = captureFailed ? t('face.captureFailed') : t(`face.hint_${hintKey(shown.hint)}`);
  const good = shown.hint === 'ok' && shown.holding !== null;

  // Say each new step aloud for screen readers.
  useEffect(() => {
    if (step && !photo && !timedOut) AccessibilityInfo.announceForAccessibility(`${t('face.step', { n: done + 1, total })}. ${title}`);
  }, [step, photo, timedOut]); // eslint-disable-line react-hooks/exhaustive-deps

  const ovalW = box.width * OVAL_WIDTH;
  const ovalH = ovalW * OVAL_RATIO;
  const ovalStyle = {
    width: ovalW,
    height: ovalH,
    left: (box.width - ovalW) / 2,
    top: box.height * OVAL.cy - ovalH / 2,
    borderColor: good ? colors.fresh : colors.onPrimary,
  };

  return (
    <View testID="face-capture" style={styles.root} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      <LiveCamera
        kit={kit}
        isActive={active && !photo && !timedOut}
        outputs={outputs}
        onFaces={onFaces}
        onError={onCameraError}
      />

      {photo ? (
        <Image source={{ uri: photo }} style={styles.review} contentFit="cover" accessibilityLabel={t('face.previewTitle')} />
      ) : (
        <>
          <View pointerEvents="none" style={[styles.oval, ovalStyle]} />
          {pose && box.width > 0 ? (
            <PoseArrow pose={pose} oval={ovalStyle} reduceMotion={reduceMotion} />
          ) : null}
        </>
      )}

      <View style={[styles.top, { paddingTop: insets.top + spacing.sm }]}>
        <View style={styles.topRow}>
          <View
            style={styles.bars}
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t('face.step', { n: Math.min(done + 1, total), total })}
            accessibilityValue={{ min: 0, max: total, now: done }}
          >
            {FACE_STEPS.map((s, i) => (
              <View key={s} style={[styles.bar, i < done ? styles.barDone : i === done && styles.barNow]} />
            ))}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('face.cancel')}
            hitSlop={8}
            onPress={onClose}
            style={styles.close}
          >
            <Icon name="close" size={22} color={colors.onPrimary} />
          </Pressable>
        </View>
        {photo ? (
          <>
            <Text style={styles.title} accessibilityRole="header">
              {t('face.previewTitle')}
            </Text>
            <Text style={styles.text}>{t('face.previewText')}</Text>
          </>
        ) : (
          <>
            <Text style={styles.count}>{t('face.step', { n: Math.min(done + 1, total), total })}</Text>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            {step ? <Text style={styles.text}>{t(`${stepKey(step)}Text`)}</Text> : null}
          </>
        )}
      </View>

      {photo ? (
        <>
          <View style={[styles.bottom, { paddingBottom: insets.bottom + spacing.lg }]}>
            <Button label={t('face.use')} icon="check" onPress={() => onResult({ uri: photo, how: guideFields(machine.current) })} />
            <Button label={t('face.retake')} icon="refresh" variant="secondary" onPress={again} />
          </View>
        </>
      ) : timedOut ? (
        <View style={styles.timeout}>
          <Text style={styles.title} accessibilityRole="header">
            {t('face.timeoutTitle')}
          </Text>
          <Text style={styles.text}>{t('face.timeoutText')}</Text>
          <Button label={t('face.retry')} icon="refresh" onPress={restart} />
          <Button label={t('face.cantDo')} variant="secondary" onPress={() => onPlain('cannot')} />
        </View>
      ) : (
        <View style={[styles.bottom, { paddingBottom: insets.bottom + spacing.lg }]}>
          <Text
            style={[styles.hint, good && styles.hintGood]}
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
          >
            {hintText}
          </Text>
          <Button label={t('face.cantDo')} variant="secondary" onPress={() => onPlain('cannot')} style={styles.cant} />
        </View>
      )}
    </View>
  );
}

/** A chevron beside the oval on the side she should turn to; it pulses unless she has asked for less motion. */
function PoseArrow({
  pose,
  oval,
  reduceMotion,
}: {
  pose: (typeof POSE_STEPS)[number];
  oval: { width: number; height: number; left: number; top: number };
  reduceMotion: boolean;
}) {
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (reduceMotion) {
      opacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.35, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduceMotion, opacity]);

  const size = 56;
  const place =
    pose === 'left'
      ? { left: oval.left - size, top: oval.top + oval.height / 2 - size / 2 }
      : pose === 'right'
        ? { left: oval.left + oval.width, top: oval.top + oval.height / 2 - size / 2 }
        : pose === 'up'
          ? { left: oval.left + oval.width / 2 - size / 2, top: oval.top - size }
          : { left: oval.left + oval.width / 2 - size / 2, top: oval.top + oval.height };
  const icon = POSE_ICON[pose];
  return (
    <Animated.View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={[styles.arrow, place, { opacity, width: size, height: size, transform: [{ rotate: icon.rotate }] }]}
    >
      <Icon name={icon.name} size={40} color={colors.onPrimary} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BLACK },
  oval: { position: 'absolute', borderWidth: 4, borderRadius: radius.pill },
  arrow: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  review: StyleSheet.absoluteFill,
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: spacing.lg, gap: spacing.xs, backgroundColor: colors.scrim, paddingBottom: spacing.md },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  bars: { flex: 1, flexDirection: 'row', gap: 4 },
  bar: { flex: 1, height: 6, borderRadius: 3, backgroundColor: 'rgba(255, 255, 255, 0.3)' },
  barDone: { backgroundColor: colors.fresh },
  barNow: { backgroundColor: colors.onPrimary },
  close: { width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  count: { fontSize: font.sm, color: colors.onPrimary, opacity: 0.8 },
  title: { fontSize: font.xl, lineHeight: 28, fontWeight: '700', color: colors.onPrimary },
  text: { fontSize: font.md, lineHeight: 21, color: colors.onPrimary },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: spacing.lg, gap: spacing.md },
  hint: {
    alignSelf: 'center',
    textAlign: 'center',
    fontSize: font.lg,
    lineHeight: 24,
    fontWeight: '600',
    color: colors.onPrimary,
    backgroundColor: colors.scrim,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    overflow: 'hidden',
  },
  hintGood: { backgroundColor: colors.fresh },
  cant: { minHeight: 48 },
  timeout: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.scrim,
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
});
