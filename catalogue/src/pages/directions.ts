// The five visual directions side by side, each with the same small surface. One press uses a direction everywhere.
import { h } from '../dom.js';
import { LOOKS, LOOK_NAMES, lookAsCss, lookTokens, type LookName } from '../looks.js';
import { FIRST, history, item, type Page } from '../page.js';
import { icon, mark, p } from '../preview/draw.js';

/** Everything that a direction changes: a chosen row, a pending row, an object, data, a field, buttons and the composer. */
const sample = (look: LookName): HTMLElement =>
  h(
    'div',
    { class: 'sample' },
    h(
      'ul',
      { class: 'side-list sample-panel' },
      ([['Large files stop', true, 'progress', 'ring'], ['Rule for uploads', false, 'warning', 'warning'], ['Numbers for December', false, 'neutral', 'hollow']] as const).map(([title, chosen, tone, shape]) =>
        h('li', null, h('div', { class: 'side-row', 'aria-current': chosen ? 'true' : null }, mark(shape, tone), h('span', { class: 'side-title' }, title))),
      ),
    ),
    h('div', { class: 'breakout-surface' }, h('div', { class: 'as-stack', 'data-gap': 'small' }, h('strong', null, 'Slow network test'), h('span', null, '50 of 50 files arrived, also the largest one.'), h('div', { class: 'as-stack', 'data-direction': 'row', 'data-gap': 'small' }, p('button', { label: 'Open' }), p('button', { label: 'Share', kind: 'quiet' })))),
    p('table', { columns: [{ id: 'size', label: 'Size' }, { id: 'now', label: 'Arrived', align: 'end' }], rows: [['100 MB', '50 of 50'], ['1 GB', '50 of 50'], ['2.4 GB', '50 of 50']].map(([size = '', now = '']) => ({ id: size, cells: { size, now } })) }, { name: 'Files that arrived' }),
    h(
      'div',
      { class: 'sample-dock' },
      h('div', { class: 'pending-list' }, h('div', { class: 'pending-row' }, h('span', { class: 'pending-icon', title: 'Queued for next turn' }, icon('clock')), h('span', { class: 'pending-text' }, 'Then update the help page.'))),
      h(
        'div',
        { class: 'sample-pill' },
        h('span', { class: 'as-status' }, mark('ring', 'success'), h('span', null, 'Active')),
        h('span', { class: 'as-status' }, mark('warning', 'warning'), h('span', null, 'Needs you')),
        h('span', { class: 'as-status' }, icon('question', 'info'), h('span', null, 'Question')),
      ),
      h(
        'div',
        { class: 'composer' },
        h('div', { class: 'composer-line' }, h('span', { class: 'sample-field' }, 'Write a follow-up')),
        h('div', { class: 'composer-bar' }, h('span', { class: 'composer-icon' }, icon('attach')), h('span', { class: 'composer-grow' }), h('span', { class: 'composer-icon' }, icon('microphone')), h('span', { class: 'send' }, icon('arrow-up'))),
      ),
    ),
    h('span', { class: 'sr' }, `An example in the direction ${LOOKS[look].label}`),
  );

export const directions: Page = {
  path: 'foundations/directions',
  title: 'Visual directions',
  // A person looks for it beside the live surfaces, because it changes all of them. In the guide it opens the foundations.
  area: 'live',
  group: 'Foundations',
  summary: 'Five ways to show structure with few or no borders. The switch in the top bar changes every preview of this catalogue.',
  label: 'review',
  ...history({ '0.2.0': FIRST }),
  // All five stand beside each other.
  wants: 1320,
  rules: [
    'A direction changes grounds, edges and lines. It never changes a word, a target, a text colour or the focus ring.',
    'Tonal Steps is the default, so a surface has no border until somebody asks for one.',
    'A person who asks the system for more contrast gets an edge around each object, in every direction.',
  ],
  stage: ({ view, tokens, go }) =>
    h(
      'div',
      { class: 'directions' },
      LOOK_NAMES.map((name) => {
        const { label, summary, rules } = LOOKS[name],
          used = name === view.look;
        return h(
          'section',
          { class: 'direction', 'data-k': name, 'aria-label': label },
          h(
            'header',
            { class: 'direction-head on-canvas' },
            h('h3', { class: 'as-heading' }, label),
            h('p', null, summary),
            used ? h('span', { class: 'as-status direction-used' }, mark('check', 'success'), 'Used everywhere now') : h('button', { type: 'button', class: 'direction-use', onclick: () => go({ look: name }) }, 'Use it everywhere'),
          ),
          h('div', { 'data-look': name, style: lookTokens(name, tokens, view.mode) }, item(sample(name))),
          h('ul', { class: 'direction-rules on-canvas' }, rules.map((rule) => h('li', null, rule))),
        );
      }),
    ),
  snippets: ({ view, tokens }) => [{ title: `${LOOKS[view.look].label}, as CSS`, language: 'css', text: lookAsCss(view.look, tokens, view.mode) }],
};
