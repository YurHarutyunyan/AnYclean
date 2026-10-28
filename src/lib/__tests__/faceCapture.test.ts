import { FACE_STEPS } from '@shared/guided';

import {
  advance,
  type CaptureState,
  check,
  currentStep,
  type FaceFrame,
  finish,
  guideFields,
  POSE_SIGNS,
  poseOf,
  progress,
  shouldCapture,
  retake,
  start,
  toFrame,
  THRESHOLDS,
} from '../faceCapture';

const straight = (over: Partial<NonNullable<FaceFrame['face']>> = {}): FaceFrame => ({
  faces: 1,
  face: { cx: 0.5, cy: 0.45, size: 0.55, yaw: 0, pitch: 0, roll: 0, leftEye: 0.95, rightEye: 0.9, smile: 0.05, ...over },
});
const turned = (yaw: number, pitch: number): FaceFrame => straight({ yaw, pitch, size: 0.45 });
const NONE: FaceFrame = { faces: 0 };

/** Feeds the same frame every 100 ms for `ms`, from `from`. Returns the state and the time reached. */
function feed(state: CaptureState, frame: FaceFrame, from: number, ms: number): [CaptureState, number] {
  let s = state;
  let t = from;
  for (; t <= from + ms; t += 100) s = advance(s, frame, t);
  return [s, t];
}

const HOLD = THRESHOLDS.holdMs + 100;
const LEFT = turned(POSE_SIGNS.left * 30, 0);
const RIGHT = turned(POSE_SIGNS.right * 30, 0);
const UP = turned(0, POSE_SIGNS.up * 20);
const DOWN = turned(0, POSE_SIGNS.down * 20);

/** Runs face and clear, ready for the poses. */
function toPoses(): [CaptureState, number] {
  let [s, t] = feed(start(0), straight(), 0, HOLD);
  [s, t] = feed(s, straight(), t, HOLD);
  return [s, t];
}

describe('check', () => {
  it('names what is wrong with the face', () => {
    expect(check('face', NONE)).toBe('noFace');
    expect(check('face', { faces: 2, face: straight().face })).toBe('manyFaces');
    expect(check('face', { faces: 2 })).toBe('manyFaces'); // as toFrame reports several faces: no single face
    expect(check('face', straight({ size: 0.2 }))).toBe('tooFar');
    expect(check('face', straight({ size: 0.95 }))).toBe('tooClose');
    expect(check('face', straight({ cx: 0.8 }))).toBe('offCentre');
    expect(check('face', straight({ cy: 0.1 }))).toBe('offCentre');
    expect(check('face', straight({ yaw: 25 }))).toBe('tilted');
    expect(check('face', straight({ pitch: -20 }))).toBe('tilted');
    expect(check('face', straight({ roll: 30 }))).toBe('tilted');
    expect(check('face', straight())).toBe('ok');
  });

  it('wants both eyes open and seen for the clear and photo steps only', () => {
    expect(check('face', straight({ leftEye: 0.1 }))).toBe('ok');
    expect(check('clear', straight({ leftEye: 0.1 }))).toBe('eyesHidden');
    expect(check('clear', straight({ rightEye: undefined }))).toBe('eyesHidden');
    expect(check('photo', straight({ leftEye: undefined, rightEye: undefined }))).toBe('eyesHidden');
  });

  it('wants a neutral face for the photo', () => {
    expect(check('clear', straight({ smile: 0.95 }))).toBe('ok');
    expect(check('photo', straight({ smile: 0.95 }))).toBe('smiling');
    expect(check('photo', straight({ smile: undefined }))).toBe('ok');
  });
});

describe('poseOf', () => {
  it('reads each pose from yaw and pitch, with the sign table', () => {
    const all = ['left', 'right', 'up', 'down'] as const;
    expect(poseOf(LEFT, all)).toBe('left');
    expect(poseOf(RIGHT, all)).toBe('right');
    expect(poseOf(UP, all)).toBe('up');
    expect(poseOf(DOWN, all)).toBe('down');
    expect(poseOf(straight(), all)).toBeNull();
  });

  it('needs the turn to be far enough, one face, and the face not too small', () => {
    expect(poseOf(turned(POSE_SIGNS.left * 15, 0), ['left'])).toBeNull();
    expect(poseOf(turned(0, POSE_SIGNS.up * 8), ['up'])).toBeNull();
    expect(poseOf({ faces: 2, face: LEFT.face }, ['left'])).toBeNull();
    expect(poseOf(straight({ yaw: POSE_SIGNS.left * 30, size: 0.1 }), ['left'])).toBeNull();
    expect(poseOf(NONE, ['left'])).toBeNull();
  });

  it('only counts the poses asked for', () => {
    expect(poseOf(LEFT, ['right', 'up'])).toBeNull();
  });
});

