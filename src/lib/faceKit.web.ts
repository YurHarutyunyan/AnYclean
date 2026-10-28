// On the web there is no on-device face detector: the plain photo flow is used. Same shape as faceKit.ts.
import type { FaceKit } from './faceKit';

export type { FaceKit };

export const loadFaceKit = (): FaceKit | null => null;
