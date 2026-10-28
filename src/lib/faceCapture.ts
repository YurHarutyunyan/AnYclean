// The guided selfie, as plain logic: what the camera's face detector reports each frame goes in, the step she is on
// and what to tell her come out. No camera, no React; the screen (components/FaceCapture.tsx) feeds it frames.
import { FACE_STEPS, type FaceStep } from '@shared/guided';

/** What the detector saw in one camera frame; `box` and `size` are fractions of the preview, 0 to 1. */
export type FaceFrame = {
  /** How many faces were found. */
  faces: number;
  /** The one face, when `faces` is 1. */
  face?: {
    /** Centre of the face in the preview. */
    cx: number;
    cy: number;
    /** Width of the face as a fraction of the preview width. */
    size: number;
    /** Degrees. Yaw: turned to one side; pitch: head up or down; roll: head tilted to a shoulder. */
    yaw: number;
    pitch: number;
    roll: number;
    /** 0 to 1; undefined when the detector can't tell (eyes hidden, glasses, face turned away). */
    leftEye?: number;
    rightEye?: number;
    smile?: number;
  };
};

/** Why a frame doesn't count yet; 'ok' when it does. Drives the line of text under the oval. */
export type Hint =
  | 'ok'
  | 'noFace'
  | 'manyFaces'
  | 'tooFar'
  | 'tooClose'
  | 'offCentre'
  | 'tilted'
  | 'eyesHidden'
  | 'smiling';

export const POSE_STEPS = ['left', 'right', 'up', 'down'] as const;
export type PoseStep = (typeof POSE_STEPS)[number];

/** Thresholds, in one place so a phone test can tune them. Angles in degrees. */
export const THRESHOLDS = {
  /** Face width as a fraction of the preview width: smaller is too far, bigger too close. */
  minSize: 0.38,
  maxSize: 0.85,
  /** Looking to a side or up/down moves the face around a little; the pose steps only need this much. */
  minPoseSize: 0.28,
  /** How far the face centre may be from the oval's centre. */
  centreX: 0.14,
  centreY: 0.16,
  /** "Looking straight": at most this far turned, nodded or tilted. */
  frontalYaw: 12,
  frontalPitch: 12,
  frontalRoll: 15,
  /** A pose counts from this far. ML Kit reports pitch less far than yaw, so up/down need less. */
  poseYaw: 22,
  posePitch: 14,
  /** Each eye's open probability needs to be this high to count as open and visible. */
  eyeOpen: 0.5,
  /** Above this the face is smiling, which the final photo shouldn't be (a neutral face compares best to the ID). */
  smile: 0.7,
  /** A step is done once its condition holds this long, so a stray frame doesn't pass it. */
  holdMs: 500,
  /** A gap this short in the condition (a dropped frame) doesn't restart the hold. */
  graceMs: 200,
  /** The whole check; after it she is offered a retry. */
  timeoutMs: 60_000,
} as const;

/** The oval's centre in the preview, a little above the middle where a face sits when holding a phone. */
export const OVAL = { cx: 0.5, cy: 0.45 } as const;

/**
 * Which sign of the detector's yaw/pitch is which way. The detectors disagree between Android and iOS and between
 * mirrored and unmirrored previews, and this couldn't be tried on a phone. Any pose is accepted in any order
 * (see `advance`), so a wrong sign only makes the arrow on the screen point the other way; flip it here.
 */
export const POSE_SIGNS = { left: 1, right: -1, up: 1, down: -1 } as const;

const isPose = (step: FaceStep): step is PoseStep => (POSE_STEPS as readonly string[]).includes(step);

export type CaptureState = {
  /** `running`: steps in progress. `capturing`: ready for the final photo. `done`: the photo passed. `timeout`. */
  phase: 'running' | 'capturing' | 'done' | 'timeout';
  startedAt: number;
  /** Steps done, in the order they were done. */
  completed: FaceStep[];
  /** The step being held right now (poses can be done in any order) and since when; null when not holding. */
  holding: FaceStep | null;
  holdSince: number | null;
  /** When the condition was last true, for the grace period. */
  lastOk: number | null;
  hint: Hint;
};

export const start = (now: number): CaptureState => ({
  phase: 'running',
  startedAt: now,
  completed: [],
  holding: null,
  holdSince: null,
  lastOk: null,
  hint: 'noFace',
});

