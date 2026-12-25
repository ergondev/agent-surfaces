// Surfaces for the feed: the choice on the controller of the package, what the tools did, the numbers of a test and a picture.
// The triage list is in triage.ts, the draft in editable.ts, and the approval of the composer in approval.ts.
import { createChoiceController, type ChoiceController, type ChoiceSurfaceSpecV1 } from '../../src/choice/index.js';
import { h } from './dom.js';
import { mark, p } from './preview/draw.js';
import { documentOf, t } from './preview/live.js';
import type { Wire } from './wire.js';

const button = (label: string, press: () => void, more: Partial<Parameters<typeof p<'button'>>[1]> = {}): HTMLElement =>
  p('button', { label, ...more }, { on: { press }, key: label });

// ---------------------------------------------------------------- choice

export const PLANS: ChoiceSurfaceSpecV1 = {
  schema: 'agent-surfaces.choice.v1',
  surface_id: 'demo-choice',
  prompt: 'Which way do we continue a lost upload?',
  description: 'All tests and all numbers come from the same machine.',
  selection_mode: 'single',
  allow_custom_note: true,
  options: [
    { id: 'server', label: 'The server remembers', agent: { name: 'Builder', role: 'Backend' }, summary: 'The client asks for the last part, and continues from there.', recommended: true, pros: ['Works after a new browser', 'One place holds the truth'], cons: ['One more request at the start'], metrics: [{ label: 'Lost data', value: '0 MB' }, { label: 'Code', value: '+214 lines' }, { label: 'Tests', value: '38 of 38' }] },
    { id: 'client', label: 'The browser remembers', agent: { name: 'Reviewer', role: 'Web' }, summary: 'The browser writes down each part that arrived.', pros: ['No change on the server'], cons: ['Lost with the browser data', 'Two tabs can disagree'], metrics: [{ label: 'Lost data', value: '0 to 8 MB' }, { label: 'Code', value: '+96 lines' }, { label: 'Tests', value: '31 of 38' }] },
    { id: 'small', label: 'Smaller parts only', agent: { name: 'Scout', role: 'Research' }, summary: 'Parts of 1 MB, so a new start costs little.', pros: ['The smallest change'], cons: ['A large file still starts again'], metrics: [{ label: 'Lost data', value: 'up to the file' }, { label: 'Code', value: '+12 lines' }, { label: 'Tests', value: '24 of 38' }] },
  ],
};

export class Choice {
  private revise: string | null = null;
  private request = '';
  private ended = false;
  private readonly controller: ChoiceController;

  constructor(
    private readonly wire: Wire,
    private readonly changed: () => void,
  ) {
    this.controller = createChoiceController({
      spec: PLANS,
      host: {
        dispatch: async (action) => {
          await new Promise((done) => setTimeout(done, 400));
          if (action.type === 'select_option') this.say('you', `select_option: ${action.options.map((o) => `"${o.label}"`).join(', ')}.${action.note ? ` Note: ${action.note}` : ''}`);
          if (action.type === 'request_revision') {
            this.say('you', `request_revision for "${this.label(action.option_id)}": ${action.note}`);
            setTimeout(() => this.say('agent', `Reads the change for "${this.label(action.option_id)}" and makes a new version.`), 700);
          }
          return { ok: true, status: 'ok' };
        },
      },
      onStateChange: () => this.ended || changed(),
    });
  }

  /** An answer that comes later changes nothing. */
  stop(): void {
    this.ended = true;
  }

  private label = (id: string): string => PLANS.options.find((option) => option.id === id)?.label ?? id;

  private say(from: 'you' | 'agent', text: string): void {
    if (!this.ended) this.wire.say(from, text);
  }

  /** Opens the line for a change of one version, with the cursor in it. Null: back to the note and the answer. */
  private ask(id: string | null): void {
    const root = document.activeElement?.closest('.choice');
    this.revise = id;
    this.changed();
    if (id !== null) root?.querySelector<HTMLElement>('[data-k="revise"] .as-input')?.focus();
  }

