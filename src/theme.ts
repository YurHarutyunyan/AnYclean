export const colors = {
  primary: '#0E9F8E',
  primaryDark: '#0A7A6D',
  primarySoft: '#E3F6F3',
  bg: '#F4F6F8',
  surface: '#FFFFFF',
  text: '#14212B',
  textMuted: '#5D6B76',
  border: '#DCE3E8',
  danger: '#D64545',
  disabled: '#B8C2C9',
  onPrimary: '#FFFFFF',
};

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };

export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };

export const font = { sm: 13, md: 15, lg: 17, xl: 22, xxl: 28 };

export const shadow = {
  card: '0 1px 3px rgba(20, 33, 43, 0.06), 0 1px 2px rgba(20, 33, 43, 0.04)',
  raised: '0 -2px 12px rgba(20, 33, 43, 0.06)',
};

// Apple-style squircle corners; ignored where unsupported.
export const continuous = { borderCurve: 'continuous' } as const;

// Minimum comfortable touch target (Apple HIG 44pt, Material 48dp).
export const TOUCH_TARGET = 44;

// Phone-first: content never stretches wider than this on tablets/desktop web.
export const MAX_CONTENT_WIDTH = 480;
