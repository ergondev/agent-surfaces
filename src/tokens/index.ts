import { AGNOSTIC_TOKENS, AGNOSTIC_TOKENS_CSS } from './generated.js';

export { AGNOSTIC_TOKENS, AGNOSTIC_TOKENS_CSS } from './generated.js';

export const AGNOSTIC_SKIN_NAME = AGNOSTIC_TOKENS.name;
export const AGNOSTIC_SKIN_VERSION = AGNOSTIC_TOKENS.version;
export const INNER_CORNER_FORMULA = AGNOSTIC_TOKENS.innerCornerRule;

export const SEMANTIC_ROLE_TABLE = AGNOSTIC_TOKENS.roles;

export type SurfaceThemeMode = 'light' | 'dark';

export type SurfaceScheme = 'default' | 't3' | 'ergon' | 'demo';

export const SURFACE_SCHEMES: readonly SurfaceScheme[] = [
  'default',
  't3',
  'ergon',
  'demo',
] as const;

export type ParticipantName =
  | 'blue'
  | 'olive'
  | 'magenta'
  | 'teal'
  | 'violet'
  | 'steel'
  | 'slate'
  | 'brown';

export const PARTICIPANT_NAMES: readonly ParticipantName[] = [
  'blue',
  'olive',
  'magenta',
  'teal',
  'violet',
  'steel',
  'slate',
  'brown',
] as const;

export const PARTICIPANT_COLOURS = {
  light: {
    blue: AGNOSTIC_TOKENS.modes.light['participant.1'].value,
    olive: AGNOSTIC_TOKENS.modes.light['participant.2'].value,
    magenta: AGNOSTIC_TOKENS.modes.light['participant.3'].value,
    teal: AGNOSTIC_TOKENS.modes.light['participant.4'].value,
    violet: AGNOSTIC_TOKENS.modes.light['participant.5'].value,
    steel: AGNOSTIC_TOKENS.modes.light['participant.6'].value,
    slate: AGNOSTIC_TOKENS.modes.light['participant.7'].value,
    brown: AGNOSTIC_TOKENS.modes.light['participant.8'].value,
  },
  dark: {
    blue: AGNOSTIC_TOKENS.modes.dark['participant.1'].value,
    olive: AGNOSTIC_TOKENS.modes.dark['participant.2'].value,
    magenta: AGNOSTIC_TOKENS.modes.dark['participant.3'].value,
    teal: AGNOSTIC_TOKENS.modes.dark['participant.4'].value,
    violet: AGNOSTIC_TOKENS.modes.dark['participant.5'].value,
    steel: AGNOSTIC_TOKENS.modes.dark['participant.6'].value,
    slate: AGNOSTIC_TOKENS.modes.dark['participant.7'].value,
    brown: AGNOSTIC_TOKENS.modes.dark['participant.8'].value,
  },
} as const;

export const GLASS_OPACITY_LIMITS = {
  light: AGNOSTIC_TOKENS.modes.light['glass.opacity'].value,
  dark: AGNOSTIC_TOKENS.modes.dark['glass.opacity'].value,
  reducedTransparency: AGNOSTIC_TOKENS.modifiers.transparencyReduced['glass.opacity'].value,
} as const;

export const MOTION_TIMINGS_MS = {
  fast: AGNOSTIC_TOKENS.base['motion.fast'].value.value,
  normal: AGNOSTIC_TOKENS.base['motion.normal'].value.value,
  slow: AGNOSTIC_TOKENS.base['motion.slow'].value.value,
  skeletonDelay: AGNOSTIC_TOKENS.base['motion.skeleton-delay'].value.value,
  toolGroupFold: AGNOSTIC_TOKENS.base['motion.tool-group-fold'].value.value,
  staggerDelay: AGNOSTIC_TOKENS.base['motion.stagger-delay'].value.value,
  staggerOffsetPx: AGNOSTIC_TOKENS.base['motion.stagger-offset'].value.value,
} as const;

/**
 * Compute an inner corner radius following the rule:
 * `outer - padding - border`, clamped to `>= 0`.
 */
export function computeInnerRadius(
  outerPx: number,
  paddingPx: number,
  borderPx = 1,
): number {
  return Math.max(0, outerPx - paddingPx - borderPx);
}

/**
 * Return the full generated CSS stylesheet for the neutral agnostic skin,
 * including light, dark, reduced-motion, reduced-transparency, and TV profiles.
 */
export function getAgnosticTokensCss(): string {
  return AGNOSTIC_TOKENS_CSS;
}

export interface RgbTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/**
 * Parse a 6-digit hex colour string (`#rrggbb` or `rrggbb`) into 0-255 RGB channels.
 */
export function parseHexToRgb(hex: string): RgbTuple {
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    throw new Error(`Expected 6-digit hex colour, received: ${hex}`);
  }
  return {
    r: Number.parseInt(cleaned.slice(0, 2), 16),
    g: Number.parseInt(cleaned.slice(2, 4), 16),
    b: Number.parseInt(cleaned.slice(4, 6), 16),
  };
}

function srgbChannelToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/**
 * Compute WCAG 2.1 relative luminance for a hex colour.
 */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHexToRgb(hex);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

/**
 * Compute the WCAG 2.1 contrast ratio between two hex colours (1.0 to 21.0).
 */
export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Alpha-composite a foreground hex colour over a background hex colour in sRGB.
 */
export function compositeOver(
  foregroundHex: string,
  backgroundHex: string,
  alpha: number,
): string {
  const fg = parseHexToRgb(foregroundHex);
  const bg = parseHexToRgb(backgroundHex);
  const clamped = Math.min(1, Math.max(0, alpha));
  const blend = (f: number, b: number): string =>
    Math.round(f * clamped + b * (1 - clamped))
      .toString(16)
      .padStart(2, '0');
  return `#${blend(fg.r, bg.r)}${blend(fg.g, bg.g)}${blend(fg.b, bg.b)}`;
}
