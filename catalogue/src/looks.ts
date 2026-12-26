// Five ways to show structure with few or no borders. A look changes grounds, edges and lines. It never changes the colour
// of a text, the size of a target or the focus ring, so each surface keeps its meaning in all five.
import { compositeOver, contrastRatio } from '../../src/tokens/index.js';
import type { TokenMap } from './overlay.js';
import { isHex, type Mode } from './theme.js';

export interface Look {
  /** The complete name. */
  readonly label: string;
  /** The name on the switch. */
  readonly short: string;
  readonly summary: string;
  readonly rules: readonly string[];
}

export const LOOKS = {
  tonal: {
    label: 'Tonal Steps',
    short: 'Tonal steps',
    summary: 'No card borders and no lines. Quiet steps of the ground, space and a small dot carry the structure.',
    rules: ['A panel is one step above the ground, and an object is two steps.', 'Space separates the rows. No row has a line.', 'A pending thing has a small dot, not a coloured box.'],
  },
  rail: {
    label: 'Flat Typographic + Left Rail',
    short: 'Flat + left rail',
    summary: 'No boxes at all. Type and white space give the order, and a rail of 2 px marks what is active or waits.',
    rules: ['An object has no ground. Its title is stronger, and more space stands around it.', 'Only an active, a chosen or a waiting thing has the rail.', 'A message of a person has no bubble. It has a stronger weight.'],
  },
  inset: {
    label: 'Soft Luminous Inset',
    short: 'Soft inset',
    summary: 'No outline. A soft light on the upper edge and a soft shadow lift each object a little.',
    rules: ['The light comes from above, so only the upper inner edge is brighter.', 'The shadow is wide and weak. It never makes a second edge.', 'One level only. An object never lies on another object.'],
  },
  dividers: {
    label: 'Borderless Chrome + Faint Row Dividers',
    short: 'Faint dividers',
    summary: 'No frames around anything. Only two different rows of data have a very faint line between them.',
    rules: ['A line stands between two rows, never above the first and never below the last.', 'A card has no ground and no edge.', 'The composer and the fields keep a quiet ground, because a person writes there.'],
  },
  hairline: {
    label: 'Quiet Hairline',
    short: 'Quiet hairline',
    summary: 'Thin lines of 1 px around the objects and between the panels. It is here for a direct comparison.',
    rules: ['A line has 1 px and the hairline colour.', 'A line stands around an object or between two rows, never both at one place.', 'Buttons and tabs have no line in this direction too.'],
  },
} as const satisfies Readonly<Record<string, Look>>;
export type LookName = keyof typeof LOOKS;
export const LOOK_NAMES = Object.keys(LOOKS) as readonly LookName[];
export const DEFAULT_LOOK: LookName = 'tonal';

const TEXT = ['--as-text-primary', '--as-text-secondary', '--as-text-muted', '--as-action'] as const;

/** A step above the ground: it goes toward the soft text colour until it has the wanted difference, and stops before a text falls below 7 to 1. */
function step(tokens: TokenMap, difference: number, inks: readonly string[]): string {
  const ground = tokens['--as-bg-surface'],
    toward = tokens['--as-text-muted'];
  if (!isHex(ground) || !isHex(toward)) return ground ?? 'transparent';
  let best = ground;
  for (let part = 0; part <= 0.4; part += 0.005) {
    const next = compositeOver(toward, ground, part);
    if (inks.some((ink) => isHex(tokens[ink]) && contrastRatio(tokens[ink], next) < 7)) break;
    best = next;
    if (contrastRatio(next, ground) >= difference) break;
  }
  return best;
}

const STEPS: Readonly<Record<Mode, readonly [number, number, number]>> = { dark: [1.1, 1.21, 1.36], light: [1.07, 1.13, 1.21] };

/** The three steps of a skin. The third one is only for a thing under the pointer or a chosen thing, so it has no soft text. */
export function levels(tokens: TokenMap, mode: Mode): readonly [string, string, string] {
  const [one, two, three] = STEPS[mode];
  return [step(tokens, one, TEXT), step(tokens, two, TEXT), step(tokens, three, TEXT.slice(0, 2))];
}

const NONE = '0 0 transparent';
const SHADOW = '0 12px 32px rgb(0 0 0 / 28%)';
const ring = (colour: string): string => `inset 0 0 0 1px ${colour}`;
const rail = (colour: string): string => `inset 2px 0 0 ${colour}`;

