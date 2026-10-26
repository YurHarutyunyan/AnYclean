// Optional crash and error reporting with Sentry (@sentry/react-native). Off unless EXPO_PUBLIC_SENTRY_DSN is
// set when the app is built, and off in Expo Go (it has no Sentry native module; use a development build).
// Sentry's default handlers catch unhandled JS errors and promise rejections; render errors come from the
// root layout's ErrorBoundary through captureError(). Every report goes through scrubEvent() first:
// no names, phone numbers, addresses, notes, codes, tokens, coordinates, request bodies or query strings.
// No performance tracing, screenshots, view hierarchy or session replay.
// The SDK is loaded lazily, so nothing of it runs (or is required) while error tracking is off.
import Constants, { ExecutionEnvironment } from 'expo-constants';

import { scrubBreadcrumb, scrubEvent, type BreadcrumbLike, type EventLike } from '@/lib/errorScrub';

export const SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN || '';

/** The parts of @sentry/react-native this app uses. */
type SentryApi = {
  init(options: Record<string, unknown>): void;
  captureException(error: unknown, hint?: { contexts?: Record<string, Record<string, unknown>> }): string;
  setTag(key: string, value: string): void;
};

let sentry: SentryApi | null = null;

/** True when reports can be sent from this build. */
export function errorTrackingEnabled(): boolean {
  return sentry !== null;
}

function loadSdk(): SentryApi | null {
  try {
    // Lazy on purpose: see the top of the file.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('@sentry/react-native') as SentryApi;
  } catch (e) {
    console.warn('Error tracking is off: @sentry/react-native could not be loaded', e);
    return null;
  }
}

/** Starts error tracking if this build has a DSN. Safe to call more than once; never throws. */
export function initErrorTracking(): void {
  if (sentry || !SENTRY_DSN || Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return;
  const sdk = loadSdk();
  if (!sdk) return;
  try {
    sdk.init({
      dsn: SENTRY_DSN,
      environment: process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT || (__DEV__ ? 'development' : 'production'),
      sendDefaultPii: false,
      // Performance tracing off: no tracesSampleRate, and no automatic spans.
      enableAutoPerformanceTracing: false,
      enableAppStartTracking: false,
      enableNativeFramesTracking: false,
      enableStallTracking: false,
      enableUserInteractionTracing: false,
      // Nothing that can show what is on screen (names, addresses, the map).
      attachScreenshot: false,
      attachViewHierarchy: false,
      reportAccessibilityIdentifier: false,
      enableCaptureFailedRequests: false,
      enableLogs: false,
      maxBreadcrumbs: 50,
      beforeBreadcrumb: (crumb: BreadcrumbLike) => scrubBreadcrumb(crumb),
      beforeSend: (event: EventLike) => scrubEvent(event),
    });
    const version = Constants.expoConfig?.version;
    if (version) sdk.setTag('app_version', version);
    sentry = sdk;
  } catch (e) {
    console.warn('Error tracking is off: Sentry could not start', e);
  }
}

/** Reports an error (for example a render error caught by an error boundary). Does nothing while tracking is off. */
export function captureError(error: unknown, componentStack?: string | null): void {
  if (!sentry) return;
  try {
    sentry.captureException(error, componentStack ? { contexts: { react: { componentStack } } } : undefined);
  } catch {
    // Reporting must never make things worse.
  }
}

/** Tags later reports with the app's current language. */
export function setErrorTrackingLanguage(language: string): void {
  if (!sentry) return;
  try {
    sentry.setTag('language', language);
  } catch {
    // Ignore: tags are a nicety.
  }
}
