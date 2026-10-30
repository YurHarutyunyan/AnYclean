// The five steps of a cleaner's application, shared by the app's progress card and the server's reminders.
export const APPLICATION_STEPS = ['details', 'home', 'selfie', 'id', 'submit'] as const;
export type ApplicationStep = (typeof APPLICATION_STEPS)[number];

export type ApplicationState = {
  districts: readonly unknown[];
  home: unknown;
  /** Stored verification photo kinds. */
  documents: readonly string[];
  submitted: boolean;
};

/** Each step with whether it is done; the application is sent only when the selfie and the ID front are in. */
export function applicationSteps(c: ApplicationState): { key: ApplicationStep; done: boolean }[] {
  const done: Record<ApplicationStep, boolean> = {
    details: c.districts.length > 0,
    home: !!c.home,
    selfie: c.documents.includes('selfie'),
    id: c.documents.includes('id_front'),
    submit: c.submitted,
  };
  return APPLICATION_STEPS.map((key) => ({ key, done: done[key] }));
}

/** The first step not done yet, or null when all five are. */
export const nextApplicationStep = (c: ApplicationState) => applicationSteps(c).find((s) => !s.done)?.key ?? null;

export const stepsLeft = (c: ApplicationState) => applicationSteps(c).filter((s) => !s.done).length;
