// Masis and Sis, as seen from Yerevan. Sits along the bottom edge of the hero.
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { useColors } from '@/theme';

export function Ararat({ height = 96 }: { height?: number }) {
  const colors = useColors();
  // Decorative: hidden from screen readers.
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Svg width="100%" height={height} viewBox="0 0 400 110" preserveAspectRatio="xMidYMax slice">
        {/* Far ridge */}
        <Path
          d="M0 110 L0 92 C70 84 120 88 190 80 C260 72 330 86 400 78 L400 110 Z"
          fill={colors.heroSoftDeep}
          opacity={0.45}
        />
        {/* Masis (left) and Sis (right) */}
        <Path
          d="M0 110 C40 104 90 70 128 40 C138 32 146 24 152 20 C160 25 170 33 182 44 C204 62 222 76 244 84
           C256 76 268 64 280 56 C286 52 290 50 294 49 C306 58 330 76 360 92 C376 100 390 106 400 108 L400 110 Z"
          fill={colors.heroSoftDeep}
        />
        {/* Snow caps */}
        <Path
          d="M128 40 C138 32 146 24 152 20 C160 25 170 33 182 44 L173 41 L165 47 L156 39 L146 46 L138 40 Z"
          fill={colors.surface}
          opacity={0.9}
        />
        <Path
          d="M280 56 C286 52 290 50 294 49 C299 52 304 56 309 60 L302 59 L296 63 L289 58 Z"
          fill={colors.surface}
          opacity={0.9}
        />
      </Svg>
    </View>
  );
}