/** The step to show her: the first one not done yet, in the order of FACE_STEPS. Null when all are. */
export const currentStep = (state: CaptureState): FaceStep | null =>
  FACE_STEPS.find((s) => !state.completed.includes(s)) ?? null;

/** Done steps out of all, for the progress indicator. */
export const progress = (state: CaptureState) => ({ done: state.completed.length, total: FACE_STEPS.length });

const eyes = (f: NonNullable<FaceFrame['face']>) => [f.leftEye, f.rightEye];

/** What is wrong with the face's size and place, or 'ok'. */
function placement(f: NonNullable<FaceFrame['face']>, minSize: number): Hint {
  if (f.size < minSize) return 'tooFar';
  if (f.size > THRESHOLDS.maxSize) return 'tooClose';
  if (Math.abs(f.cx - OVAL.cx) > THRESHOLDS.centreX || Math.abs(f.cy - OVAL.cy) > THRESHOLDS.centreY) return 'offCentre';
  return 'ok';
}

const looksStraight = (f: NonNullable<FaceFrame['face']>) =>
  Math.abs(f.yaw) <= THRESHOLDS.frontalYaw &&
  Math.abs(f.pitch) <= THRESHOLDS.frontalPitch &&
  Math.abs(f.roll) <= THRESHOLDS.frontalRoll;

/** Both eyes open and seen. Glasses with dark lenses, a mask or a hat low over the eyes usually fail this. */
const eyesVisible = (f: NonNullable<FaceFrame['face']>) =>
  eyes(f).every((p) => p !== undefined && p >= THRESHOLDS.eyeOpen);

/**
 * Judges a frame for one step: 'ok' or what is wrong. `face`: one face, big enough, in the oval, looking straight.
 * `clear`: the same, and both eyes open and seen. `photo`: the same, and not smiling. Poses are judged by `poseOf`.
 */
export function check(step: FaceStep, frame: FaceFrame): Hint {
  if (frame.faces > 1) return 'manyFaces';
  if (frame.faces === 0 || !frame.face) return 'noFace';
  const f = frame.face;
  const placed = placement(f, THRESHOLDS.minSize);
  if (placed !== 'ok') return placed;
  if (!looksStraight(f)) return 'tilted';
  if (step === 'face') return 'ok';
  if (!eyesVisible(f)) return 'eyesHidden';
  if (step === 'photo' && (f.smile ?? 0) > THRESHOLDS.smile) return 'smiling';
  return 'ok';
}

/** The pose this frame shows, among the given ones; null if none (or the face is lost, many, or too small). */
export function poseOf(frame: FaceFrame, wanted: readonly PoseStep[]): PoseStep | null {
  if (frame.faces !== 1 || !frame.face || frame.face.size < THRESHOLDS.minPoseSize) return null;
  const { yaw, pitch } = frame.face;
  return (
    wanted.find((p) => {
      const sign = POSE_SIGNS[p];
      return p === 'left' || p === 'right' ? yaw * sign >= THRESHOLDS.poseYaw : pitch * sign >= THRESHOLDS.posePitch;
    }) ?? null
  );
}

/** What is wrong when no pose is shown: no face, several, or the face too small/far; else 'ok' (keep turning). */
function poseHint(frame: FaceFrame): Hint {
  if (frame.faces > 1) return 'manyFaces';
  if (frame.faces === 0 || !frame.face) return 'noFace';
  return frame.face.size < THRESHOLDS.minPoseSize ? 'tooFar' : 'ok';
}

/** The step a frame can complete right now, with the hint to show. Poses: any pose not done yet counts. */
function candidate(state: CaptureState, frame: FaceFrame): { step: FaceStep | null; hint: Hint } {
  const next = currentStep(state);
  if (next === null) return { step: null, hint: 'ok' };
  if (!isPose(next)) {
    const hint = check(next, frame);
    return { step: hint === 'ok' ? next : null, hint };
  }
  const wanted = POSE_STEPS.filter((p) => !state.completed.includes(p));
  const pose = poseOf(frame, wanted);
  return { step: pose, hint: pose ? 'ok' : poseHint(frame) };
}

