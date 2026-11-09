// Design tokens. Two palettes that follow the phone's light/dark setting. Light: green on very light green paper,
// dark slate text, a soft mint hero surface. Dark: deep green pages, light text, mint buttons. Headlines in an Armenian serif, UI in its sans sibling.
import { StyleSheet, useColorScheme } from 'react-native';

import type { OrderStatus } from '@shared/types';

const light = {
  /** Green: primary buttons, selected controls (white text on it is 5.3:1). Page text is the dark slate in `text`. */
  primary: '#0B7A55',
  /** Darker green for text laid on `primarySoft` (the plain primary is under 4.5:1 there). */
  primaryDark: '#075C42',
  primarySoft: '#D3F5E6',
  /** Hero surfaces: the soft mint behind a screen's one hero. */
  heroSoft: '#D3F5E6',
  heroSoftDeep: '#A8EBCD',
  /** Old name of `heroSoft`, kept only for src/lib/mapHtml.ts (frozen); use `heroSoft`. */
  tuff: '#D3F5E6',
  /** Page background: a very light green. Cards sit on it in `surface`. */
  bg: '#F3FBF7',
  surface: '#FFFFFF',
  text: '#0F172A',
  textMuted: '#475569',
  border: '#DCEBE3',
  danger: '#DC2626',
  dangerSoft: '#FEE2E2',
  /** Darker red for text laid on `dangerSoft` (the plain red is about 4:1 there; this is over 5:1). */
  dangerDark: '#B91C1C',
  disabled: '#CBD5E1',
  /** Fill of a disabled button; `text` on it is about 6.6:1 (white on `disabled` was unreadable). */
  disabledFill: '#94A3B8',
  /** Text and icons on `primary`. */
  onPrimary: '#FFFFFF',
  /** Always white: text and icons on photos and on `scrim`, in both modes. */
  white: '#FFFFFF',
  /** Clean, done, confirmed. */
  fresh: '#16A34A',
  freshSoft: '#DCFCE7',
  /** Darker green for text laid on `freshSoft` (the plain green is about 3:1 there). */
  freshDark: '#15803D',
  /** Waiting for a cleaner. */
  amber: '#9A5B05',
  amberSoft: '#F8EAD2',
  star: '#E2A23B',
  /** Home background with two shapes in `homeShape` (components/ForestBackground.tsx). */
  homeBg: '#E6F7EE',
  homeShape: '#D0F0E0',
  /** Bright green of the order button on Home; text on it is `onMint` (about 9:1). */
  mint: '#3DDC97',
  onMint: '#04261B',
  /** Dark veil behind small controls laid over photos. */
  scrim: 'rgba(15, 23, 42, 0.62)',
};

export type Colors = Record<keyof typeof light, string>;

/** Dark mode: deep green pages, darker green cards, light text, mint buttons with dark text. */
const dark: Colors = {
  primary: '#3DDC97',
  primaryDark: '#7EEBBE',
  primarySoft: '#0F5A42',
  heroSoft: '#0F5A42',
  heroSoftDeep: '#13694D',
  tuff: '#0F5A42',
  bg: '#052E22',
  surface: '#0A3D2D',
  text: '#E8F5EF',
  textMuted: '#A3C2B5',
  border: '#1F6650',
  danger: '#FF8F8F',
  dangerSoft: '#4A1D1D',
  dangerDark: '#FCA5A5',
  disabled: '#2F5E4E',
  disabledFill: '#4B6F62',
  onPrimary: '#04261B',
  white: '#FFFFFF',
  fresh: '#4ADE80',
  freshSoft: '#14532D',
  freshDark: '#86EFAC',
  amber: '#FBBF24',
  amberSoft: '#4A3510',
  star: '#E2A23B',
  homeBg: '#063D2C',
  homeShape: '#0B4D38',
  mint: '#3DDC97',
  onMint: '#04261B',
  scrim: 'rgba(0, 0, 0, 0.62)',
};

export const palettes = { light, dark };

/** The light colors, for code outside components (static HTML, tests). Inside a component use `useColors()`. */
export const lightColors: Colors = light;

/** The colors for the phone's light or dark setting; re-renders when it changes. */
export function useColors(): Colors {
  return useColorScheme() === 'dark' ? dark : light;
}

/**
 * Styles that use colors: `const useStyles = makeStyles((colors) => ({ ... }))`, then `const styles = useStyles()`
 * in the component. Built once per palette.
 */
export function makeStyles<T extends Parameters<typeof StyleSheet.create>[0]>(
  build: (colors: Colors) => T,
): () => Readonly<T> {
  const built = new Map<Colors, Readonly<T>>();
  return function useStyles() {
    const colors = useColors();
    const cached = built.get(colors);
    if (cached) return cached;
    const styles = StyleSheet.create(build(colors)) as Readonly<T>;
    built.set(colors, styles);
    return styles;
  };
}

/** Text and tint color for each order status. */
export function statusColorsFor(colors: Colors): Record<OrderStatus, { fg: string; bg: string }> {
  return {
    searching: { fg: colors.amber, bg: colors.amberSoft },
    assigned: { fg: colors.primaryDark, bg: colors.primarySoft },
    on_the_way: { fg: colors.primaryDark, bg: colors.primarySoft },
    in_progress: { fg: colors.primaryDark, bg: colors.primarySoft },
    done: { fg: colors.freshDark, bg: colors.freshSoft },
    cancelled: { fg: colors.textMuted, bg: colors.border },
  };
}

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };

/**
 * Controls are tighter than the surfaces that hold them, so nesting reads clearly:
 * md for controls, lg for cards and sheets, xl for the one soft-blue hero per screen.
 */
export const radius = { sm: 8, md: 12, lg: 20, xl: 28, pill: 999 };

// Type scale (a modest 1.2 ratio from 15).
// xs is for captions inside controls (prices under a size, labels under an icon).
export const font = { xs: 12, sm: 13, md: 15, lg: 18, xl: 22, xxl: 30, display: 36 };

/**
 * Font files per weight. Custom fonts can't be bolded with fontWeight on Android,
 * so the Text component in components/Text.tsx maps fontWeight to these families.
 */
export const fonts = {
  regular: 'NotoSansArmenian_400Regular',
  medium: 'NotoSansArmenian_500Medium',
  semibold: 'NotoSansArmenian_600SemiBold',
  bold: 'NotoSansArmenian_700Bold',
  display: 'NotoSerifArmenian_600SemiBold',
  displayBold: 'NotoSerifArmenian_700Bold',
};

/**
 * The Armenian fonts have no Cyrillic, so Russian uses the same Noto design in its Latin/Cyrillic cut.
 * Keyed by the Armenian family it replaces.
 */
export const cyrillicFonts: Record<string, string> = {
  [fonts.regular]: 'NotoSans_400Regular',
  [fonts.medium]: 'NotoSans_500Medium',
  [fonts.semibold]: 'NotoSans_600SemiBold',
  [fonts.bold]: 'NotoSans_700Bold',
  [fonts.display]: 'NotoSerif_600SemiBold',
  [fonts.displayBold]: 'NotoSerif_700Bold',
};

export const shadow = {
  raised: '0 -1px 0 rgba(26, 28, 54, 0.06), 0 -8px 24px rgba(26, 28, 54, 0.05)',
};

// Apple-style squircle corners; ignored where unsupported.
export const continuous = { borderCurve: 'continuous' } as const;

// Minimum comfortable touch target (Apple HIG 44pt, Material 48dp).
export const TOUCH_TARGET = 44;

// Phone-first: content never stretches wider than this on tablets/desktop web.
export const MAX_CONTENT_WIDTH = 480;
