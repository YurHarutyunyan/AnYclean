// Design tokens. The look: deep green on cool near-white paper, with dark slate text and a soft mint hero surface
// used in one place per screen; Home sits on the dark `forest` green. Headlines in an Armenian serif, UI in its sans sibling.
import type { OrderStatus } from '@shared/types';

export const colors = {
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
  bg: '#F8FAFC',
  surface: '#FFFFFF',
  text: '#0F172A',
  textMuted: '#475569',
  border: '#E2E8F0',
  danger: '#DC2626',
  dangerSoft: '#FEE2E2',
  /** Darker red for text laid on `dangerSoft` (the plain red is about 4:1 there; this is over 5:1). */
  dangerDark: '#B91C1C',
  disabled: '#CBD5E1',
  /** Fill of a disabled button; dark `text` on it is about 6.6:1 (white on `disabled` was unreadable). */
  disabledFill: '#94A3B8',
  onPrimary: '#FFFFFF',
  /** Clean, done, confirmed. */
  fresh: '#16A34A',
  freshSoft: '#DCFCE7',
  /** Darker green for text laid on `freshSoft` (the plain green is about 3:1 there). */
  freshDark: '#15803D',
  /** Waiting for a cleaner. */
  amber: '#9A5B05',
  amberSoft: '#F8EAD2',
  star: '#E2A23B',
  /** Home background: deep green with two shapes in `forestShape` (components/ForestBackground.tsx). */
  forest: '#063D2C',
  forestShape: '#0B4D38',
  /** Bright green of the order button on `forest`; text on it is `onMint` (about 9:1). */
  mint: '#3DDC97',
  onMint: '#04261B',
  /** Dark veil behind small controls laid over photos. */
  scrim: 'rgba(15, 23, 42, 0.62)',
};

/** Text and tint color for each order status. */
export const statusColors: Record<OrderStatus, { fg: string; bg: string }> = {
  searching: { fg: colors.amber, bg: colors.amberSoft },
  assigned: { fg: colors.primaryDark, bg: colors.primarySoft },
  on_the_way: { fg: colors.primaryDark, bg: colors.primarySoft },
  in_progress: { fg: colors.primaryDark, bg: colors.primarySoft },
  done: { fg: colors.freshDark, bg: colors.freshSoft },
  cancelled: { fg: colors.textMuted, bg: colors.border },
};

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
