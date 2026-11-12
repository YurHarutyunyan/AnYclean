import { restoreLanguage } from '@/i18n';
import { initErrorTracking, setErrorTrackingLanguage } from '@/lib/errorTracking';

import {
  NotoSansArmenian_400Regular,
  NotoSansArmenian_500Medium,
  NotoSansArmenian_600SemiBold,
  NotoSansArmenian_700Bold,
} from '@expo-google-fonts/noto-sans-armenian';
import { NotoSerifArmenian_600SemiBold, NotoSerifArmenian_700Bold } from '@expo-google-fonts/noto-serif-armenian';
import {
  NotoSans_400Regular,
  NotoSans_500Medium,
  NotoSans_600SemiBold,
  NotoSans_700Bold,
} from '@expo-google-fonts/noto-sans';
import { NotoSerif_600SemiBold, NotoSerif_700Bold } from '@expo-google-fonts/noto-serif';
import { useFonts } from 'expo-font';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { ScreenBackdrop } from '@/components/CleanerBackdrop';
import { CrashScreen } from '@/components/CrashScreen';
import { LanguageToggle } from '@/components/LanguageToggle';
import { OfflineBanner } from '@/components/OfflineBanner';
import { OfflineScreen } from '@/components/OfflineScreen';
import { enablePush, useNotificationTaps } from '@/lib/push';
// Defines the background location task at startup (the OS may start the app just to run it).
import '@/lib/tracking';
import { useAuth } from '@/store/authStore';
import { cyrillicFonts, fonts, makeStyles, MAX_CONTENT_WIDTH, useColors } from '@/theme';

// Optional crash reporting (EXPO_PUBLIC_SENTRY_DSN); started first so errors while loading are caught too.
initErrorTracking();

// On the web, if this page was opened as an in-app browser popup and has just been redirected back to the app,
// this hands the result to the opener and closes the popup. Otherwise it does nothing.
if (Platform.OS === 'web') WebBrowser.maybeCompleteAuthSession();

// Keep the splash up until the first real screen can draw, then fade it out,
// so the launch doesn't flash a blank loading screen in between.
SplashScreen.preventAutoHideAsync().catch(() => {});
const SPLASH_MAX_MS = 5_000;
SplashScreen.setOptions({ duration: 250, fade: true });

/** A screen that throws while rendering shows a friendly "Something went wrong — Restart" instead of a blank app. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <CrashScreen {...props} />;
}

export default function RootLayout() {
  const colors = useColors();
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const user = useAuth((s) => s.user);
  const status = useAuth((s) => s.status);
  const offline = useAuth((s) => s.offline);
  const bootstrap = useAuth((s) => s.bootstrap);
  const [fontsLoaded, fontError] = useFonts({
    NotoSansArmenian_400Regular,
    NotoSansArmenian_500Medium,
    NotoSansArmenian_600SemiBold,
    NotoSansArmenian_700Bold,
    NotoSerifArmenian_600SemiBold,
    NotoSerifArmenian_700Bold,
    // Cyrillic cut for Russian.
    NotoSans_400Regular,
    NotoSans_500Medium,
    NotoSans_600SemiBold,
    NotoSans_700Bold,
    NotoSerif_600SemiBold,
    NotoSerif_700Bold,
  });

  const [languageReady, setLanguageReady] = useState(false);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    restoreLanguage()
      .catch(console.warn)
      .finally(() => setLanguageReady(true));
  }, []);

  // Wait for the saved session so the first screen is the right one (a guest sees the guest cards, not a signed-in flash),
  // for the saved language so the first screen isn't shown in the wrong one,
  // and for the fonts (if they fail to load, the system font is used instead).
  const ready = status !== 'loading' && languageReady && (fontsLoaded || !!fontError);

  useEffect(() => {
    if (ready) {
      SplashScreen.hide();
      return;
    }
    // Never leave the splash up for good (a slow server, a font that doesn't come): after a few seconds the
    // loading indicator below takes over.
    const timer = setTimeout(() => SplashScreen.hide(), SPLASH_MAX_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  useEffect(() => {
    setErrorTrackingLanguage(i18n.language);
  }, [i18n.language]);

  // Signed in on a phone that already allows notifications: (re)register its push token, in the current language.
  // The permission itself is asked after the first order (order screens), not here.
  const signedIn = ready && !!user;
  useEffect(() => {
    if (signedIn) enablePush();
  }, [signedIn, user?.id, i18n.language]);
  useNotificationTaps(signedIn);

  if (!ready) {
    return (
      <View style={[styles.outer, { justifyContent: 'center' }]}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  // A saved session that couldn't be checked: keep it and say so, rather than showing the sign-in screen.
  if (offline && !user) {
    return (
      <SafeAreaProvider>
        <StatusBar style="auto" />
        <View style={styles.outer}>
          <OfflineScreen onRetry={bootstrap} />
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <View style={styles.outer}>
        {offline && user ? <OfflineBanner /> : null}
        <View style={styles.inner}>
          <Stack
            screenLayout={({ children }) => <ScreenBackdrop>{children}</ScreenBackdrop>}
            screenOptions={{
              title: t('appName'),
              headerStyle: { backgroundColor: colors.bg },
              headerShadowVisible: false,
              headerTintColor: colors.text,
              headerTitleStyle: {
                fontFamily: i18n.language === 'ru' ? cyrillicFonts[fonts.semibold] : fonts.semibold,
                fontSize: 17,
              },
              headerBackButtonDisplayMode: 'minimal',
              headerRight: () => <LanguageToggle inHeader />,
              contentStyle: { backgroundColor: colors.bg },
            }}
          >
            {/* Open to everyone: a guest can look around and fill in the order form; booking asks them to sign in. */}
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="order/new" />
            <Stack.Screen name="order/map" options={{ headerRight: () => null }} />
            {/* Signed out only: the sign-in screens (reached from the guest cards and the book button). */}
            <Stack.Protected guard={!user}>
              <Stack.Screen name="login" options={{ headerShown: false }} />
              <Stack.Screen name="forgot-password" options={{ headerShown: false }} />
            </Stack.Protected>
            {/* Everything that needs an account. */}
            <Stack.Protected guard={!!user}>
              <Stack.Screen name="order/[id]" />
              <Stack.Screen name="order/reschedule" />
              <Stack.Screen name="order/edit" />
              <Stack.Screen name="account" options={{ headerShown: false, animation: 'none' }} />
              <Stack.Screen name="cleaner" />
              <Stack.Screen name="payment-return" options={{ headerShown: false, animation: 'none' }} />
            </Stack.Protected>
          </Stack>
        </View>
      </View>
    </SafeAreaProvider>
  );
}

const useStyles = makeStyles((colors) => ({
  // On wide screens (desktop web, tablets) keep the phone-sized column centered.
  outer: { flex: 1, backgroundColor: colors.bg, alignItems: 'center' },
  inner: { flex: 1, width: '100%', maxWidth: MAX_CONTENT_WIDTH },
}));
