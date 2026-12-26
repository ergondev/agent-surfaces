// Turns a skin, a mode and the live tweaks into one set of token values for the stage.
import { compositeOver, contrastRatio } from '../../src/tokens/index.js';
import { AGNOSTIC, TV_TOKENS, type Skin, type TokenMap } from './overlay.js';

export type Mode = 'dark' | 'light';
export const DENSITIES = { compact: 0.75, balanced: 1, spacious: 1.25 } as const;
export type DensityName = keyof typeof DENSITIES;

export const FONTS = {
  skin: { label: 'From the skin', css: '' },
  humanist: { label: 'Humanist', css: 'Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", sans-serif' },
  geometric: { label: 'Geometric', css: 'Avenir, Montserrat, Corbel, "URW Gothic", sans-serif' },
  serif: { label: 'Serif', css: 'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif' },
  mono: { label: 'Mono', css: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
} as const;
export type FontName = keyof typeof FONTS;

export interface Tweaks {
  /** A hex colour, or an empty text for the accent of the skin. */
  readonly accent: string;
  readonly radius: number;
  readonly border: number;
  readonly space: number;
  readonly font: FontName;
}
export const NO_TWEAKS: Tweaks = { accent: '', radius: 1, border: 1, space: 1, font: 'skin' };

export const isHex = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** The ground around every preview, its dots and its words. It belongs to the catalogue, so no skin and no tweak changes it. */
export const CANVAS: Readonly<Record<Mode, TokenMap>> = {
  dark: { '--canvas': '#3d3d41', '--canvas-dot': '#58585d', '--canvas-ink': '#ffffff', '--canvas-soft': '#e2e2e5' },
  light: { '--canvas': '#c9c9cd', '--canvas-dot': '#a9a9ae', '--canvas-ink': '#141416', '--canvas-soft': '#303034' },
};

/** The catalogue itself has no hue and never follows a skin. So everything with a colour, and everything that changes, is the component. */
export const CHROME: Readonly<Record<Mode, TokenMap>> = {
  dark: {
    '--as-bg-surface': '#1b1b1d',
    '--as-bg-elevated': '#28282b',
    '--as-bg-subtle': '#222225',
    '--as-border-hairline': '#313135',
    '--as-border-strong': '#4a4a50',
    '--as-border-control': '#85858d',
    '--as-border-focus': '#ffffff',
    '--as-text-primary': '#f4f4f5',
    '--as-text-secondary': '#d6d6da',
    '--as-text-muted': '#b8b8be',
    '--as-text-inverse': '#1b1b1d',
    '--as-accent': '#f4f4f5',
    '--as-accent-hover': '#ffffff',
    '--as-accent-subtle': '#38383d',
    '--as-accent-contrast': '#1b1b1d',
    '--as-action': '#f4f4f5',
    '--as-action-hover': '#ffffff',
    '--as-action-contrast': '#1b1b1d',
  },
  light: {
    '--as-bg-surface': '#f2f2f3',
    '--as-bg-elevated': '#ffffff',
    '--as-bg-subtle': '#e9e9eb',
    '--as-border-hairline': '#dcdcdf',
    '--as-border-strong': '#bdbdc2',
    '--as-border-control': '#76767d',
    '--as-border-focus': '#17171a',
    '--as-text-primary': '#17171a',
    '--as-text-secondary': '#36363b',
    '--as-text-muted': '#47474d',
    '--as-text-inverse': '#f2f2f3',
    '--as-accent': '#17171a',
    '--as-accent-hover': '#000000',
    '--as-accent-subtle': '#dadade',
    '--as-accent-contrast': '#f2f2f3',
    '--as-action': '#17171a',
    '--as-action-hover': '#000000',
    '--as-action-contrast': '#f2f2f3',
  },
};

export const chromeTokens = (mode: Mode): TokenMap => ({ ...AGNOSTIC.base, ...AGNOSTIC[mode], ...CHROME[mode] });

const GROUNDS = ['--as-bg-surface', '--as-bg-elevated', '--as-bg-subtle'] as const;
const RADII = ['xs', 'sm', 'md', 'lg'].map((step) => `--as-radius-${step}`);
const LINES = ['--as-border-hairline', '--as-border-strong'];

/** Moves a colour toward black or white in small steps until it reaches the ratio on every ground. */
export function reach(colour: string, toward: string, grounds: readonly string[], ratio: number): string {
  for (let step = 0; step <= 50; step++) {
    const next = compositeOver(toward, colour, step / 50);
    if (grounds.every((ground) => contrastRatio(next, ground) >= ratio)) return next;
  }
  return toward;
}

const bestOn = (fill: string): string =>
  ['#ffffff', '#0f172a', '#000000'].reduce((best, ink) => (contrastRatio(ink, fill) > contrastRatio(best, fill) ? ink : best));

/** One picked colour gives the whole accent family. Text roles reach 7 to 1 and marks reach 3 to 1, or the colour moves until they do. */
export function accentTokens(accent: string, mode: Mode, tokens: TokenMap): TokenMap {
  const grounds = GROUNDS.map((name) => tokens[name]).filter(isHex);
  const toward = mode === 'dark' ? '#ffffff' : '#000000';
  const mark = reach(accent, toward, grounds, 3);
  const action = reach(accent, toward, grounds, 7);
  return {
    '--as-accent': mark,
    '--as-accent-hover': compositeOver(toward, mark, 0.16),
    '--as-accent-subtle': compositeOver(mark, grounds[0] ?? '#000000', 0.18),
    '--as-accent-contrast': bestOn(mark),
    '--as-border-focus': mark,
    '--as-action': action,
    '--as-action-hover': compositeOver(toward, action, 0.14),
    '--as-action-contrast': bestOn(action),
  };
}

const scale = (css: string, by: number): string =>
  css.replace(/-?\d*\.?\d+/, (amount) => String(Math.round(Number(amount) * by * 100) / 100));

/** Every token of the stage. The order is: neutral skin, chosen skin, TV sizes, tweaks. */
export function stageTokens(skin: Skin, mode: Mode, tweaks: Tweaks, tv = false): TokenMap {
  const out: Record<string, string> = { ...AGNOSTIC.base, ...AGNOSTIC[mode], ...skin.base, ...skin[mode], ...(tv ? TV_TOKENS : {}) };
  if (isHex(tweaks.accent)) Object.assign(out, accentTokens(tweaks.accent, mode, out));
  if (tweaks.radius !== 1) for (const name of RADII) out[name] = scale(out[name] ?? '0px', tweaks.radius);
  if (tweaks.space !== 1) {
    for (const name of Object.keys(out)) if (name.startsWith('--as-space-')) out[name] = scale(out[name] ?? '0px', tweaks.space);
  }
  if (tweaks.border !== 1) {
    const part = Math.round(tweaks.border * 100);
    for (const name of LINES) out[name] = `color-mix(in srgb, ${out[name]} ${part}%, transparent)`;
  }
  if (tweaks.font !== 'skin') out['--as-font-sans'] = FONTS[tweaks.font].css;
  return out;
}

/** Only the values that differ from the neutral skin. The copied CSS needs no more than this. */
export function changedTokens(tokens: TokenMap, mode: Mode): TokenMap {
  const plain: TokenMap = { ...AGNOSTIC.base, ...AGNOSTIC[mode] };
  return Object.fromEntries(Object.entries(tokens).filter(([name, value]) => plain[name] !== value));
}

export function tokensAsCss(skin: Skin, mode: Mode, tweaks: Tweaks): string {
  const changed = Object.entries(changedTokens(stageTokens(skin, mode, tweaks), mode));
  if (changed.length === 0) return `/* ${skin.id}, ${mode}: no token differs from the neutral skin. */\n`;
  const lines = changed.sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => `  ${name}: ${value};`);
  return `/* ${skin.id}, ${mode}. Load after the neutral token stylesheet. */\n[data-as-theme="${mode}"] {\n${lines.join('\n')}\n}\n`;
}

