// Drop-in replacement for React Native's Text and TextInput that use the app fonts.
// Styles keep using fontWeight; it is turned into the matching font file here,
// because Android can't synthesize weights for custom fonts.
import {
  Text as RNText,
  TextInput as RNTextInput,
  StyleSheet,
  type TextInputInstance,
  type TextInstance,
  type TextInputProps,
  type TextProps,
} from 'react-native';

import { useTranslation } from 'react-i18next';

import { cyrillicFonts, fonts } from '@/theme';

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

/**
 * Replaces fontWeight with a font family, unless the style already picks a display face.
 * Russian switches to the Cyrillic cut of the same fonts.
 */
export function withFont(style: TextProps['style'], language?: string) {
  const flat = StyleSheet.flatten(style) ?? {};
  const { fontWeight, ...rest } = flat;
  const base = flat.fontFamily && DISPLAY.has(flat.fontFamily) ? flat.fontFamily : family(fontWeight);
  return { ...rest, fontFamily: language === 'ru' ? (cyrillicFonts[base] ?? base) : base };
}

export function Text({ style, ref, ...props }: TextProps & { ref?: React.Ref<TextInstance> }) {
  // Subscribes to language changes so the font follows the language.
  const { i18n } = useTranslation();
  return <RNText ref={ref} {...props} style={withFont(style, i18n.language)} />;
}

export function TextInput({ style, ref, ...props }: TextInputProps & { ref?: React.Ref<TextInputInstance> }) {
  const { i18n } = useTranslation();
  return <RNTextInput ref={ref} {...props} style={withFont(style, i18n.language)} />;
}