  draw(): HTMLElement {
    const c = this.controller,
      state = c.getState(),
      chosen = state.selectedOptionIds[0],
      metrics = PLANS.options[0]?.metrics?.map((metric) => metric.label) ?? [];
    const done = state.committed === true && state.committedOptionIds?.[0] === chosen;
    return h(
      'section',
      { class: 'choice', 'aria-label': PLANS.prompt },
      h('h3', { class: 'as-heading' }, PLANS.prompt),
      h('p', { class: 'as-caption' }, PLANS.description ?? ''),
      h(
        'div',
        { class: 'choice-grid', role: 'radiogroup', 'aria-label': 'Versions', style: { '--rows': 4 + metrics.length } },
        PLANS.options.map((option) => {
          const picked = option.id === chosen;
          return h(
            'div',
            { class: 'plan', 'data-k': option.id, 'data-picked': picked },
            h('div', { class: 'plan-who' }, p('avatar', { actor: { id: option.agent?.name ?? option.id, kind: 'agent', name: option.agent?.name ?? 'Agent' } }), h('span', null, option.agent?.name), h('span', { class: 'as-caption' }, option.agent?.role)),
            h('div', { class: 'plan-name' }, h('strong', null, option.label), option.recommended ? h('span', { class: 'as-status' }, mark('dot', 'info'), 'Recommended') : null, h('span', null, option.summary)),
            metrics.map((label) => h('div', { class: 'plan-metric', 'data-k': label }, h('span', { class: 'as-caption' }, label), h('span', { class: 'as-strong' }, option.metrics?.find((metric) => metric.label === label)?.value ?? 'Not measured'))),
            h('ul', { class: 'plan-points' }, option.pros?.map((text) => h('li', null, mark('check', 'success'), text)), option.cons?.map((text) => h('li', null, mark('minus', 'neutral'), text))),
            h(
              'div',
              { class: 'plan-actions' },
              h('button', { type: 'button', role: 'radio', 'aria-checked': picked, class: 'as-button', 'data-kind': 'normal', onclick: () => void c.selectOption(option.id) }, picked ? mark('check', 'info') : mark('hollow', 'neutral'), h('span', { class: 'plan-pick', 'data-longest': 'Your choice' }, picked ? 'Your choice' : 'Choose')),
              button('Ask for a change', () => this.ask(this.revise === option.id ? null : option.id), { kind: 'quiet' }),
            ),
          );
        }),
      ),
      // One line for both, so the surface keeps its height and no row of the feed moves.
      this.revise
        ? h(
            'div',
            { class: 'choice-foot', 'data-k': 'revise' },
            p('field', { value: this.request, placeholder: 'What must change?' }, { name: `Change for "${this.label(this.revise)}"`, grow: true, on: { change: (value) => void (this.request = String(value)) } }),
            button('Send the change', () => {
              if (!this.request.trim() || !this.revise) return;
              void c.requestRevision(this.revise, this.request.trim());
              this.request = '';
              this.ask(null);
            }),
            button('Cancel', () => this.ask(null), { kind: 'quiet' }),
          )
        : h(
            'div',
            { class: 'choice-foot', 'data-k': 'confirm' },
            p('field', { value: state.note ?? '', placeholder: 'Optional' }, { name: 'A note for the agents', grow: true, on: { change: (value) => void c.setNote(String(value)) } }),
            done ? p('status', { value: 'saved', kind: 'write', text: `Confirmed: ${this.label(chosen ?? '')}` }) : button('Confirm the choice', () => void c.commitSelection(), { kind: 'primary', locked: !chosen }),
          ),
    );
  }
}

// ---------------------------------------------------------------- the parts of the transcript

export const TOOLS_DOC = documentOf(
  'demo-tools',
  t('disclosure', { open: { $bind: '/local/open', else: false } }, {
    on: { change: { set: { '/local/open': { $event: '/value' } } } },
    children: [
      t('status', { kind: 'tool', value: 'succeeded', text: 'Read 9 files, changed 3 and ran the tests, in 2 min 08 s' }),
      t('list', { role: 'list' }, {
        children: [
          t('text', { text: 'src/upload/resume.ts', role: 'mono' }),
          t('text', { text: 'src/upload/messages.ts', role: 'mono' }),
          t('text', { text: 'test/upload/size.test.ts', role: 'mono' }),
        ],
      }),
      t('code', { language: 'diff', text: '-  return upload(file, 0);\n+  const place = await lastPart(file.id);\n+  return upload(file, place);', copyable: true }),
    ],
  }),
);

