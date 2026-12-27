// The 29 primitives: one page with all of them, and one page for each. Every example is a surface document on the core of the package.
import type { PrimitiveNameV1 } from '../../../src/contracts/index.js';
import type { SurfaceDoc } from '../../../src/runtime/index.js';
import { h } from '../dom.js';
import { FIRST, LABELS, history, item, type Ctx, type Page } from '../page.js';
import { mark } from '../preview/draw.js';
import { Surfaces, type EventLine } from '../preview/live.js';
import { ALL_SPECS, GROUPS, STATE_LABELS, exampleOf, hostOf, propsOf, type Spec, type StateName } from '../specs.js';

/** Parts of the contract that this preview does not draw yet. The page says so, because a green page must not hide them. */
const GAPS: Partial<Record<PrimitiveNameV1, string>> = {
  list: 'Rows that move between two lists (`dragGroup`).',
  text: 'The event for a marked part of the text (`select`).',
  markdown: 'The event for a marked part of the text (`select`), and tables in Markdown.',
  code: 'Terminal colours (`ansi`), and the changed words inside a line.',
  image: 'A press on the picture itself (`press`).',
  table: 'A press on a cell (`press`), and arrow keys between the cells.',
  field: 'Formatted text (`rich`), and a list of names after "@" (`mentions`).',
  select: 'A closed menu with only an icon (`iconOnly`).',
  button: 'A file that a person drops or pastes (`pick`). The file dialog works.',
};

const titleOf = (type: string): string => type.charAt(0).toUpperCase() + type.slice(1);
const stateOf = (spec: Spec, state: string): StateName => (Object.hasOwn(spec.states, state) ? (state as StateName) : 'normal');

/** The part of the example that shows a forced hover or focus. */
const CONTROL = 'button, a[href], input, select, textarea, [tabindex="0"]';
const PART: { readonly [K in 'hover' | 'focus']: Partial<Record<PrimitiveNameV1, string>> } = {
  hover: { list: '.as-item', table: 'tbody tr', tabs: '[aria-selected="false"]' },
  focus: { list: '.as-item', table: '.as-sort' },
};

/** The shape of the content before the first data, with no words. */
function skeleton(type: PrimitiveNameV1): HTMLElement {
  const bones: Partial<Record<PrimitiveNameV1, readonly string[]>> = {
    list: ['row', 'row', 'row', 'row'],
    table: ['line w40', 'row', 'row', 'row'],
    card: ['line w40', 'line', 'line w70'],
    image: ['picture'],
    media: ['picture'],
    sparkline: ['spark'],
  };
  return h(
    'div',
    { class: 'as-skeleton', role: 'status', 'aria-label': 'Loading' },
    (bones[type] ?? ['line', 'line', 'line w70']).map((kind) => h('span', { class: `as-bone ${kind}` })),
  );
}

const show = (value: unknown): string => (value === null || value === undefined ? 'no value' : JSON.stringify(value));

