# Guided face capture (the cleaner's selfie)

When a cleaner applies in the app, her selfie is taken with a guided camera, like in a bank app: one face in an oval,
"take off glasses, hat and mask", then turn the head left, right, up and down, then the photo is taken by itself.
Everything runs on the phone. No photo goes to a third party, and no paid verification service is used (backlog H17).

Code: `src/lib/faceCapture.ts` (the rules, no React), `src/components/FaceCapture.tsx` (camera, text, buttons),
`src/lib/faceKit.ts` (loads the native modules lazily), `src/components/CleanerVerification.tsx` (uses it for the
selfie only). Server: `PUT /cleaner/documents/selfie` (see `server/README.md`, Verification).

**Status: written and unit-tested, never run on a phone.** The agent that wrote it had no device. The
logic (steps, thresholds, hold time, timeout) and the screen with a fake detector are tested in jest; the real camera,
the real ML Kit numbers and the Vision Camera API calls were written from the library sources and docs only. Expect to
tune the thresholds below after the first test on a real phone.

## Which library (research, October 2026)

Checked in this order.

1. **Expo itself: nothing for SDK 58.**
   - `expo-camera` has no face detection and no frame processors. Its SDK 58 page lists barcode scanning only
     (`onBarcodeScanned`, `launchScanner`): https://docs.expo.dev/versions/v58.0.0/sdk/camera/
   - `expo-face-detector` is gone from the SDK: https://docs.expo.dev/versions/v58.0.0/sdk/facedetector/ is a 404, and
     its npm package https://www.npmjs.com/package/expo-face-detector has no dist-tag after `sdk-51`.
   - The docs index https://docs.expo.dev/llms.txt has no face detection page.
