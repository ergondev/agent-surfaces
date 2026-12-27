// The overlay lets a host add its own skins and a link back to its own site. It is data only: token values, never CSS rules.
import { AGNOSTIC_TOKENS } from '../../src/tokens/index.js';

export type TokenMap = Readonly<Record<string, string>>;

export interface Skin {
  readonly id: string;
  readonly label: string;
  readonly note?: string;
  /** Values for both modes, for example radius and fonts. */
  readonly base?: TokenMap;
  readonly light: TokenMap;
  readonly dark: TokenMap;
}

export interface Overlay {
  readonly homeLink?: { readonly href: string; readonly label: string };
  readonly skins: readonly Skin[];
}

interface TokenEntry {
  readonly type: string;
  readonly value: unknown;
  readonly cssVar: string;
}
type TokenGroup = Readonly<Record<string, TokenEntry>>;

const GROUPS = {
  base: AGNOSTIC_TOKENS.base as unknown as TokenGroup,
  light: AGNOSTIC_TOKENS.modes.light as unknown as TokenGroup,
  dark: AGNOSTIC_TOKENS.modes.dark as unknown as TokenGroup,
};

const KNOWN: ReadonlySet<string> = new Set(
  [...Object.values(GROUPS.base), ...Object.values(GROUPS.dark)].map((token) => token.cssVar),
);

export function cssValue(token: TokenEntry): string {
  const { value } = token;
  if (Array.isArray(value)) return value.map((name: string) => (/[^a-zA-Z-]/.test(name) ? `"${name}"` : name)).join(', ');
  if (typeof value === 'object' && value !== null) {
    const { value: amount, unit } = value as { value: number; unit: string };
    return `${amount}${unit}`;
  }
  return String(value);
}

const mapOf = (group: TokenGroup): TokenMap =>
  Object.fromEntries(Object.values(group).map((token) => [token.cssVar, cssValue(token)]));

/** The larger sizes for a screen that is three metres away. */
export const TV_TOKENS: TokenMap = mapOf(AGNOSTIC_TOKENS.modifiers.deviceTv as unknown as TokenGroup);

/** The neutral skin of this package, straight from the generated tokens. */
export const AGNOSTIC: Skin = {
  id: 'agnostic',
  label: 'Agnostic',
  base: mapOf(GROUPS.base),
  light: mapOf(GROUPS.light),
  dark: mapOf(GROUPS.dark),
};

/** Dark slate with a cobalt accent. The catalogue opens with it, and it uses the same token names as every other skin. */
export const COBALT: Skin = {
  id: 'cobalt',
  label: 'Slate + cobalt',
  note: 'A palette of this catalogue, not of the package. It changes colour values only.',
  dark: {
    '--as-bg-surface': '#0d1526',
    '--as-bg-elevated': '#1a2540',
    '--as-bg-subtle': '#131d31',
    '--as-border-hairline': '#26324a',
    '--as-border-strong': '#3a4865',
    '--as-border-control': '#7584a1',
    '--as-border-focus': '#7ea2ff',
    '--as-text-primary': '#f1f4fa',
    '--as-text-secondary': '#cdd5e3',
    '--as-text-muted': '#adb8cb',
    '--as-text-inverse': '#0d1526',
    '--as-accent': '#4f83ff',
    '--as-accent-hover': '#7ea2ff',
    '--as-accent-subtle': '#1b2f5e',
    '--as-accent-contrast': '#050b1a',
    '--as-action': '#9ab4ff',
    '--as-action-hover': '#b4c7ff',
    '--as-action-contrast': '#0b1226',
    '--as-skeleton-fill': '#1d2944',
    '--as-tone-neutral': '#94a1b8',
    '--as-tone-info': '#7fa6ff',
    '--as-tone-progress': '#a99bf5',
    '--as-tone-success': '#5bc88f',
    '--as-tone-warning': '#e3b04b',
    '--as-tone-danger': '#f0868a',
  },
  light: {
    '--as-bg-surface': '#ffffff',
    '--as-bg-elevated': '#f7f9fd',
    '--as-bg-subtle': '#f1f4fa',
    '--as-border-hairline': '#dfe5f0',
    '--as-border-strong': '#c5cfe0',
    '--as-border-control': '#76849c',
    '--as-border-focus': '#1f4fd8',
    '--as-text-primary': '#0d1526',
    '--as-text-secondary': '#33405a',
    '--as-text-muted': '#434f69',
    '--as-text-inverse': '#ffffff',
    '--as-accent': '#2456e6',
    '--as-accent-hover': '#1d47c4',
    '--as-accent-subtle': '#dde7ff',
    '--as-accent-contrast': '#ffffff',
    '--as-action': '#1a3fb0',
    '--as-action-hover': '#163591',
    '--as-action-contrast': '#ffffff',
    '--as-skeleton-fill': '#e8ecf4',
    '--as-tone-neutral': '#56637c',
    '--as-tone-info': '#1f4fd8',
    '--as-tone-progress': '#6243c7',
    '--as-tone-success': '#17794a',
    '--as-tone-warning': '#97600a',
    '--as-tone-danger': '#b3262e',
  },
};
export const BUILT_IN: readonly Skin[] = [AGNOSTIC, COBALT];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`Overlay: ${where} must be a text`);
  return value;
}