/** Two short rules for each primitive. They repeat what the contract says, in the words of a person who uses it. */
const RULES: Readonly<Record<PrimitiveNameV1, readonly string[]>> = {
  stack: ['Use space to group things. A heading and a gap replace most boxes.', '`auto` follows the width of the surface, never of the browser.'],
  grid: ['Give the smallest width of a cell, and the surface finds the number of columns.', 'Use it for equal things only. Use a table for facts that a person compares.'],
  list: ['Each row needs an id that stays the same. Then a new row never takes the focus away.', 'The arrow keys, Home, End and type-to-find come with the role.'],
  card: ['One card is one real object, such as a draft or a file.', 'A card never stands in another card.'],
  group: ['The name is also for a screen reader, so give it always.', 'Prefer a group with a heading to a card.'],
  divider: ['Try more space first. Use a line only between things of the same kind.', 'A line never stands above the first row or below the last one.'],
  text: ['A status never colours a text. Use `status` beside it.', '`lines` cuts the text, and the full text stays available.'],
  markdown: ['It never runs raw HTML. Links follow the list of the host.', 'While the text streams, finished blocks do not change.'],
  code: ['The shell copies the text. A surface never sees the clipboard.', 'With `diff`, a small sign marks a line. The words keep their colour.'],
  link: ['The host checks each address before a person can press it.', 'A refused address stays readable.'],
  button: ['One primary button in each surface.', 'A locked button always gives its reason.'],
  field: ['There is no kind for a password. The shell asks for a secret in its own card.', '`change` stays in the surface. Only `commit` or `submit` can go to the host.'],
  toggle: ['Use it for something that is on or off now. Use a button for something that happens once.', 'The label is a part of the target.'],
  select: ['Two to five short options are segments. More options are a menu or a list.', 'A closed list never needs a free text.'],
  slider: ['Use it when the exact number is not important, and show the number beside it.', 'It sends one value at the end, not each step.'],
  editable_text: ['Use `format: "markdown"` for drafts that need a safe live preview, and `format: "plain"` for simple replies.', 'The preview never runs raw HTML, and `submit` sends the final edited text back to the host.'],
  badge: ['A count, or one word. It is never a coloured pill.', 'Above `max` it shows the limit and a plus sign.'],
  status: ['The mark has the colour and a shape. The word has the normal text colour.', 'An unknown value shows its own word with a neutral mark.'],
  avatar: ['Square is an agent, round is a person. The shape comes from the login.', 'It always has a name for a screen reader.'],
  progress: ['Show the counts. A percentage alone hides how much is left.', 'A failure has its own part of the bar and its own words.'],
  sparkline: ['It shows a direction. Use a chart or a table for exact values.', 'The last number stands beside it as text.'],
  table: ['The first column names the row, and it stays when a narrow table scrolls.', 'Numbers stand at the end of their column, with figures of equal width.'],
  time: ['Send the moment, not a text. The platform formats it.', 'A running clock changes in place, once in a second.'],
  tabs: ['Use tabs for views of one thing. Use links for different pages.', 'Each tab keeps the state of its content.'],
  disclosure: ['The first child is always visible, so it must say what is inside.', 'Never hide a fact that a person needs for a decision.'],
  overlay: ['It opens only after a press of the person.', 'The focus goes in, and comes back when it closes.'],
  image: ['An agent gives an asset id and an alternative text, never an address.', 'A mark points at a part of the picture, and the number is also in the text.'],
  icon: ['Use a name of the closed list, so each platform can draw it.', 'An icon alone needs a name for a screen reader.'],
  media: ['A recording never starts by itself.', 'Give captions for each video.'],
};

const base = { area: 'reference', label: 'review', ...history({ '0.4.0': 'Added the 29th primitive: editable_text with Markdown preview and reset.', '0.2.0': 'Works in all five visual directions, with short rules and code to copy.', '0.1.0': FIRST }) } as const;

/** The same example in a host that uses the package. */
const asCode = (doc: SurfaceDoc): string => `import { resolve } from '@ergondev/agent-surfaces';

const surface = ${JSON.stringify(doc, null, 2)};

// \`tree\` is ready to draw, and \`diagnostics\` names everything that the core refused.
const { tree, diagnostics } = resolve(surface, { data }, { registry, limits, actions });`;

export function primitivePages(): readonly Page[] {
  return [allPage(), ...ALL_SPECS.map(pageOf)];
}

/** The live examples of one page. Each page has its own ones, because the guide shows several pages at the same time. */
class Examples {
  readonly surfaces: Surfaces;
  readonly lines: (EventLine & { readonly id: number })[] = [];
  private ctx: Ctx | null = null;
  private held = '';
  private count = 0;

  constructor() {
    this.surfaces = new Surfaces((line) => {
      this.lines.unshift({ ...line, id: ++this.count });
      this.lines.length = Math.min(this.lines.length, 6);
      this.ctx?.redraw();
    });
  }

  /** A new state or a new prop starts the example again. A press inside the example does not. */
  open(next: Ctx, specs: readonly Spec[]): void {
    this.ctx = next;
    const key = `${next.view.state}&${JSON.stringify(next.view.props)}`;
    if (key === this.held) return;
    this.held = key;
    for (const { type } of specs) this.surfaces.reset(`primitive-${type}`);
  }

  draw(spec: Spec, state: StateName, changed: Readonly<Record<string, string>>): HTMLElement {
    const doc = exampleOf(spec, state, changed);
    const el = doc === 'skeleton' ? skeleton(spec.type) : this.surfaces.draw(doc, hostOf(spec, state, () => this.ctx?.go({ state: 'normal' })));
    if (state === 'hover' || state === 'focus') {
      const part = PART[state][spec.type] ?? CONTROL;
      (el.matches(part) ? el : el.querySelector(part))?.setAttribute('data-force', state);
    }
    return item(el);
  }

