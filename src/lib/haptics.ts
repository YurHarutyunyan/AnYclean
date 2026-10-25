import * as Haptics from 'expo-haptics';

// iOS only: Android haptics vary a lot by device and the web has none.
const enabled = process.env.EXPO_OS === 'ios';

/** Light tick for selections, toggles and steppers. */
export function selectionFeedback() {
  if (enabled) Haptics.selectionAsync();
}

/** Confirmation for a completed action, e.g. a placed order. */
export function successFeedback() {
  if (enabled) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
}