interface Size {
  readonly size: string;
  /** Of 50 files. */
  readonly arrived: readonly [number, number];
  /** Minutes for one file. Null: no file of this size arrived. */
  readonly minutes: readonly [number | null, number];
}
const SIZES: readonly Size[] = [
  { size: '10 MB', arrived: [50, 50], minutes: [0.4, 0.4] },
  { size: '100 MB', arrived: [44, 50], minutes: [6, 3.5] },
  { size: '500 MB', arrived: [31, 50], minutes: [41, 14] },
  { size: '1 GB', arrived: [12, 50], minutes: [118, 29] },
  { size: '2.4 GB', arrived: [0, 50], minutes: [null, 71] },
];
const RESULT_VIEWS = { arrived: 'Files that arrived', minutes: 'Time for one file', table: 'Table' } as const;
type ResultView = keyof typeof RESULT_VIEWS;

/** An interactive artefact in the feed: the same numbers as two charts and as a table. */
export class Results {
  private view: ResultView = 'arrived';

  constructor(
    private readonly scope: string,
    private readonly changed: () => void,
  ) {}

  draw(): HTMLElement {
    const { view } = this;
    return h(
      'section',
      { class: 'object results', 'aria-label': 'Result of the slow network test' },
      h(
        'div',
        { class: 'results-head' },
        h('h3', { class: 'as-heading' }, 'Slow network test, 50 files of each size'),
        p(
          'select',
          { view: 'segments', options: Object.entries(RESULT_VIEWS).map(([id, label]) => ({ id, label })), value: [view] },
          { key: 'view', scope: this.scope, on: { change: (ids) => ((this.view = (ids as ResultView[])[0] ?? 'arrived'), this.changed()) } },
        ),
      ),
      // Both stand in the same place, so the higher one gives the height, and a press on the switch moves nothing.
      h('div', { class: 'results-body' }, h('div', { 'data-k': 'chart', 'data-shown': view !== 'table' }, this.chart(view === 'table' ? 'arrived' : view)), h('div', { 'data-k': 'table', 'data-shown': view === 'table' }, this.table())),
    );
  }

  private chart(view: 'arrived' | 'minutes'): HTMLElement {
    const most = Math.max(...SIZES.flatMap((row) => row[view].map((value) => value ?? 0)));
    const words = (value: number | null): string => (value === null ? 'None arrived' : view === 'arrived' ? `${value}` : `${value} min`);
    const bar = (value: number | null, when: 'before' | 'after'): HTMLElement =>
      h('span', { class: 'bar-row', 'data-when': when }, h('span', { class: 'bar-fill', style: { '--share': ((value ?? 0) / most).toFixed(4) } }), h('span', { class: 'bar-value' }, words(value)));
    return h(
      'div',
      { class: 'bars', role: 'img', 'aria-label': `${RESULT_VIEWS[view]}. ${SIZES.map((row) => `${row.size}: before ${words(row[view][0])}, now ${words(row[view][1])}`).join('. ')}` },
      h('p', { class: 'bars-key', 'aria-hidden': 'true' }, h('span', { 'data-when': 'before' }, 'Before the repair'), h('span', { 'data-when': 'after' }, 'Now')),
      SIZES.map((row) => h('div', { class: 'bars-group', 'data-k': row.size, 'aria-hidden': 'true' }, h('span', { class: 'bars-name' }, row.size), h('span', { class: 'bars-pair' }, bar(row[view][0], 'before'), bar(row[view][1], 'after')))),
    );
  }

  private table(): HTMLElement {
    const time = (value: number | null): string => (value === null ? 'None arrived' : `${value} min`);
    return p(
      'table',
      {
        columns: [
          { id: 'size', label: 'Size of the file' },
          { id: 'before', label: 'Arrived before', align: 'end' },
          { id: 'after', label: 'Arrived now', align: 'end' },
          { id: 'slow', label: 'Time before', align: 'end' },
          { id: 'fast', label: 'Time now', align: 'end' },
        ],
        rows: SIZES.map(({ size, arrived, minutes }) => ({ id: size, cells: { size, before: `${arrived[0]} of 50`, after: `${arrived[1]} of 50`, slow: time(minutes[0]), fast: time(minutes[1]) } })),
      },
      { name: 'Slow network test' },
    );
  }
}

/** A picture in the feed, with the line that explains it. */
export const picture = (): HTMLElement =>
  h('figure', { class: 'picture' }, p('image', { asset: 'asset:harbour', alt: 'A harbour in the evening, with two sailing boats', ratio: 2.4 }), h('figcaption', { class: 'as-caption' }, 'The picture for the top of the help page, 1280 by 720.'));
