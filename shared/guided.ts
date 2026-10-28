// The in-app face check before the selfie. The app reports how the photo was taken; the server stores it for the
// dispatcher to see. It is a hint, not proof: any client can send these fields.

/** Steps of the check, in the order the app shows them. `photo`: the final frontal photo passed the check too. */
export const FACE_STEPS = ['face', 'clear', 'left', 'right', 'up', 'down', 'photo'] as const;
export type FaceStep = (typeof FACE_STEPS)[number];

/** Why a selfie was not guided: she asked for the plain photo, or her phone can't detect faces (Expo Go, web). */
export const GUIDE_NOTES = ['cannot', 'unavailable'] as const;
export type GuideNote = (typeof GUIDE_NOTES)[number];

/** How a verification photo was taken. `note` is '' for guided photos and for older app builds. */
export type PhotoGuide = { guided: boolean; steps: FaceStep[]; note: GuideNote | '' };

/** Reads the app's `guided`, `steps` and `note` form fields. Guided counts only with every step reported. */
export function parseGuide(fields: { guided?: unknown; steps?: unknown; note?: unknown }): PhotoGuide {
  const steps = String(fields.steps ?? '')
    .split(',')
    .filter((s): s is FaceStep => (FACE_STEPS as readonly string[]).includes(s));
  const note = GUIDE_NOTES.find((n) => n === fields.note) ?? '';
  const guided = fields.guided === '1' && FACE_STEPS.every((s) => steps.includes(s));
  return { guided, steps: guided ? steps : [], note: guided ? '' : note };
}
