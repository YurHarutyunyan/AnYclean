// The cartoon cleaner (the app icon's girl wiping a window), faint in the bottom-right corner behind every screen.
// `ScreenBackdrop` is each navigator's `screenLayout`, so every screen gets it without its own code; Home's
// ForestBackground draws `CleanerBackdrop` on its own green.
import type { ReactNode } from 'react';
import { Image, StyleSheet, useColorScheme, View } from 'react-native';

import { useColors } from '@/theme';

const art = require('../../assets/cleaner-backdrop.png');

export function CleanerBackdrop() {
  const dark = useColorScheme() === 'dark';
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
      <Image source={art} resizeMode="contain" style={[styles.art, { opacity: dark ? 0.16 : 0.1 }]} />
    </View>
  );
}

export function ScreenBackdrop({ children }: { children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <CleanerBackdrop />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // 2:3 like the picture; about two thirds of a phone's width, sitting on the bottom edge.
  art: { position: 'absolute', right: -24, bottom: 0, width: '70%', maxWidth: 340, aspectRatio: 2 / 3 },
});
