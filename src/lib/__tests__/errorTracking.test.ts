// The Sentry SDK is mocked (virtual: the tests don't need the package installed).
const mockSentry = { init: jest.fn(), captureException: jest.fn(), setTag: jest.fn() };
jest.mock('@sentry/react-native', () => mockSentry, { virtual: true });

const mockConstants = { executionEnvironment: 'standalone', expoConfig: { version: '1.2.3' } };
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: mockConstants,
  ExecutionEnvironment: { Bare: 'bare', Standalone: 'standalone', StoreClient: 'storeClient' },
}));

type Tracking = typeof import('@/lib/errorTracking');

function load(dsn: string | undefined): Tracking {
  if (dsn === undefined) delete process.env.EXPO_PUBLIC_SENTRY_DSN;
  else process.env.EXPO_PUBLIC_SENTRY_DSN = dsn;
  let mod!: Tracking;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- a fresh copy per DSN
    mod = require('@/lib/errorTracking');
  });
  return mod;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockConstants.executionEnvironment = 'standalone';
});

afterAll(() => {
  delete process.env.EXPO_PUBLIC_SENTRY_DSN;
});

it('stays off without a DSN', () => {
  const t = load(undefined);
  t.initErrorTracking();
  t.captureError(new Error('boom'));
  t.setErrorTrackingLanguage('hy');
  expect(t.errorTrackingEnabled()).toBe(false);
  expect(mockSentry.init).not.toHaveBeenCalled();
  expect(mockSentry.captureException).not.toHaveBeenCalled();
});

it('stays off in Expo Go', () => {
  mockConstants.executionEnvironment = 'storeClient';
  const t = load('https://key@o1.ingest.sentry.io/2');
  t.initErrorTracking();
  expect(t.errorTrackingEnabled()).toBe(false);
  expect(mockSentry.init).not.toHaveBeenCalled();
});

it('starts with privacy settings, scrubbers and the app version', () => {
  const t = load('https://key@o1.ingest.sentry.io/2');
  t.initErrorTracking();
  t.initErrorTracking();
  expect(mockSentry.init).toHaveBeenCalledTimes(1);
  const options = mockSentry.init.mock.calls[0][0];
  expect(options).toMatchObject({
    dsn: 'https://key@o1.ingest.sentry.io/2',
    sendDefaultPii: false,
    enableAutoPerformanceTracing: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
  });
  expect(options).not.toHaveProperty('tracesSampleRate');
  expect(options.beforeSend({ message: 'call +374 91 123456', user: { id: '1' } })).toEqual({ message: 'call [phone]' });
  expect(options.beforeBreadcrumb({ category: 'touch' })).toBeNull();
  expect(mockSentry.setTag).toHaveBeenCalledWith('app_version', '1.2.3');
});

it('reports errors with the component stack and tags the language', () => {
  const t = load('https://key@o1.ingest.sentry.io/2');
  t.initErrorTracking();
  const err = new Error('render failed');
  t.captureError(err, '\n    at OrderScreen');
  expect(mockSentry.captureException).toHaveBeenCalledWith(err, {
    contexts: { react: { componentStack: '\n    at OrderScreen' } },
  });
  t.setErrorTrackingLanguage('ru');
  expect(mockSentry.setTag).toHaveBeenCalledWith('language', 'ru');
});

it('never throws when Sentry fails to start', () => {
  mockSentry.init.mockImplementationOnce(() => {
    throw new Error('no native module');
  });
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const t = load('https://key@o1.ingest.sentry.io/2');
  expect(() => t.initErrorTracking()).not.toThrow();
  expect(t.errorTrackingEnabled()).toBe(false);
  warn.mockRestore();
});