/** Every ground, edge and line of a surface. The styles read only these names, so one switch changes all of them. */
export function lookTokens(look: LookName, tokens: TokenMap, mode: Mode): TokenMap {
  const ground = tokens['--as-bg-surface'] ?? 'transparent',
    [one, two, three] = levels(tokens, mode),
    line = 'var(--as-border-hairline)',
    accent = 'var(--as-accent)',
    /** A field that lies deeper than the surface around it comes up by a third of the way under the pointer. The steps of a skin can stand close together, so a full step could hide the field while a person points at it. */
    up = (around: string): string => (isHex(ground) && isHex(around) ? compositeOver(around, ground, 1 / 3) : ground);
  const plain = {
    '--look-ground': ground,
    '--look-1': one,
    '--look-2': two,
    '--look-3': three,
    // A large region beside the main one, and its rows.
    '--look-panel': one,
    '--look-panel-edge': NONE,
    '--look-panel-hover': two,
    '--look-panel-active': three,
    '--look-panel-active-edge': NONE,
    // One real object: a card, an artefact, a draft. `solid` is the colour that a person sees behind its content.
    '--look-object': two,
    '--look-object-solid': two,
    '--look-object-hover': three,
    '--look-object-edge': NONE,
    '--look-object-pad': 'var(--as-space-4)',
    '--look-object-radius': 'var(--as-radius-lg)',
    // Rows of data, and then the parts around them: below a header, between two panels.
    '--look-line': 'transparent',
    '--look-chrome-line': 'transparent',
    '--look-hover': one,
    '--look-row-radius': 'var(--as-radius-sm)',
    '--look-chosen': 'var(--as-accent-subtle)',
    '--look-chosen-edge': NONE,
    // Something that waits for a person or for the agent.
    '--look-pending-edge': NONE,
    '--look-pending-pad': '0px',
    // The composer, the pending list above it, the unified bottom pill and the messages.
    '--look-pill': two,
    '--look-pill-edge': NONE,
    '--look-pending': one,
    '--look-dock-pill': one,
    '--look-tray': one,
    '--look-tray-edge': NONE,
    '--look-tray-radius': 'calc(var(--as-radius-lg) * 1.2) calc(var(--as-radius-lg) * 1.2) 0 0',
    '--look-bubble': two,
    '--look-bubble-edge': NONE,
    '--look-bubble-weight': 'var(--as-font-weight-regular)',
    '--look-waiting': one,
    // Controls. `in` is for a control that stands on an object or in the composer, and `panel` for a field beside the main region.
    '--look-control': two,
    '--look-control-in': three,
    '--look-control-edge': NONE,
    '--look-field': two,
    '--look-field-hover': three,
    '--look-field-in': ground,
    '--look-field-in-hover': up(two),
    '--look-field-panel': ground,
    '--look-field-panel-hover': up(one),
    '--look-field-edge': NONE,
    '--look-tab': three,
    '--look-tab-edge': NONE,
    '--look-tab-radius': 'var(--as-radius-pill)',
    '--look-code': one,
    '--look-code-edge': NONE,
    // A menu, a dialog or a hint over the surface.
    '--look-float': two,
    '--look-float-edge': SHADOW,
  };
  const change = (values: Partial<typeof plain>): TokenMap => ({ ...plain, ...values });
  switch (look) {
    case 'tonal':
      return plain;
    case 'rail':
      return change({
        '--look-panel': one,
        '--look-panel-hover': two,
        '--look-panel-active': 'transparent',
        '--look-panel-active-edge': rail(accent),
        '--look-object': 'transparent',
        '--look-object-solid': ground,
        '--look-object-hover': one,
        '--look-object-pad': 'var(--as-space-2) var(--as-space-4)',
        '--look-object-radius': '0px',
        '--look-row-radius': '0px',
        '--look-chosen': 'transparent',
        '--look-chosen-edge': rail(accent),
        '--look-pending': one,
        '--look-pending-edge': rail('var(--as-border-control)'),
        '--look-pending-pad': 'var(--as-space-3)',
        '--look-pill': two,
        '--look-dock-pill': one,
        '--look-tray': one,
        '--look-tray-edge': rail('var(--as-border-control)'),
        '--look-tray-radius': '0px',
        '--look-bubble': 'transparent',
        '--look-bubble-weight': 'var(--as-font-weight-medium)',
        '--look-waiting': 'transparent',
        '--look-control': one,
        '--look-control-in': two,
        '--look-field': one,
        '--look-field-hover': two,
        '--look-field-in': one,
        '--look-field-in-hover': two,
        '--look-field-panel': ground,
        '--look-field-panel-hover': up(one),
        '--look-tab': 'transparent',
        '--look-tab-edge': `inset 0 -2px 0 ${accent}`,
        '--look-tab-radius': '0px',
      });
    case 'inset': {
      const dark = mode === 'dark',
        shine = dark ? 'rgb(255 255 255 / 11%)' : 'rgb(255 255 255 / 95%)',
        near = dark ? '0 1px 2px rgb(0 0 0 / 36%)' : '0 1px 2px rgb(20 28 48 / 10%)',
        // It ends inside the space below the object, so it never lies under the next one.
        far = dark ? '0 8px 20px -12px rgb(0 0 0 / 90%)' : '0 8px 20px -12px rgb(20 28 48 / 36%)',
        low = `inset 0 1px 0 ${shine}, ${near}`,
        lift = `${low}, ${far}`;
      // On a light ground the objects are white, and the ground takes the step.
      const object = dark ? two : ground;
      return change({
        '--look-ground': dark ? ground : one,
        '--look-panel': dark ? one : two,
        '--look-panel-hover': dark ? two : three,
        '--look-panel-active': dark ? three : ground,
        '--look-panel-active-edge': low,
        '--look-object': object,
        '--look-object-solid': object,
        '--look-object-hover': dark ? three : ground,
        '--look-object-edge': lift,
        '--look-hover': dark ? one : two,
        '--look-chosen-edge': low,
        '--look-pill': object,
        '--look-pill-edge': lift,
        '--look-pending': dark ? one : two,
        '--look-dock-pill': dark ? one : two,
        '--look-tray': dark ? one : two,
        '--look-tray-edge': `inset 0 1px 0 ${shine}`,
        '--look-bubble': object,
        '--look-bubble-edge': low,
        '--look-waiting': dark ? one : two,
        '--look-control': dark ? two : ground,
        '--look-control-in': dark ? three : one,
        '--look-control-edge': low,
        '--look-field': dark ? two : ground,
        '--look-field-hover': dark ? three : up(one),
        '--look-field-in': dark ? ground : one,
        '--look-field-in-hover': dark ? up(two) : two,
        '--look-field-panel-hover': up(dark ? one : two),
        '--look-tab': dark ? three : ground,
        '--look-tab-edge': low,
        '--look-code': dark ? one : two,
        '--look-float': object,
        '--look-float-edge': `inset 0 1px 0 ${shine}, ${SHADOW}`,
      });
    }
    case 'dividers':
      return change({
        '--look-panel': one,
        '--look-panel-hover': two,
        '--look-panel-active': three,
        '--look-object': 'transparent',
        '--look-object-solid': ground,
        '--look-object-hover': one,
        '--look-object-pad': 'var(--as-space-3)',
        '--look-object-radius': '0px',
        '--look-row-radius': '0px',
        '--look-line': `color-mix(in srgb, ${line} 70%, transparent)`,
        '--look-pill': two,
        '--look-pending': one,
        '--look-dock-pill': one,
        '--look-tray': one,
        '--look-bubble': one,
        '--look-waiting': 'transparent',
        '--look-control': one,
        '--look-control-in': two,
        '--look-field': one,
        '--look-field-hover': two,
        '--look-field-in': one,
        '--look-field-in-hover': two,
        '--look-field-panel': ground,
        '--look-field-panel-hover': up(one),
        '--look-tab': two,
      });
    case 'hairline':
      return change({
        '--look-panel': one,
        '--look-panel-edge': ring(line),
        '--look-panel-hover': two,
        '--look-panel-active': three,
        '--look-object': 'transparent',
        '--look-object-solid': ground,
        '--look-object-hover': one,
        '--look-object-edge': ring(line),
        '--look-line': line,
        '--look-chrome-line': line,
        '--look-chosen': 'transparent',
        '--look-chosen-edge': ring(accent),
        '--look-pill': two,
        '--look-pill-edge': ring('var(--as-border-strong)'),
        '--look-pending': one,
        '--look-dock-pill': one,
        '--look-tray': one,
        '--look-tray-edge': ring(line),
        '--look-bubble': 'transparent',
        '--look-bubble-edge': ring(line),
        '--look-waiting': 'transparent',
        '--look-control': one,
        '--look-control-in': one,
        '--look-field': ground,
        '--look-field-hover': one,
        '--look-field-in-hover': one,
        '--look-field-panel': ground,
        '--look-field-panel-hover': up(one),
        '--look-field-edge': ring('var(--as-border-control)'),
        '--look-tab': two,
        '--look-code': ground,
        '--look-code-edge': ring(line),
        '--look-float': ground,
        '--look-float-edge': `${ring('var(--as-border-strong)')}, ${SHADOW}`,
      });
  }
}

/** The complete direction as CSS, for a surface outside this catalogue. */
export function lookAsCss(look: LookName, tokens: TokenMap, mode: Mode): string {
  const lines = Object.entries(lookTokens(look, tokens, mode)).map(([name, value]) => `  ${name}: ${value};`);
  return `/* ${LOOKS[look].label}, ${mode}. A surface reads only these names for a ground, an edge or a line. */\n[data-look="${look}"][data-as-theme="${mode}"] {\n${lines.join('\n')}\n}\n`;
}