2. **react-native-vision-camera 5 + `react-native-vision-camera-face-detector` (chosen).**
   - Vision Camera 5 (Margelo, Nitro modules based) is the maintained camera library for React Native; version 4 is
     "no longer actively maintained": https://github.com/mrousavy/react-native-vision-camera ,
     docs https://visioncamera.margelo.com/docs . Installed: 5.2.3.
   - The plugin https://github.com/luicfrr/react-native-vision-camera-face-detector (2.1.0, pushed October 2026, MIT)
     runs Google ML Kit face detection natively on each camera frame and calls back to JS with the faces. It needs no
     worklets or Reanimated in our setup (it uses `useFaceDetectorOutput`, a native camera output, not a JS frame
     processor). Per face it gives: bounds, `yawAngle`, `pitchAngle`, `rollAngle`, `leftEyeOpenProbability`,
     `rightEyeOpenProbability`, `smilingProbability`, and optionally landmarks and contours. It also reads faces from a
     still image file (`useImageFaceDetector`), which we use to check the final photo.
   - Expo setup: Vision Camera has no config plugin. Its Expo page asks for the camera permission in `app.json`
     (`NSCameraUsageDescription` is already set by the `expo-image-picker` plugin; we added
     `android.permissions: ["android.permission.CAMERA"]`). Native code is autolinked, so Continuous Native Generation
     works: no manual `ios/` or `android/` edits. (https://visioncamera.margelo.com/docs)
3. **Others looked at, not chosen.**
   - `@infinitered/react-native-mlkit-face-detection` (5.0.0, November 2025): an Expo module around ML Kit that works on
     image files, not on a live preview, so no live guidance (README not read in depth).
   - Vision Camera 4 frame processors + older face plugins: V4 is unmaintained.
   - Apple Vision directly (an own Expo module, iOS only) and TensorFlow.js models: more code or much heavier, and
     Android would still need its own answer.

ML Kit docs: https://developers.google.com/ml-kit/vision/face-detection/android and
https://developers.google.com/ml-kit/vision/face-detection/ios .

### What it costs

- **Expo Go no longer works for this screen.** It needs a development build (`eas build --profile development`) or a
  store build. In Expo Go and on the web the selfie falls back to the plain camera (below).
- **Android:** the plugin uses the bundled ML Kit model (`com.google.mlkit:face-detection`): ML Kit documents "about
  6.9 MB" of app size for it. Vision Camera's and Nitro's native libraries add more; the total was not measured
  (compare an `eas build` size before and after).
- **iOS:** pod `GoogleMLKit/FaceDetection` (64-bit devices only). The plugin needs iOS 15.5; `expo-image` already needs
  16.4, so nothing to change. **ML Kit has no arm64 simulator slice, so iOS needs a real iPhone for testing**
  (the plugin README lists this as a known bug).
- Needs the New Architecture (Nitro modules); Expo SDK 58 has it on by default.
- Four new packages: `react-native-vision-camera`, `react-native-vision-camera-face-detector`,
  `react-native-nitro-modules`, `react-native-nitro-image`.
- **Privacy:** the photo and the video frames stay on the phone for the check, and the final photo goes to our server
  as before. The ML Kit SDK itself reports technical diagnostics to Google (device model, OS, app package, latency,
  error codes, not image content, per https://developers.google.com/ml-kit/android-data-disclosure). The privacy policy
  says the photos are seen only by our dispatchers, which stays true. When filling the Google Play "Data safety" form and
  the Apple privacy labels, declare the diagnostics.

## How the flow works

1. `CleanerVerification` asks for the camera permission (the existing notice if she says no). If this build has the
   native modules (`loadFaceKit()` is not null) the full-screen `FaceCapture` opens.
2. Steps, shown with a progress bar of 7 segments, a large title, a line of help, and a hint line that says what is
   wrong right now (spoken-friendly, hy/ru/en):

| Step | What must hold for 0.5 s |
| --- | --- |
| `face` Face the camera, one face only | exactly 1 face, width 38 to 85 % of the screen, centre within 14 % (x) and 16 % (y) of the oval, yaw/pitch within 12, roll within 15 degrees |
| `clear` Take off glasses, hat and mask | the same, and both eyes open probability at least 0.5 (and reported at all) |
| `left`, `right`, `up`, `down` | yaw at least 22 degrees (sideways) or pitch at least 14 degrees (up/down), exactly 1 face, width at least 28 % |
| `photo` Hold still | like `clear`, and smile probability at most 0.7; then the app takes the photo by itself |

   All numbers are in `THRESHOLDS` in `src/lib/faceCapture.ts`.
   - A step is done when its condition has held 0.5 s. A gap in the condition of up to 0.2 s (a dropped frame) is
     forgiven; a longer gap restarts the hold.
   - The four poses can be done **in any order** (the screen shows them in the order left, right, up, down, but any pose
     not done yet counts). This is on purpose: the sign of the detector's yaw/pitch (which way is "left") differs between
     Android and iOS and with the mirrored preview, and could not be tried. If a sign is wrong the arrow on the screen
     points the other way for that step, and the cleaner still ends up turning both ways. Fix: flip the sign in
     `POSE_SIGNS`.
   - Each finished step gives a haptic tick (iOS only, like the rest of the app) and the new step is announced to screen
     readers. The arrow pulses unless the phone's "reduce motion" is on (then the arrow is still, and the screen
     appears without a slide).
3. After the poses the app takes the photo with Vision Camera (`capturePhotoToFile`, JPEG, 1440x1920), reads it back
   with the image face detector and applies the `photo` check to it (one face, straight, eyes open, not smiling). A
   photo that fails (no face found because it is dark or blurry, two faces) sends her back to waiting for a good frame.
   A photo that passes is shown with **Retake** and **Use this photo**.
4. The upload carries `guided=1` and `steps=face,clear,left,right,up,down,photo`.

Other cases:

- **60 seconds** after the start: a friendly "That took a while" with Try again and "I can't do this".
- **App goes to the background:** the camera stops; on return the steps start again from the first.
- **"I can't do this, take a plain photo"** is on every screen: it opens the system camera and the upload carries
  `note=cannot`, so the dispatcher sees the photo was not guided. (Skipping to the plain camera without saying so is not
  possible when the detector is there.)
- **No native modules** (Expo Go, web, a build without them) or the camera fails (no front camera, simulator, an error
  while drawing): the system camera as before, a short note on the screen, and the upload carries `note=unavailable`.
  The native modules are loaded lazily inside try/catch (`src/lib/faceKit.ts`; on web `faceKit.web.ts` returns null so the
  web bundle never sees them), and the guided screen sits inside an error boundary.
- **Camera permission denied:** the existing "camera is needed" notice.

## What the check can and cannot tell (be honest with the owner)

- ML Kit gives no "glasses", "hat" or "mask" attribute. We use eye-open probabilities as a cue: dark lenses, a brim or
  hair over the eyes, or closed eyes often make them low or missing, and then the `clear` step does not pass. Clear
  glasses, a thin hat, or a mask over the nose and mouth may well pass. **The dispatcher still looks at every selfie**
  and compares it with the ID; the in-app check makes bad photos rarer, it does not replace her.
- "Not too dark or blurry" is only indirect: a face the detector cannot find or read is refused. There is no separate
  brightness or sharpness measurement.
- It is not liveness detection. A photo of a photo, or of a screen, that is turned in front of the camera can pass the
  poses (a flat photo cannot really turn, but a video can). The server cannot re-check anything.
- **The server does not trust the flag.** `guided=1` is sent by the app; any client can send it. The admin badge
  ("Guided face check passed" or "Plain photo, not guided") is a hint for the dispatcher, not a security control. The
  server only counts it as guided when all seven steps are listed.

## ID photos

Not changed: they still use the system camera. A framing overlay would mean our own camera screen for them too, and a
sharpness or darkness check would need pixel analysis that the face detector does not give; neither is cheap with the
library chosen. Left as a separate backlog item (H18).

## Testing

- Automated: `npx jest` (state machine in `src/lib/__tests__/faceCapture.test.ts`; the screen with a fake camera and
  detector in `src/components/__tests__/FaceCapture.test.tsx`; the selfie wiring in
  `src/__tests__/cleanerVerificationGuided.test.tsx`), `cd server && npm test` (upload fields, migration, panel badge).
- On devices (nothing below has been done yet):
  1. `eas build --profile development --platform android` and `--platform ios` (needs a real iPhone), install, start with
     `npx expo start --dev-client`.
  2. Sign in with a new phone, apply as a cleaner, open the verification section, tap Selfie.
  3. Check: the oval and the front camera appear; the hint reacts when you cover the camera, when a second person
     steps in, when you move away or off centre; sunglasses or a hand over the eyes keep step 2 from passing.
  4. Check the poses: the arrow shows left, you turn to your left, and it passes. **If the arrow's direction does not
     match, flip the sign in `POSE_SIGNS`** (and tell the agent which phone). Check up and down need a natural nod.
  5. Check the photo: taken by itself, not mirrored badly, the preview shows it, Retake works, Use this photo uploads.
  6. Open `/admin/cleaners`: the application shows the badge "Guided face check passed"; the photo is the one you took.
  7. Try "I can't do this" (badge: plain photo, she chose the plain photo), Expo Go (plain camera and the note; badge:
     her phone cannot detect faces), the app going to the background in the middle, the 60 second timeout, camera
     permission denied, a language of each of hy/ru/en (the texts were written without a native check).
  8. Watch the speed on a cheap Android phone; if frames are slow, lower the camera resolution or `performanceMode`.
- Things most likely to need a change after the first run: `POSE_SIGNS`; the face-size and centre limits (ML Kit's box is
  tight around the face, the oval is 68 % of the width); the pose angles (ML Kit reports pitch over a smaller range than
  yaw); whether `autoMode` gives the face box in view points on both platforms (the code divides by the screen size);
  whether the front-camera photo comes out mirrored.
