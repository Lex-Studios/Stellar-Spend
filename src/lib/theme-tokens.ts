/**
 * Single source of truth for theme color tokens.
 *
 * These values must stay in sync with src/app/globals.css.
 * Consumed by useTheme, contrast-checker, and all theme regression tests.
 */

export type ThemeTokens = Record<string, string>;

/**
 * WCAG 2.1 AA contrast thresholds.
 * - Normal text: 4.5:1
 * - Large text (>=18pt / 14pt bold) and UI components: 3:1
 */
export const WCAG_AA_NORMAL_TEXT = 4.5;
export const WCAG_AA_LARGE_TEXT = 3;

/**
 * Chrome palette used by the app shell (offline banner, install prompt,
 * update prompt). Lives here so those components never hard-code hex values.
 */
export const CHROME_TOKENS = {
  surface: '#111111',
  surfaceElevated: '#1a1a1a',
  border: '#333333',
  borderMuted: '#555555',
  gold: '#c9a962',
  goldHover: '#d4b982',
  textDim: '#a3a3a3',
  textFaint: '#8a8a8a',
} as const;

// ---------------------------------------------------------------------------
// Contrast utilities
// ---------------------------------------------------------------------------

/** Parse a `#rgb` or `#rrggbb` hex color into 0-255 RGB channels. */
export function parseHexColor(hex: string): { r: number; g: number; b: number } {
  const normalized = hex.trim().replace(/^#/, '');
  const expanded =
    normalized.length === 3
      ? normalized
          .split('')
          .map((c) => c + c)
          .join('')
      : normalized;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  return {
    r: parseInt(expanded.slice(0, 2), 16),
    g: parseInt(expanded.slice(2, 4), 16),
    b: parseInt(expanded.slice(4, 6), 16),
  };
}

/** Relative luminance per WCAG 2.1 definition. */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHexColor(hex);
  const channel = (value: number): number => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two hex colors (range 1-21). */
export function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// ---------------------------------------------------------------------------
// Status variants
// ---------------------------------------------------------------------------

/** Semantic color roles shared by transaction badges and status-page indicators. */
export type StatusVariant =
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'accent'
  | 'neutral'
  | 'special';

/** Container classes for each variant (border, background and text). */
export const STATUS_VARIANT_CLASSES: Record<StatusVariant, string> = {
  success: 'bg-green-500/10 border border-green-500/40 text-green-400',
  warning: 'bg-yellow-500/10 border border-yellow-500/40 text-yellow-400',
  danger: 'bg-red-500/10 border border-red-500/40 text-red-400',
  info: 'bg-blue-500/10 border border-blue-500/40 text-blue-400',
  accent: 'bg-[#c9a962]/15 border border-[#c9a962]/60 text-[#c9a962]',
  neutral: 'bg-[#333333]/40 border border-[#333333] text-[#a3a3a3]',
  special: 'bg-purple-500/10 border border-purple-500/40 text-purple-400',
};

/** Indicator dot classes for each variant. */
export const STATUS_VARIANT_DOT_CLASSES: Record<StatusVariant, string> = {
  success: 'bg-green-500',
  warning: 'bg-yellow-400',
  danger: 'bg-red-500',
  info: 'bg-blue-400',
  accent: 'bg-[#c9a962]',
  neutral: 'bg-[#555555]',
  special: 'bg-purple-500',
};

/** The single status-to-variant map. Covers transaction and component/corridor statuses. */
export const STATUS_VARIANTS: Record<string, StatusVariant> = {
  // Offramp row and step statuses
  SETTLING: 'accent',
  COMPLETE: 'success',
  idle: 'neutral',
  initiating: 'info',
  'awaiting-signature': 'warning',
  submitting: 'info',
  processing: 'accent',
  settling: 'accent',
  success: 'success',
  error: 'danger',
  // Stored transaction statuses
  pending: 'warning',
  completed: 'success',
  failed: 'danger',
  reversed: 'special',
  partially_reversed: 'special',
  // Status page component and corridor health
  operational: 'success',
  degraded: 'warning',
  down: 'danger',
};