describe('advance', () => {
  it('starts on the face step with no face', () => {
    const s = start(0);
    expect([currentStep(s), s.phase, s.hint, progress(s)]).toEqual(['face', 'running', 'noFace', { done: 0, total: 7 }]);
  });

  it('holds a step for half a second before it counts', () => {
    let s = advance(start(0), straight(), 0);
    s = advance(s, straight(), THRESHOLDS.holdMs - 50);
    expect(s.completed).toEqual([]);
    s = advance(s, straight(), THRESHOLDS.holdMs);
    expect(s.completed).toEqual(['face']);
    expect(currentStep(s)).toBe('clear');
  });

  it('restarts the hold when the face is lost for longer than the grace period', () => {
    let s = advance(start(0), straight(), 0);
    s = advance(s, straight(), 300);
    s = advance(s, NONE, 300 + THRESHOLDS.graceMs + 50);
    expect(s.holdSince).toBeNull();
    s = advance(s, straight(), 800);
    s = advance(s, straight(), 800 + THRESHOLDS.holdMs - 50);
    expect(s.completed).toEqual([]);
    s = advance(s, straight(), 800 + THRESHOLDS.holdMs);
    expect(s.completed).toEqual(['face']);
  });

  it('forgives one dropped frame', () => {
    let s = advance(start(0), straight(), 0);
    s = advance(s, straight(), 250);
    s = advance(s, NONE, 400); // a fluke
    s = advance(s, straight(), 500);
    expect(s.completed).toEqual(['face']);
  });

  it('reports several faces and no face, and does not advance on them', () => {
    const [many] = feed(start(0), { faces: 3, face: straight().face }, 0, 2000);
    expect([many.hint, many.completed]).toEqual(['manyFaces', []]);
    const [none] = feed(start(0), NONE, 0, 2000);
    expect([none.hint, none.completed]).toEqual(['noFace', []]);
  });

  it('does not pass the clear step with the eyes hidden (glasses, hat, mask cues)', () => {
    let [s, t] = feed(start(0), straight(), 0, HOLD);
    expect(currentStep(s)).toBe('clear');
    [s, t] = feed(s, straight({ leftEye: 0.05, rightEye: 0.1 }), t, 3000);
    expect([s.hint, currentStep(s)]).toEqual(['eyesHidden', 'clear']);
    [s] = feed(s, straight(), t, HOLD);
    expect(currentStep(s)).toBe('left');
  });

  it('does not take a pose before the clear step is done', () => {
    const [s] = feed(start(0), LEFT, 0, 2000);
    expect(s.completed).toEqual([]);
  });

  it('reaches each pose in order', () => {
    let [s, t] = toPoses();
    expect(currentStep(s)).toBe('left');
    for (const [frame, pose] of [[LEFT, 'left'], [RIGHT, 'right'], [UP, 'up'], [DOWN, 'down']] as const) {
      [s, t] = feed(s, frame, t, HOLD);
      expect(s.completed.at(-1)).toBe(pose);
    }
    expect(currentStep(s)).toBe('photo');
  });

  it('accepts the poses in any order', () => {
    let [s, t] = toPoses();
    for (const frame of [DOWN, UP, RIGHT, LEFT]) [s, t] = feed(s, frame, t, HOLD);
    expect(s.completed).toEqual(['face', 'clear', 'down', 'up', 'right', 'left']);
    expect(currentStep(s)).toBe('photo');
  });

  it('does not count a pose twice, nor a quick flick', () => {
    let [s, t] = toPoses();
    [s, t] = feed(s, LEFT, t, HOLD);
    [s, t] = feed(s, LEFT, t, HOLD); // still left: nothing more
    expect(s.completed.filter((x) => x === 'left')).toHaveLength(1);
    [s, t] = feed(s, RIGHT, t, 200); // too brief
    [s, t] = feed(s, straight(), t, 600);
    expect(s.completed).not.toContain('right');
  });

  it('restarts the hold when she switches pose halfway', () => {
    let [s, t] = toPoses();
    [s, t] = feed(s, LEFT, t, 300);
    [s, t] = feed(s, RIGHT, t, 300);
    expect(s.completed).toEqual(['face', 'clear']);
    expect(s.holding).toBe('right');
  });

  it('asks for the final photo once straight and neutral, not while smiling', () => {
    let [s, t] = toPoses();
    for (const frame of [LEFT, RIGHT, UP, DOWN]) [s, t] = feed(s, frame, t, HOLD);
    [s, t] = feed(s, straight({ smile: 0.95 }), t, 2000);
    expect([shouldCapture(s), s.hint]).toEqual([false, 'smiling']);
    [s, t] = feed(s, straight(), t, HOLD);
    expect(shouldCapture(s)).toBe(true);
    // Losing the face before the photo is taken cancels the request.
    s = advance(s, NONE, t + 1000);
    expect(shouldCapture(s)).toBe(false);
  });

  it('times out after 60 seconds and stays there', () => {
    const s = advance(start(0), NONE, THRESHOLDS.timeoutMs + 1);
    expect(s.phase).toBe('timeout');
    expect(advance(s, straight(), THRESHOLDS.timeoutMs + 2000)).toBe(s);
    expect(advance(start(0), NONE, THRESHOLDS.timeoutMs).phase).toBe('running');
  });
});