export interface Pair {
  readonly ink: string;
  readonly ground: string;
  readonly ratio: number;
  readonly need: 7 | 3;
}

const TEXT_ROLES = ['--as-text-primary', '--as-text-secondary', '--as-text-muted', '--as-action'];
const MARK_ROLES = [
  '--as-accent',
  '--as-border-focus',
  '--as-border-control',
  '--as-tone-neutral',
  '--as-tone-info',
  '--as-tone-progress',
  '--as-tone-success',
  '--as-tone-warning',
  '--as-tone-danger',
];

/** Text needs 7 to 1. Marks, control edges and focus rings need 3 to 1. */
export function contrastPairs(tokens: TokenMap): readonly Pair[] {
  const pair = (ink: string, ground: string, need: 7 | 3): Pair[] => {
    const a = tokens[ink],
      b = tokens[ground];
    return isHex(a) && isHex(b) ? [{ ink, ground, ratio: contrastRatio(a, b), need }] : [];
  };
  return [
    ...TEXT_ROLES.flatMap((ink) => GROUNDS.flatMap((ground) => pair(ink, ground, 7))),
    ...pair('--as-action-contrast', '--as-action', 7),
    ...pair('--as-text-primary', '--as-accent-subtle', 7),
    ...MARK_ROLES.flatMap((ink) => GROUNDS.flatMap((ground) => pair(ink, ground, 3))),
  ];
}
