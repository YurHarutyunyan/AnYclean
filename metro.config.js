// Metro with Sentry's additions: each bundle and its source map get a matching Debug ID, so crash reports
// from release builds show the original code (B9, deploy/DEPLOY.md "App crash reports").
// Falls back to Expo's default config if @sentry/react-native is not installed.
let getSentryExpoConfig = null;
try {
  ({ getSentryExpoConfig } = require('@sentry/react-native/metro'));
} catch (e) {
  if (e.code !== 'MODULE_NOT_FOUND') throw e;
}

const config = getSentryExpoConfig
  ? getSentryExpoConfig(__dirname)
  : require('expo/metro-config').getDefaultConfig(__dirname);

module.exports = config;