describe('finish', () => {
  function ready(): CaptureState {
    let [s, t] = toPoses();
    for (const frame of [LEFT, RIGHT, UP, DOWN, straight()]) [s, t] = feed(s, frame, t, HOLD);
    return s;
  }

  it('completes the check when the photo itself shows one straight face, and reports every step', () => {
    const s = finish(ready(), straight());
    expect(s.phase).toBe('done');
    expect(s.completed).toEqual([...FACE_STEPS]);
    expect(guideFields(s)).toEqual({ guided: '1', steps: 'face,clear,left,right,up,down,photo' });
  });

  it('sends her back to a good frame when the photo has no face or two (dark, blurry, someone behind)', () => {
    for (const photo of [NONE, { faces: 2, face: straight().face }, straight({ leftEye: 0.1 })]) {
      const s = finish(ready(), photo);
      expect([s.phase, s.completed]).toEqual(['running', ['face', 'clear', 'left', 'right', 'up', 'down']]);
      expect(currentStep(s)).toBe('photo');
    }
  });
});

describe('toFrame', () => {
  const face = {
    bounds: { x: 100, y: 200, width: 200, height: 260 },
    yawAngle: 3,
    pitchAngle: -2,
    rollAngle: 1,
    leftEyeOpenProbability: 0.9,
    rightEyeOpenProbability: 0.8,
    smilingProbability: 0.1,
  };

  it('measures the face against the preview', () => {
    const frame = toFrame([face], { width: 400, height: 800 });
    expect(frame.face).toMatchObject({ cx: 0.5, cy: 0.4125, size: 0.5, yaw: 3, pitch: -2, leftEye: 0.9, smile: 0.1 });
    expect(check('photo', frame)).toBe('ok');
  });

  it('counts faces, and takes the placement as fine without a preview size', () => {
    expect(toFrame([])).toEqual({ faces: 0 });
    expect(toFrame([face, face], { width: 400, height: 800 })).toEqual({ faces: 2 });
    expect(check('photo', toFrame([face]))).toBe('ok');
    expect(check('photo', toFrame([{ ...face, leftEyeOpenProbability: undefined }]))).toBe('eyesHidden');
  });
});

describe('retake', () => {
  it('goes back to the photo step with a fresh minute', () => {
    let [s, t] = toPoses();
    for (const frame of [LEFT, RIGHT, UP, DOWN, straight()]) [s, t] = feed(s, frame, t, HOLD);
    s = retake(finish(s, straight()), 90_000);
    expect([s.phase, currentStep(s), s.startedAt]).toEqual(['running', 'photo', 90_000]);
    expect(advance(s, NONE, 90_000 + 5000).phase).toBe('running');
  });
});
