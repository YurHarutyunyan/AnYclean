// The guided selfie screen with the native camera and face detector replaced by fakes: frames are fed in by hand.
import { act } from 'react';

import type { FaceKit } from '@/lib/faceKit';
import { POSE_SIGNS, THRESHOLDS } from '@/lib/faceCapture';
import { render } from '@/test/render';

import { FaceCapture } from '../FaceCapture';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: object) => (options ? `${key} ${JSON.stringify(options)}` : key),
    i18n: { language: 'en' },
  }),
}));
jest.mock('expo-image', () => ({ Image: 'Image' }));

type Frames = (faces: unknown[]) => void;
type CameraProps = { onFacesDetected: Frames; onError: () => void; isActive: boolean };

const VIEW = { width: 400, height: 800 };
let camera: CameraProps;
let capture: jest.Mock;
let readBack: jest.Mock;
let cameraRenders: number;

/** A detected face in the preview, 220 wide and centred in the oval (see OVAL in lib/faceCapture). */
const face = (over: Record<string, number> = {}) => ({
  bounds: { x: 90, y: 220, width: 220, height: 280 },
  yawAngle: 0,
  pitchAngle: 0,
  rollAngle: 0,
  leftEyeOpenProbability: 0.95,
  rightEyeOpenProbability: 0.95,
  smilingProbability: 0.05,
  ...over,
});

function makeKit(): FaceKit {
  capture = jest.fn().mockResolvedValue({ filePath: '/tmp/selfie.jpg' });
  readBack = jest.fn().mockReturnValue([face()]);
  cameraRenders = 0;
  const photoOutput = { capturePhotoToFile: capture };
  const FakeCamera = (props: CameraProps) => {
    camera = props;
    cameraRenders++;
    return null;
  };
  return {
    vision: {
      usePhotoOutput: () => photoOutput,
      CommonResolutions: { FHD_4_3: { width: 1440, height: 1920 } },
    },
    faces: { Camera: FakeCamera, useImageFaceDetector: () => ({ detectFaces: readBack }) },
  } as unknown as FaceKit;
}

/** Shows the same faces every 100 ms for `ms`. */
async function show(faces: unknown[], ms: number) {
  for (let t = 0; t <= ms; t += 100) {
    await act(async () => {
      camera.onFacesDetected(faces);
      jest.advanceTimersByTime(100);
    });
  }
}

async function open() {
  const props = { onResult: jest.fn(), onPlain: jest.fn(), onClose: jest.fn() };
  const screen = await render(<FaceCapture kit={makeKit()} {...props} />);
  const root = screen.root.container.queryAll((n) => n.props.testID === 'face-capture')[0];
  await act(async () => {
    root.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, ...VIEW } } });
  });
  return { ...props, screen };
}

const HOLD = THRESHOLDS.holdMs + 200;
const left = face({ yawAngle: POSE_SIGNS.left * 30 });
const right = face({ yawAngle: POSE_SIGNS.right * 30 });
const up = face({ pitchAngle: POSE_SIGNS.up * 20 });
const down = face({ pitchAngle: POSE_SIGNS.down * 20 });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('FaceCapture', () => {
  it('walks through every step, takes the photo by itself and hands it back after "Use this photo"', async () => {
    const { screen, onResult, onPlain } = await open();
    expect(screen.text()).toContain('face.stepFace');

    await show([face()], HOLD);
    expect(screen.text()).toContain('face.stepClear');
    await show([face()], HOLD);
    expect(screen.text()).toContain('face.stepLeft');
    for (const pose of [left, right, up, down]) await show([pose], HOLD);
    await show([face()], HOLD);

    expect(capture).toHaveBeenCalledTimes(1);
    expect(screen.text()).toContain('face.previewTitle');
    await screen.press('face.use');
    expect(onResult).toHaveBeenCalledWith({
      uri: 'file:///tmp/selfie.jpg',
      how: { guided: '1', steps: 'face,clear,left,right,up,down,photo' },
    });
    expect(onPlain).not.toHaveBeenCalled();
  });

  it('tells her when there are two faces and does not move on', async () => {
    const { screen } = await open();
    await show([face(), face()], 2000);
    expect(screen.text()).toContain('face.hint_manyFaces');
    expect(screen.text()).toContain('face.stepFace');
  });

  it('tells her to show her eyes when they are hidden', async () => {
    const { screen } = await open();
    await show([face()], HOLD);
    await show([face({ leftEyeOpenProbability: 0.05, rightEyeOpenProbability: 0.05 })], 2000);
    expect(screen.text()).toContain('face.hint_eyesHidden');
    expect(screen.text()).toContain('face.stepClear');
  });

  it('keeps asking when the final photo has no face (dark or blurry) and does not hand anything back', async () => {
    const { screen, onResult } = await open();
    readBack.mockReturnValue([]);
    await show([face()], HOLD);
    await show([face()], HOLD);
    for (const pose of [left, right, up, down]) await show([pose], HOLD);
    await show([face()], HOLD);
    expect(capture).toHaveBeenCalled();
    expect(screen.text()).not.toContain('face.previewTitle');
    expect(screen.text()).toContain('face.stepPhoto');
    expect(onResult).not.toHaveBeenCalled();
  });

  it('offers a retry after a minute', async () => {
    const { screen, onPlain } = await open();
    await act(async () => {
      jest.advanceTimersByTime(THRESHOLDS.timeoutMs + 1000);
    });
    expect(screen.text()).toContain('face.timeoutTitle');
    await screen.press('face.retry');
    expect(screen.text()).toContain('face.stepFace');
    expect(screen.text()).not.toContain('face.timeoutTitle');
    expect(onPlain).not.toHaveBeenCalled();
  });

  it('sends the plain photo flagged "cannot" when she says she can not do it', async () => {
    const { screen, onPlain } = await open();
    await screen.press('face.cantDo');
    expect(onPlain).toHaveBeenCalledWith('cannot');
  });

  it('falls back to the plain photo, once, when the camera fails', async () => {
    const { onPlain } = await open();
    await act(async () => {
      camera.onError();
      camera.onError();
    });
    expect(onPlain).toHaveBeenCalledTimes(1);
    expect(onPlain).toHaveBeenCalledWith('unavailable');
  });

  it('does not rebuild the camera on every detector frame', async () => {
    await open();
    const before = cameraRenders;
    await show([face()], 300);
    expect(cameraRenders).toBe(before);
  });
});
