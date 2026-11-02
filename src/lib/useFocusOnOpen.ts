// Moves screen-reader focus to a dialog's title once the dialog is open. On native this is AccessibilityInfo; on
// the web the element is focused directly. Any failure is ignored: focus is a nicety.
import { useEffect, useRef } from 'react';
import { AccessibilityInfo, findNodeHandle, Platform, type TextInstance } from 'react-native';

const FOCUS_DELAY_MS = 150; // the modal needs a moment to mount before it can take focus

export function useFocusOnOpen(open: boolean) {
  const ref = useRef<TextInstance>(null);
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      try {
        const node = ref.current;
        if (!node) return;
        if (Platform.OS === 'web') {
          (node as unknown as { focus?: () => void }).focus?.();
          return;
        }
        const handle = findNodeHandle(node);
        if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
      } catch {
        // ignore
      }
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [open]);
  return ref;
}
