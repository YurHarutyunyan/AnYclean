import '@/i18n';

import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { LanguageToggle } from '@/components/LanguageToggle';
import { useAuth } from '@/store/authStore';
import { colors, MAX_CONTENT_WIDTH } from '@/theme';

export default function RootLayout() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const status = useAuth((s) => s.status);
  const bootstrap = useAuth((s) => s.bootstrap);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Wait for the saved session so a signed-in user doesn't see the login screen flash.
  if (status === 'loading') {
    return (
      <View style={[styles.outer, { justifyContent: 'center' }]}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <View style={styles.outer}>
        <View style={styles.inner}>
          <Stack
            screenOptions={{
              title: t('appName'),
              headerStyle: { backgroundColor: colors.bg },
              headerShadowVisible: false,
              headerTintColor: colors.text,
              headerBackButtonDisplayMode: 'minimal',
              headerRight: () => <LanguageToggle />,
              contentStyle: { backgroundColor: colors.bg },
            }}
          >
            {/* Signed out: only login/register are reachable; the first one is where the app starts. */}
            <Stack.Protected guard={!user}>
              <Stack.Screen name="login" options={{ headerShown: false }} />
              <Stack.Screen name="register" options={{ headerShown: false }} />
            </Stack.Protected>
            <Stack.Protected guard={!!user}>
              <Stack.Screen name="index" options={{ headerShown: false }} />
              <Stack.Screen name="order/new" />
              <Stack.Screen name="order/[id]" />
            </Stack.Protected>
          </Stack>
        </View>
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  // On wide screens (desktop web, tablets) keep the phone-sized column centered.
  outer: { flex: 1, backgroundColor: colors.bg, alignItems: 'center' },
  inner: { flex: 1, width: '100%', maxWidth: MAX_CONTENT_WIDTH },
});
