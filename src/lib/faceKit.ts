// The native camera and face detector, loaded when first asked for. They need a development build: in Expo Go the
// native modules are missing and loading fails, and the caller falls back to the plain camera. (faceKit.web.ts: none.)
import type * as VisionCamera from 'react-native-vision-camera';
import type * as FaceDetector from 'react-native-vision-camera-face-detector';

export type FaceKit = { vision: typeof VisionCamera; faces: typeof FaceDetector };

let kit: FaceKit | null | undefined;

/** The camera + face detector, or null when this build doesn't have them (Expo Go, web). Loaded once. */
export function loadFaceKit(): FaceKit | null {
  if (kit !== undefined) return kit;
  try {
    kit = {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      vision: require('react-native-vision-camera') as typeof VisionCamera,
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      faces: require('react-native-vision-camera-face-detector') as typeof FaceDetector,
    };
  } catch {
    kit = null;
  }
  return kit;
}
