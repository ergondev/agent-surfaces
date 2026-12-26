// Colour, type, space and the look rules. Every value comes from the tokens of the stage, so a tweak shows here at once.
import { AGNOSTIC_TOKENS, computeInnerRadius, contrastRatio } from '../../../src/tokens/index.js';
import { h, type Child } from '../dom.js';
import { FIRST, history, item, type Ctx, type Page } from '../page.js';
import { icon, mark, p } from '../preview/draw.js';
import { contrastPairs, isHex, tokensAsCss, type Pair } from '../theme.js';
import { directions } from './directions.js';

const GROUP = 'Foundations';
const base = { area: 'foundations', group: GROUP, label: 'review', ...history({ '0.2.0': 'A stronger canvas around each example, and a skin in dark slate with cobalt.', '0.1.0': FIRST }) } as const;
const css: Page['snippets'] = ({ skin, view }) => [{ title: 'The tokens that differ from the neutral skin', language: 'css', text: tokensAsCss(skin, view.mode, view.tweaks) }];

const section = (title: string, note: string | null, ...children: Child[]): HTMLElement =>
  h('section', { class: 'part-block' }, h('h3', { class: 'as-heading on-canvas' }, title), note ? h('p', { class: 'as-caption on-canvas' }, note) : null, children);

const rows = (...children: Child[]): HTMLElement => item(h('div', { class: 'as-stack' }, children));

const short = (name: string): string => name.replace('--as-', '');

// ---------------------------------------------------------------- colour

const COLOURS: readonly (readonly [string, string | null, readonly string[]])[] = [
  ['Grounds', 'Three quiet levels, and one for a selected thing.', ['bg-surface', 'bg-elevated', 'bg-subtle', 'accent-subtle']],
  ['Text', 'Each one reaches 7 to 1 on the three grounds.', ['text-primary', 'text-secondary', 'text-muted']],
  ['Action and accent', 'Action is for links and the main button. Accent is for marks and focus rings, never for words.', ['action', 'action-hover', 'action-contrast', 'accent', 'accent-hover', 'accent-contrast']],
  ['Lines', 'A control edge and a focus ring reach 3 to 1. A hairline only separates.', ['border-hairline', 'border-strong', 'border-control', 'border-focus']],
  ['Tones', 'Six meanings, for small marks only.', ['neutral', 'info', 'progress', 'success', 'warning', 'danger'].map((tone) => `tone-${tone}`)],
  ['People and agents', 'Eight quiet colours for cursors, faces and names.', Array.from({ length: 8 }, (_, i) => `participant-${i + 1}`)],
];

function matrix(pairs: readonly Pair[], tokens: Ctx['tokens']): HTMLElement {
  const grounds = ['--as-bg-surface', '--as-bg-elevated', '--as-bg-subtle'];
  const inks = [...new Set(pairs.filter((pair) => grounds.includes(pair.ground)).map((pair) => pair.ink))];
  return h(
    'div',
    { class: 'as-table', role: 'region', 'aria-label': 'Contrast pairs', tabindex: 0 },
    h(
      'table',
      { class: 'contrast' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'On the ground'), grounds.map((ground) => h('th', { scope: 'col' }, short(ground).replace('bg-', ''))))),
      h(
        'tbody',
        null,
        inks.map((ink) =>
          h(
            'tr',
            { 'data-k': ink },
            h('th', { scope: 'row' }, h('code', null, short(ink))),
            grounds.map((ground) => {
              const pair = pairs.find((x) => x.ink === ink && x.ground === ground);
              if (!pair) return h('td', null, 'Not checked');
              const good = pair.ratio >= pair.need;
              return h(
                'td',
                null,
                h(
                  'span',
                  { class: 'pair', style: { background: tokens[ground] } },
                  h('span', { 'aria-hidden': 'true', class: pair.need === 7 ? 'pair-word' : 'pair-dot', style: pair.need === 7 ? { color: tokens[ink] } : { background: tokens[ink] } }, pair.need === 7 ? 'Aa' : ''),
                  h('span', { class: 'pair-number' }, (Math.floor(pair.ratio * 100) / 100).toFixed(2)),
                  good ? null : mark('cross', 'danger'),
                  good ? null : h('span', { class: 'sr' }, 'below the limit'),
                ),
              );
            }),
          ),
        ),
      ),
    ),
  );
}

