// Home's background: one green with two large shapes in a slightly different green (very light in light mode, deep in dark).
// Used on Home, with the faint cartoon cleaner on top of the shapes. The shapes stretch to cover the screen (slice), so they look the same on phones and wide windows.
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { CleanerBackdrop } from '@/components/CleanerBackdrop';
import { useColors } from '@/theme';

export function ForestBackground() {
  const colors = useColors();
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.homeBg }]} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="0 0 400 800" preserveAspectRatio="xMidYMid slice">
        <Path
          d="M230 -50 C340 -70 470 30 450 170 C435 280 335 310 250 265 C165 220 115 135 140 65 C158 15 185 -40 230 -50 Z"
          fill={colors.homeShape}
        />
        <Path
          d="M-70 500 C40 450 160 485 215 585 C265 680 225 800 115 840 C10 880 -85 825 -95 715 Z"
          fill={colors.homeShape}
        />
      </Svg>
      <CleanerBackdrop />
    </View>
  );
}
