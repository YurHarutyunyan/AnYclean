import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

/**
 * Runs `load` when the screen gets focus and, while `poll` is true, every `ms` after that. A tick is skipped while
 * the previous `load` is still running, and polling pauses while the app is in the background; coming back to the
 * foreground refreshes at once. `load` should handle its own errors.
 */
export function usePolling(load: () => Promise<unknown> | void, ms: number, poll = true) {
  // Read at each tick: when polling becomes pointless (the order is final), the screen isn't reloaded for it.
  const pollRef = useRef(poll);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);

  useFocusEffect(
    useCallback(() => {
      let busy = false;
      let timer: ReturnType<typeof setInterval> | undefined;

      const run = () => {
        if (busy) return;
        busy = true;
        Promise.resolve(load())
          .catch(() => {})
          .finally(() => {
            busy = false;
          });
      };
      const stop = () => {
        clearInterval(timer);
        timer = undefined;
      };
      const tick = () => (pollRef.current ? run() : stop());
      const start = () => {
        if (!timer) timer = setInterval(tick, ms);
      };

      run();
      // Only an explicit background/inactive counts as paused: the state can be unknown right at launch.
      if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') start();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          run();
          start();
        } else {
          stop();
        }
      });
      return () => {
        stop();
        subscription.remove();
      };
    }, [load, ms]),
  );
}