const colour: Page = {
  ...base,
  path: 'foundations/colour',
  title: 'Colour and contrast',
  summary: 'Every colour is a token with a job. Text reaches 7 to 1, and marks reach 3 to 1, in each skin and mode.',
  rules: ['A colour has a job, and its name says which one. No surface holds a colour value.', 'A state colours only a small mark. The word beside it keeps the normal text colour.', 'Action is for links and the main button. Accent is for marks, a chosen thing and the focus ring.'],
  snippets: css,
  stage({ tokens, copy }) {
    const pairs = contrastPairs(tokens),
      low = pairs.filter((pair) => pair.ratio < pair.need);
    return h(
      'div',
      { class: 'blocks' },
      COLOURS.map(([title, note, names]) =>
        section(
          title,
          note,
          item(h(
            'div',
            { class: 'swatches' },
            names.map((name) => {
              const value = tokens[`--as-${name}`] ?? '';
              return h(
                'button',
                { type: 'button', class: 'swatch', 'data-k': name, title: `Copy var(--as-${name})`, onclick: () => copy(`var(--as-${name})`, name) },
                h('span', { class: 'swatch-face', style: { background: value } }),
                h('span', { class: 'swatch-name' }, name),
                h('span', { class: 'as-caption' }, value.startsWith('color-mix') ? 'with the border tweak' : value),
              );
            }),
          )),
        ),
      ),
      section(
        'Contrast pairs',
        'Measured now, on the colours that you see. Text needs 7 to 1. Marks and control edges need 3 to 1.',
        rows(
          p('status', { value: low.length ? 'failed' : 'done', kind: 'activity', text: low.length ? `${low.length} of ${pairs.length} pairs are below their limit` : `All ${pairs.length} pairs reach their limit` }),
          matrix(pairs, tokens),
        ),
      ),
      section(
        'Never a colour for a word',
        null,
        h('div', { class: 'pairs' }, example(true, 'A small mark has the colour. The word is normal text.', p('status', { kind: 'tool', value: 'failed' })), example(false, 'A tinted box with a coloured word.', h('span', { class: 'bad-chip' }, 'Failed'))),
      ),
    );
  },
};

// ---------------------------------------------------------------- type

const SAMPLE = 'The upload continues where it stopped';

const type: Page = {
  ...base,
  path: 'foundations/type',
  title: 'Typography',
  summary: 'Four sizes, three weights and two families. A TV gets its own larger sizes.',
  rules: ['One size step between a title and its text is enough.', 'A line of text has about 75 letters. It never becomes wider only because the screen is wide.', 'Sentence case everywhere. No capital letters for a style.'],
  stage({ tokens }) {
    const line = (name: string, style: Record<string, string>, text = SAMPLE): HTMLElement =>
      h('div', { class: 'type-row', 'data-k': name }, h('span', { class: 'type-name' }, h('code', null, name), h('span', { class: 'as-caption' }, tokens[`--as-${name}`]?.split(',')[0])), h('span', { style }, text));
    return h(
      'div',
      { class: 'blocks' },
      section('Sizes', null, rows(['lg', 'md', 'sm', 'xs'].map((step) => line(`font-size-${step}`, { 'font-size': `var(--as-font-size-${step})` })))),
      section('Weights', null, rows(['regular', 'medium', 'semibold'].map((name) => line(`font-weight-${name}`, { 'font-weight': `var(--as-font-weight-${name})` })))),
      section('Families', null, rows(line('font-sans', { 'font-family': 'var(--as-font-sans)' }), line('font-mono', { 'font-family': 'var(--as-font-mono)' }, 'const place = await lastPart(file.id);'))),
      section(
        'Line heights',
        null,
        rows(['tight', 'normal'].map((name) =>
          line(`line-height-${name}`, { 'line-height': `var(--as-line-height-${name})` }, 'A part that is lost on a slow network was sent from the beginning each time. The client now asks for the last part that arrived, and continues from there, so a large file reaches the server also on a train.'),
        )),
      ),
      section(
        'In use',
        'Sentence case, short lines and one size step between a title and its text.',
        item(h('div', { class: 'measure' }, p('text', { text: 'Uploads continue after a lost connection', role: 'title' }), p('text', { text: 'The client asks the server for the last part that arrived. It sends the rest, and nothing twice.' }), p('text', { text: 'Changed 25 December, by two agents and one person', role: 'caption' }))),
      ),
    );
  },
};

// ---------------------------------------------------------------- space, radius, size and motion

const px = (value: string | undefined): number => Number.parseFloat(value ?? '0');