function tokenMap(value: unknown, where: string): TokenMap {
  if (!isRecord(value)) throw new Error(`Overlay: ${where} must be an object`);
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value)) {
    if (!KNOWN.has(name)) throw new Error(`Overlay: ${where} has the unknown token ${name}`);
    const css = text(raw, `${where}.${name}`);
    // A colour, a length, a number or names. No function, because some of them load a file from an address.
    if (/[;{}<>\\()@]|\/\*/.test(css)) throw new Error(`Overlay: ${where}.${name} is not a plain token value`);
    out[name] = css;
  }
  return out;
}

/** Fails on the first thing that it does not know, so a wrong file never reaches the page. */
export function parseOverlay(value: unknown): Overlay {
  if (!isRecord(value)) throw new Error('Overlay: the file must hold one object');
  const skins = value['skins'] ?? [];
  if (!Array.isArray(skins)) throw new Error('Overlay: skins must be a list');
  const seen = new Set(BUILT_IN.map((skin) => skin.id));
  const parsed = skins.map((raw: unknown, i): Skin => {
    if (!isRecord(raw)) throw new Error(`Overlay: skins[${i}] must be an object`);
    const id = text(raw['id'], `skins[${i}].id`);
    if (!/^[a-z][a-z0-9-]*$/.test(id) || seen.has(id)) throw new Error(`Overlay: skins[${i}].id is not valid or not unique`);
    seen.add(id);
    return {
      id,
      label: text(raw['label'], `skins[${i}].label`),
      ...(raw['note'] === undefined ? {} : { note: text(raw['note'], `skins[${i}].note`) }),
      ...(raw['base'] === undefined ? {} : { base: tokenMap(raw['base'], `skins[${i}].base`) }),
      light: tokenMap(raw['light'], `skins[${i}].light`),
      dark: tokenMap(raw['dark'], `skins[${i}].dark`),
    };
  });
  const link = value['homeLink'];
  if (link === undefined) return { skins: parsed };
  if (!isRecord(link)) throw new Error('Overlay: homeLink must be an object');
  const href = text(link['href'], 'homeLink.href');
  // A browser reads a backslash as a slash and skips a tab, so both could turn a path into another host.
  if (!/^(\/(?!\/)|https:\/\/)[^\\\s]*$/.test(href)) throw new Error('Overlay: homeLink.href must be a path or an https address');
  return { homeLink: { href, label: text(link['label'], 'homeLink.label') }, skins: parsed };
}