  close(): void {
    this.lines.length = 0;
    this.held = '';
    this.ctx = null;
  }
}

function allPage(): Page {
  const examples = new Examples();
  return {
    ...base,
    path: 'primitives',
    title: 'All 29 primitives',
    group: 'Primitives',
    summary: 'The closed list. Every surface is made from these, and each renderer draws all of them.',
    rules: ['A surface uses these names and nothing else. An unknown name never breaks the surface: it shows its content as a group.', 'No primitive knows a colour, a size or a product. The skin and the visual direction decide that.', 'Each one works with a pointer, a finger, the keyboard and a screen reader.'],
    states: Object.entries(STATE_LABELS).map(([id, label]) => ({ id, label })),
    stage(next) {
      examples.open(next, ALL_SPECS);
      return h(
        'div',
        { class: 'blocks' },
        GROUPS.map((group) =>
          h(
            'section',
            { class: 'part-block', 'data-k': group },
            h('h2', { class: 'as-text on-canvas', 'data-role': 'title' }, group),
            h(
              'div',
              { class: 'entries' },
              ALL_SPECS.filter((spec) => spec.group === group).map((spec) => {
                const state = stateOf(spec, next.view.state);
                return h(
                  'article',
                  { class: 'entry', 'data-k': spec.type, 'aria-label': titleOf(spec.type) },
                  h(
                    'header',
                    { class: 'entry-head on-canvas' },
                    h('h3', { class: 'as-heading' }, h('a', { class: 'entry-link', href: next.href(`primitives/${spec.type}`), 'data-nav': `primitives/${spec.type}` }, titleOf(spec.type))),
                    h('span', { class: 'as-badge' }, `v${base.version.replace(/\.0$/, '')}`),
                    h('span', { class: 'as-status' }, mark('half', 'info'), LABELS['review']),
                    state === next.view.state ? null : h('span', { class: 'as-caption' }, `No ${STATE_LABELS[next.view.state as StateName].toLowerCase()} state`),
                  ),
                  examples.draw(spec, state, {}),
                );
              }),
            ),
          ),
        ),
      );
    },
    close: () => examples.close(),
  };
}

function pageOf(spec: Spec): Page {
  const gaps = GAPS[spec.type],
    examples = new Examples();
  return {
    ...base,
    path: `primitives/${spec.type}`,
    title: titleOf(spec.type),
    group: spec.group,
    summary: spec.summary,
    rules: RULES[spec.type],
    ...(gaps ? { gaps } : {}),
    states: (Object.entries(STATE_LABELS) as [StateName, string][]).filter(([id]) => Object.hasOwn(spec.states, id)).map(([id, label]) => ({ id, label })),
    controls: spec.controls,
    value: (name, view) => propsOf(spec, stateOf(spec, view.state), view.props)[name],
    stage(next) {
      examples.open(next, [spec]);
      return examples.draw(spec, stateOf(spec, next.view.state), next.view.props);
    },
    below() {
      const refused = examples.surfaces.refused.get(`primitive-${spec.type}`) ?? [];
      return h(
        'section',
        { class: 'doc' },
        refused.length > 0 ? h('p', { class: 'as-status' }, mark('cross', 'danger'), h('span', null, 'The core refused a part of this document: ', h('code', null, refused.join(', ')))) : null,
        h('h2', null, 'Events'),
        examples.lines.length === 0
          ? h('p', { class: 'as-caption' }, 'Use the example. Each event shows here with its value.')
          : h(
              'ol',
              { class: 'events' },
              examples.lines.map((line) =>
                h('li', { 'data-k': line.id }, h('code', null, line.event), h('span', { class: 'events-value' }, show(line.value)), h('span', { class: 'as-caption' }, line.mutation ? `goes to the host as ${line.mutation.type}` : 'stays in the surface')),
              ),
            ),
      );
    },
    snippets({ view }) {
      const doc = exampleOf(spec, stateOf(spec, view.state), view.props);
      return doc === 'skeleton'
        ? []
        : [
            { title: 'The surface document of this example', language: 'json', text: JSON.stringify(doc, null, 2) },
            { title: 'Run it on the core', language: 'ts', text: asCode(doc) },
          ];
    },
    close: () => examples.close(),
  };
}
