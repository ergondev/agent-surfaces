// The 28 primitives: one page with all of them, and one page for each. Every example is a surface document on the core of the package.
import type { PrimitiveNameV1 } from '../../../src/contracts/index.js';
import { h } from '../dom.js';
import { FIRST, LABELS, VERSION, type Ctx, type Page } from '../page.js';
import { inline, mark, p } from '../preview/draw.js';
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

export function primitivePages(): readonly Page[] {
  let ctx: Ctx | null = null,
    held = '',
    source = false,
    count = 0;
  const lines: (EventLine & { readonly id: number })[] = [];
  const surfaces = new Surfaces((line) => {
    lines.unshift({ ...line, id: ++count });
    lines.length = Math.min(lines.length, 6);
    ctx?.redraw();
  });

  const example = (spec: Spec, state: StateName, changed: Readonly<Record<string, string>>): HTMLElement => {
    const doc = exampleOf(spec, state, changed);
    const el = doc === 'skeleton' ? skeleton(spec.type) : surfaces.draw(doc, hostOf(spec, state, () => ctx?.go({ state: 'normal' })));
    if (state === 'hover' || state === 'focus') {
      const part = PART[state][spec.type] ?? CONTROL;
      (el.matches(part) ? el : el.querySelector(part))?.setAttribute('data-force', state);
    }
    return h('div', { class: 'face' }, el);
  };

  /** A new state or a new prop starts the example again. A press inside the example does not. */
  const open = (next: Ctx, specs: readonly Spec[]): void => {
    ctx = next;
    const key = `${next.view.path}?${next.view.state}&${JSON.stringify(next.view.props)}`;
    if (key === held) return;
    held = key;
    for (const { type } of specs) surfaces.reset(`primitive-${type}`);
  };

  const close = (): void => {
    lines.length = 0;
    held = '';
    source = false;
    ctx = null;
  };

  const all: Page = {
    path: 'primitives',
    title: 'All 28 primitives',
    group: 'Primitives',
    summary: 'The closed list. Every surface is made from these, and each renderer draws all of them.',
    version: VERSION,
    label: 'review',
    changes: FIRST,
    states: Object.entries(STATE_LABELS).map(([id, label]) => ({ id, label })),
    stage(next) {
      open(next, ALL_SPECS);
      return h(
        'div',
        { class: 'blocks' },
        GROUPS.map((group) =>
          h(
            'section',
            { class: 'part-block', 'data-k': group },
            h('h2', { class: 'as-text', 'data-role': 'title' }, group),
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
                    { class: 'entry-head' },
                    h('h3', { class: 'as-heading' }, h('a', { class: 'entry-link', href: next.href(`primitives/${spec.type}`), 'data-nav': `primitives/${spec.type}` }, titleOf(spec.type))),
                    h('span', { class: 'as-badge' }, 'v0.1'),
                    h('span', { class: 'as-status' }, mark('half', 'info'), LABELS['review']),
                    state === next.view.state ? null : h('span', { class: 'as-caption' }, `No ${STATE_LABELS[next.view.state as StateName]?.toLowerCase() ?? 'such'} state`),
                  ),
                  example(spec, state, {}),
                );
              }),
            ),
          ),
        ),
      );
    },
    close,
  };

  const pageOf = (spec: Spec): Page => {
    const gaps = GAPS[spec.type];
    return {
      path: `primitives/${spec.type}`,
      title: titleOf(spec.type),
      group: spec.group,
      summary: spec.summary,
      version: VERSION,
      label: 'review',
      changes: FIRST,
      ...(gaps ? { gaps } : {}),
      states: (Object.entries(STATE_LABELS) as [StateName, string][]).filter(([id]) => Object.hasOwn(spec.states, id)).map(([id, label]) => ({ id, label })),
      controls: spec.controls,
      value: (name, view) => propsOf(spec, stateOf(spec, view.state), view.props)[name],
      stage(next) {
        open(next, [spec]);
        return example(spec, stateOf(spec, next.view.state), next.view.props);
      },
      below({ view }) {
        const doc = exampleOf(spec, stateOf(spec, view.state), view.props),
          refused = surfaces.refused.get(`primitive-${spec.type}`) ?? [];
        return h(
          'section',
          { class: 'doc' },
          refused.length > 0 ? h('p', { class: 'as-status' }, mark('cross', 'danger'), h('span', null, 'The core refused a part of this document: ', h('code', null, refused.join(', ')))) : null,
          h('h2', null, 'Events'),
          lines.length === 0
            ? h('p', { class: 'as-caption' }, 'Use the example. Each event shows here with its value.')
            : h(
                'ol',
                { class: 'events' },
                lines.map((line) =>
                  h('li', { 'data-k': line.id }, h('code', null, line.event), h('span', { class: 'events-value' }, show(line.value)), h('span', { class: 'as-caption' }, line.mutation ? `goes to the host as ${line.mutation.type}` : 'stays in the surface')),
                ),
              ),
          gaps ? [h('h2', null, 'Not in this preview yet'), h('p', null, inline(gaps))] : null,
          doc === 'skeleton'
            ? null
            : p(
                'disclosure',
                { open: source },
                {
                  on: { change: (value) => ((source = value === true), ctx?.redraw()) },
                  children: [h('span', null, 'The surface document of this example'), source ? p('code', { text: JSON.stringify(doc, null, 2), language: 'json', copyable: true, lines: 28 }) : null],
                },
              ),
        );
      },
      close,
    };
  };

  return [all, ...ALL_SPECS.map(pageOf)];
}
