// Drop-in replacement for React Native's Text and TextInput that use the app fonts.
// Styles keep using fontWeight; it is turned into the matching font file here,
// because Android can't synthesize weights for custom fonts.
import { Text as RNText, TextInput as RNTextInput, StyleSheet, type TextProps, type TextInputProps } from 'react-native';

import { fonts } from '@/theme';

const DISPLAY = new Set<string>([fonts.display, fonts.displayBold]);

function family(weight: unknown): string {
  switch (String(weight ?? '400')) {
    case '500':
      return fonts.medium;
    case '600':
      return fonts.semibold;
    case '700':
    case '800':
    case '900':
    case 'bold':
      return fonts.bold;
    default:
      return fonts.regular;
  }
}

/** Replaces fontWeight with a font family, unless the style already picks a display face. */
export function withFont(style: TextProps['style']) {
  const flat = StyleSheet.flatten(style) ?? {};
  if (flat.fontFamily && DISPLAY.has(flat.fontFamily)) return flat;
  const { fontWeight, ...rest } = flat;
  return { ...rest, fontFamily: family(fontWeight) };
}

export function Text({ style, ...props }: TextProps) {
  return <RNText {...props} style={withFont(style)} />;
}

export function TextInput({ style, ref, ...props }: TextInputProps & { ref?: React.Ref<RNTextInput> }) {
  return <RNTextInput ref={ref} {...props} style={withFont(style)} />;
}