const space: Page = {
  ...base,
  path: 'foundations/space',
  title: 'Space, radius and motion',
  summary: 'Space groups things, so most boxes are not necessary. An outer corner follows from the inner one.',
  rules: ['Density changes the space and nothing else. A target keeps its 44 px.', 'An inner corner is the outer corner minus the space between them.', 'Motion explains a change. It ends in less than a third of a second, and it stops for a person who asks for less.'],
  stage({ tokens }) {
    const names = (head: string): string[] => Object.keys(AGNOSTIC_TOKENS.base).map((id) => id.replace('.', '-')).filter((id) => id.startsWith(head));
    const steps = names('space-').sort((a, b) => px(tokens[`--as-${a}`]) - px(tokens[`--as-${b}`]));
    const outer = px(tokens['--as-radius-lg']),
      gap = px(tokens['--as-space-2']);
    const nested = (inner: number): HTMLElement => h('div', { class: 'corner', style: { 'border-radius': `${outer}px`, padding: `${gap}px` } }, h('div', { style: { 'border-radius': `${inner}px` } }));
    return h(
      'div',
      { class: 'blocks' },
      section('Space', 'Density changes these values, and nothing else.', item(h('div', { class: 'spaces' }, steps.map((name) => h('div', { class: 'space-row', 'data-k': name }, h('code', null, name), h('span', { class: 'as-caption' }, tokens[`--as-${name}`]), h('span', { class: 'space-bar', style: { width: `var(--as-${name})` } })))))),
      section('Radius', null, item(h('div', { class: 'swatches' }, ['xs', 'sm', 'md', 'lg', 'pill'].map((step) => h('div', { class: 'radius', 'data-k': step }, h('span', { class: 'radius-face', style: { 'border-radius': `var(--as-radius-${step})` } }), h('span', { class: 'swatch-name' }, `radius-${step}`), h('span', { class: 'as-caption' }, tokens[`--as-radius-${step}`])))))),
      section(
        'Corner in a corner',
        `Inner corner = outer corner - space between them. Here: ${outer} - ${gap} = ${computeInnerRadius(outer, gap, 0)} px.`,
        h('div', { class: 'pairs' }, example(true, 'Both curves have the same centre.', nested(computeInnerRadius(outer, gap, 0))), example(false, 'The same radius twice looks heavy in the corner.', nested(outer))),
      ),
      section('Sizes and focus', null, item(h('div', { class: 'spaces' }, ['size-target', 'size-control', 'size-icon', 'focus-width', 'focus-distance'].map((name) => h('div', { class: 'space-row', 'data-k': name }, h('code', null, name), h('span', { class: 'as-caption' }, tokens[`--as-${name}`]), h('span', { class: 'space-bar', style: { width: `var(--as-${name})` } })))))),
      section('Motion', 'A person who asks for less motion gets zero for each of them.', item(h('div', { class: 'spaces' }, names('motion-').map((name) => h('div', { class: 'space-row', 'data-k': name }, h('code', null, name), h('span', { class: 'as-caption' }, tokens[`--as-${name}`])))))),
    );
  },
};

// ---------------------------------------------------------------- the quiet surface

function example(good: boolean, text: string, ...children: Child[]): HTMLElement {
  return h('div', { class: 'example' }, item(h('div', { class: 'example-face' }, children)), h('p', { class: 'as-status on-canvas' }, mark(good ? 'check' : 'cross', good ? 'success' : 'danger'), h('span', null, h('strong', null, good ? 'Do. ' : 'Not this. '), text)));
}

const PATH = '/srv/reports/2026/12/a-very-long-folder-name-with-no-space-in-it/final-version-27-of-the-upload-summary.pdf';

