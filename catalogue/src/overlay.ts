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
  const { type, value } = token;
  if (type === 'cubicBezier' && Array.isArray(value)) return `cubic-bezier(${value.join(', ')})`;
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

/** Built-in colour schemes sourced from `tokens/schemes/*.tokens.json`. */
const schemeOf = (
  id: 't3' | 'ergon' | 'demo',
  label: string,
  note: string,
): Skin => ({
  id,
  label,
  note,
  light: mapOf(AGNOSTIC_TOKENS.schemes[id].light as unknown as TokenGroup),
  dark: mapOf(AGNOSTIC_TOKENS.schemes[id].dark as unknown as TokenGroup),
});

export const T3: Skin = schemeOf(
  't3',
  'T3',
  'Built-in T3 colour scheme from tokens/schemes/t3.*.tokens.json.',
);

export const ERGON: Skin = schemeOf(
  'ergon',
  'Ergon',
  'Built-in Ergon colour scheme from tokens/schemes/ergon.*.tokens.json.',
);

/** Dark slate with a cobalt accent. The catalogue opens with it, and it uses the same token names as every other skin. */
export const DEMO: Skin = schemeOf(
  'demo',
  'Demo',
  'A palette of this catalogue, sourced from tokens/schemes/demo.*.tokens.json. It changes colour values only.',
);

export const COBALT: Skin = DEMO;

export const BUILT_IN: readonly Skin[] = [T3, ERGON, DEMO, AGNOSTIC];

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

/** Merges overlay skins with built-in skins; an overlay with a built-in scheme id replaces that scheme in place. */
export function mergeSkins(builtIn: readonly Skin[], overlaySkins: readonly Skin[]): readonly Skin[] {
  const byId = new Map(overlaySkins.map((skin) => [skin.id, skin]));
  const used = new Set<string>();
  const merged = builtIn.map((skin) => {
    const replacement = byId.get(skin.id);
    if (replacement) {
      used.add(skin.id);
      return replacement;
    }
    return skin;
  });
  for (const skin of overlaySkins) {
    if (!used.has(skin.id)) merged.push(skin);
  }
  return merged;
}

/** Fails on the first thing that it does not know, so a wrong file never reaches the page. */
export function parseOverlay(value: unknown): Overlay {
  if (!isRecord(value)) throw new Error('Overlay: the file must hold one object');
  const skins = value['skins'] ?? [];
  if (!Array.isArray(skins)) throw new Error('Overlay: skins must be a list');
  const seen = new Set<string>([AGNOSTIC.id]);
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