/**
 * Takes one detector frame at time `now` (ms). A step is done once its condition has held for THRESHOLDS.holdMs; the
 * poses (left, right, up, down) are accepted in any order. After the last pose the photo step waits in `capturing`
 * until the face is straight and neutral, then `shouldCapture` says so. Gives a new state; the input isn't changed.
 */
export function advance(state: CaptureState, frame: FaceFrame, now: number): CaptureState {
  if (state.phase === 'done' || state.phase === 'timeout') return state;
  if (now - state.startedAt > THRESHOLDS.timeoutMs) return { ...state, phase: 'timeout', holding: null, holdSince: null };

  const { step, hint } = candidate(state, frame);
  const base = { ...state, hint };
  if (step === null) {
    // The condition is lost; a short gap is forgiven, a longer one restarts the hold.
    const forgiven = state.lastOk !== null && now - state.lastOk <= THRESHOLDS.graceMs;
    if (forgiven) return base;
    return { ...base, phase: state.phase === 'capturing' ? 'running' : state.phase, holding: null, holdSince: null };
  }
  const sameHold = state.holding === step && state.holdSince !== null;
  const holdSince = sameHold ? state.holdSince! : now;
  const next = { ...base, holding: step, holdSince, lastOk: now };
  // The photo step is finished by `finish` once the picture has passed the check; here it only gets ready.
  if (step === 'photo') return { ...next, phase: now - holdSince >= THRESHOLDS.holdMs ? 'capturing' : 'running' };
  if (now - holdSince < THRESHOLDS.holdMs) return next;
  const completed = [...state.completed, step];
  return { ...next, completed, holding: null, holdSince: null, lastOk: null };
}

/** True when the screen should take the final photo now. */
export const shouldCapture = (state: CaptureState) => state.phase === 'capturing';

/**
 * The final photo was taken and read back by the detector: it passes if it shows one straight, neutral, eyes-open
 * face as in the `photo` step. On a pass the check is done; otherwise back to waiting for a good frame.
 */
export function finish(state: CaptureState, photo: FaceFrame): CaptureState {
  const hint = check('photo', photo);
  if (hint === 'ok') {
    return { ...state, phase: 'done', completed: [...state.completed, 'photo'], hint, holding: null, holdSince: null };
  }
  return { ...state, phase: 'running', hint, holding: null, holdSince: null, lastOk: null };
}

/** What the app sends with the selfie when the check passed (see shared/guided.ts). */
export const guideFields = (state: CaptureState) => ({ guided: '1', steps: state.completed.join(',') });

/** A face as the detector library reports it (the fields used here). */
export type DetectedFace = {
  bounds: { x: number; y: number; width: number; height: number };
  yawAngle: number;
  pitchAngle: number;
  rollAngle: number;
  leftEyeOpenProbability?: number;
  rightEyeOpenProbability?: number;
  smilingProbability?: number;
};

/**
 * Turns the detector's faces into a FaceFrame. `view` is the size the bounds are measured in (the preview, in points);
 * without it (a photo read back from a file, whose pixel size and rotation are not known here) only the count, the
 * angles, the eyes and the smile are checked and the face is taken as well placed.
 */
export function toFrame(faces: readonly DetectedFace[], view?: { width: number; height: number }): FaceFrame {
  const f = faces[0];
  if (faces.length !== 1 || !f) return { faces: faces.length };
  const placed = view
    ? {
        cx: (f.bounds.x + f.bounds.width / 2) / view.width,
        cy: (f.bounds.y + f.bounds.height / 2) / view.height,
        size: f.bounds.width / view.width,
      }
    : { cx: OVAL.cx, cy: OVAL.cy, size: (THRESHOLDS.minSize + THRESHOLDS.maxSize) / 2 };
  return {
    faces: 1,
    face: {
      ...placed,
      yaw: f.yawAngle,
      pitch: f.pitchAngle,
      roll: f.rollAngle,
      leftEye: f.leftEyeOpenProbability,
      rightEye: f.rightEyeOpenProbability,
      smile: f.smilingProbability,
    },
  };
}

/** She wants another final photo: back to the photo step, with a fresh minute. */
export const retake = (state: CaptureState, now: number): CaptureState => ({
  ...state,
  phase: 'running',
  startedAt: now,
  completed: state.completed.filter((s) => s !== 'photo'),
  holding: null,
  holdSince: null,
  lastOk: null,
});