const RULES: readonly (readonly [string, string, () => HTMLElement, string, () => HTMLElement])[] = [
  [
    'One quiet surface',
    'Space and a heading group the rows.',
    () => h('div', { class: 'as-stack' }, h('strong', null, 'Checks'), h('span', null, 'Unit tests: 214 passed'), h('span', null, 'Upload tests: 38 passed')),
    'A box in a box in a box.',
    () => h('div', { class: 'bad-box' }, h('strong', null, 'Checks'), h('div', { class: 'bad-box' }, h('div', { class: 'bad-box' }, 'Unit tests: 214 passed')), h('div', { class: 'bad-box' }, 'Upload tests: 38 passed')),
  ],
  [
    'Colour in small marks only',
    'A dot has the colour. The words stay calm.',
    () => p('status', { kind: 'activity', value: 'waiting' }),
    'A coloured box with an edge, and coloured words.',
    () => h('div', { class: 'bad-tint' }, 'Waiting for you'),
  ],
  [
    'No coloured stripe, no edge on a button',
    'A quiet ground is enough. Hover and focus still show.',
    () => h('div', { class: 'as-stack', 'data-direction': 'row' }, p('button', { label: 'Approve', kind: 'primary' }), p('button', { label: 'Reject' })),
    'A thick stripe beside the buttons, and an edge around each of them.',
    () => h('div', { class: 'bad-stripe' }, h('button', { type: 'button', class: 'bad-button' }, 'Approve'), h('button', { type: 'button', class: 'bad-button' }, 'Reject')),
  ],
  [
    'A target of 44 px',
    'The target is larger than the drawing. The outline shows it here.',
    () => h('div', { class: 'as-stack', 'data-direction': 'row' }, h('span', { class: 'target' }, p('button', { label: 'Remove', icon: 'close', iconOnly: true, kind: 'quiet' })), h('span', { class: 'target' }, p('button', { label: 'Copy', icon: 'copy', iconOnly: true, kind: 'quiet' }))),
    'Two targets of 18 px side by side.',
    () => h('div', { class: 'bad-targets' }, h('span', null, icon('close')), h('span', null, icon('copy'))),
  ],
  [
    'Long text never breaks the surface',
    '`min-width: 0`, `overflow-wrap: anywhere` and `overflow-x: clip` on the root.',
    () => h('div', { class: 'long' }, p('text', { text: PATH, role: 'mono' })),
    'The path leaves the surface. It is cut here only to protect this page.',
    () => h('div', { class: 'long bad-long' }, h('div', null, PATH)),
  ],
  [
    'One line instead of a box',
    'The fact, and the one thing that a person can do.',
    () => h('div', { class: 'as-stack', 'data-direction': 'row' }, p('status', { kind: 'link', value: 'reconnecting' }), p('button', { label: 'Try now', kind: 'quiet' })),
    'Three lines and an edge for the same fact.',
    () => h('div', { class: 'bad-box' }, h('strong', null, 'Connection status'), h('div', null, 'The connection is being re-established.'), h('div', null, 'Please wait, or try again.')),
  ],
];

const surface: Page = {
  ...base,
  path: 'foundations/surface',
  title: 'Surface and quiet rules',
  summary: 'The look rules of this system, each with a live example of the right way and the wrong way.',
  rules: ['Depth comes from the ground and from space, not from a line.', 'One soft level is for one real object. A box never stands in a box.', 'No coloured box, no stripe beside a text and no edge on a button.'],
  stage({ tokens }) {
    const ground = tokens['--as-bg-surface'] ?? '';
    const step = (name: string): string => {
      const value = tokens[name];
      return isHex(value) && isHex(ground) ? `${contrastRatio(value, ground).toFixed(2)} to 1 against the surface` : '';
    };
    return h(
      'div',
      { class: 'blocks' },
      section(
        'Levels',
        'Depth comes from the ground, not from a line. One soft level is for one real object.',
        item(h(
          'div',
          { class: 'levels' },
          (
            [
              ['bg-surface', 'The surface', 'Everything starts here.'],
              ['bg-subtle', 'A panel beside it', 'A list, or a tray that waits.'],
              ['bg-elevated', 'A real object', 'A draft, a file, a picture.'],
              ['accent-subtle', 'Selected', 'The one thing that a person chose.'],
            ] as const
          ).map(([name, title, text]) => h('div', { class: 'level', 'data-k': name, style: { background: `var(--as-${name})` } }, h('strong', null, title), h('span', null, text), h('span', { class: 'level-fact' }, name === 'bg-surface' ? name : `${name}, ${step(`--as-${name}`)}`))),
        )),
      ),
      RULES.map(([title, good, right, bad, wrong]) => section(title, null, h('div', { class: 'pairs' }, example(true, good, right()), example(false, bad, wrong())))),
      section(
        'Focus is always visible',
        'Three pixels, outside the control, with a gap. Press Tab in this frame.',
        item(h('div', { class: 'as-stack', 'data-direction': 'row' }, p('button', { label: 'With the keyboard focus' }, { key: 'forced' }), p('button', { label: 'Without it' }))),
      ),
    );
  },
  after(stage) {
    stage.querySelector('[data-k="forced"]')?.setAttribute('data-force', 'focus');
  },
};

export const foundations: readonly Page[] = [directions, colour, type, space, surface];
