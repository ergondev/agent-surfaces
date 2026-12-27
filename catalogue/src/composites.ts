// Surfaces for the feed: the choice on the controller of the package, what the tools did, the numbers of a test and a picture.
// The triage list is in triage.ts, the draft in editable.ts, and the approval of the composer in approval.ts.
import { createChoiceController, type ChoiceController, type ChoiceSelectionMode, type ChoiceSurfaceSpecV1 } from '../../src/choice/index.js';
import { AnswerNotes } from './answer-note.js';
import { h } from './dom.js';
import { mark, p } from './preview/draw.js';
import { documentOf, t } from './preview/live.js';
import type { Wire } from './wire.js';

const button = (key: string, label: string, press: () => void, more: Partial<Parameters<typeof p<'button'>>[1]> = {}): HTMLElement => p('button', { label, ...more }, { on: { press }, key });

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

type Plan = (typeof PLANS)['options'][number];

export class Choice {
  /** The version that a person asks to change. */
  private revise: string | null = null;
  /** What the person wrote for each version. It stays when the person looks at another one first. */
  private readonly requests = new Map<string, string>();
  private ended = false;
  private controller: ChoiceController;
  private notes: AnswerNotes;

  constructor(
    private readonly wire: Wire,
    private readonly changed: () => void,
  ) {
    [this.controller, this.notes] = this.make('single');
  }

  /** Starts again, with one answer or with several ones. */
  load(mode: ChoiceSelectionMode): void {
    this.revise = null;
    this.requests.clear();
    [this.controller, this.notes] = this.make(mode);
  }

  private make(mode: ChoiceSelectionMode): readonly [ChoiceController, AnswerNotes] {
    const controller = createChoiceController({
      spec: { ...PLANS, selection_mode: mode },
      host: {
        dispatch: async (action) => {
          await new Promise((done) => setTimeout(done, 400));
          if (action.type === 'select_option') {
            const about = (id: string): string => action.option_notes?.find((entry) => entry.option_id === id)?.note ?? '';
            this.say('you', `select_option: ${action.options.map((o) => `"${o.label}"${about(o.id) ? ` (note: ${about(o.id)})` : ''}`).join(', ')}.${action.note ? ` Note: ${action.note}` : ''}`);
          }
          if (action.type === 'request_revision') {
            this.say('you', `request_revision for "${this.label(action.option_id)}": ${action.note}`);
            setTimeout(() => this.say('agent', `Reads the change for "${this.label(action.option_id)}" and makes a new version.`), 700);
          }
          return { ok: true, status: 'ok' };
        },
      },
      onStateChange: () => this.ended || this.changed(),
    });
    const notes = new AnswerNotes(
      'choice',
      { get: (id) => controller.getState().optionNotes?.find((entry) => entry.option_id === id)?.note ?? '', set: (id, text) => void controller.setOptionNote(id, text) },
      () => this.changed(),
    );
    return [controller, notes];
  }

  /** An answer that comes later changes nothing. */
  stop(): void {
    this.ended = true;
  }

  private label = (id: string): string => PLANS.options.find((option) => option.id === id)?.label ?? id;

  private say(from: 'you' | 'agent', text: string): void {
    if (!this.ended) this.wire.say(from, text);
  }

  /** Opens the request for a change of one version, with the cursor in it. Null: back to the buttons. Each of them stands where the other one was, so the view never moves. */
  private ask(id: string | null): void {
    const root = document.activeElement?.closest('.choice'),
      to = id === null ? `[data-k="${this.revise}"] [data-k="ask"]` : `[data-k="${id}"] .plan-request .as-input`;
    this.revise = id;
    this.changed();
    root?.querySelector<HTMLElement>(to)?.focus({ preventScroll: true });
  }

  private send({ id }: Plan): void {
    const text = this.requests.get(id)?.trim();
    if (!text) return;
    void this.controller.requestRevision(id, text);
    this.requests.delete(id);
    this.ask(null);
  }

  /** The two buttons of a version, and the request for a change in the same place. */
  private answer(option: Plan, picked: boolean): HTMLElement {
    const { id, label } = option,
      several = this.controller.selectionMode === 'multiple',
      asks = this.revise === id;
    return h(
      'div',
      { class: 'plan-answer same-place', 'data-k': 'answer' },
      h(
        'div',
        { class: 'plan-actions', 'data-k': 'actions', 'data-shown': !asks },
        h('button', { type: 'button', role: several ? 'checkbox' : 'radio', 'aria-checked': picked, class: 'as-button', 'data-kind': 'normal', 'data-k': 'choose', onclick: () => void (several ? this.controller.toggleOption(id) : this.controller.selectOption(id)) }, picked ? mark('check', 'info') : mark('hollow', 'neutral'), h('span', { class: 'plan-pick', 'data-longest': 'Your choice' }, picked ? 'Your choice' : 'Choose')),
        button('ask', 'Ask for a change', () => this.ask(id), { kind: 'quiet' }),
      ),
      h(
        'div',
        { class: 'plan-request', 'data-k': 'request', 'data-shown': asks },
        p('field', { value: this.requests.get(id) ?? '', placeholder: 'What must change?' }, { name: `Change for "${label}"`, on: { change: (value) => void this.requests.set(id, String(value)), submit: () => this.send(option), cancel: () => this.ask(null) } }),
        h('div', { class: 'plan-send' }, button('send', 'Send the change', () => this.send(option), { icon: 'arrow-up', iconOnly: true }), button('cancel', 'Cancel', () => this.ask(null), { icon: 'close', iconOnly: true, kind: 'quiet' })),
      ),
    );
  }

  draw(): HTMLElement {
    const c = this.controller,
      state = c.getState(),
      chosen = state.selectedOptionIds,
      metrics = PLANS.options[0]?.metrics?.map((metric) => metric.label) ?? [];
    const done = state.committed === true;
    return h(
      'section',
      { class: 'choice', 'aria-label': PLANS.prompt },
      h('h3', { class: 'as-heading' }, PLANS.prompt),
      h('p', { class: 'as-caption' }, PLANS.description ?? ''),
      h(
        'div',
        { class: 'choice-grid', role: c.selectionMode === 'multiple' ? 'group' : 'radiogroup', 'aria-label': 'Versions', style: { '--rows': 5 + metrics.length } },
        PLANS.options.map((option) => {
          const picked = chosen.includes(option.id);
          return h(
            'div',
            { class: 'plan', 'data-k': option.id, 'data-picked': picked },
            h('div', { class: 'plan-who' }, p('avatar', { actor: { id: option.agent?.name ?? option.id, kind: 'agent', name: option.agent?.name ?? 'Agent' } }), h('span', null, option.agent?.name), h('span', { class: 'as-caption' }, option.agent?.role)),
            h('div', { class: 'plan-name' }, h('strong', null, option.label), option.recommended ? h('span', { class: 'as-status' }, mark('dot', 'info'), 'Recommended') : null, h('span', null, option.summary)),
            metrics.map((label) => h('div', { class: 'plan-metric', 'data-k': label }, h('span', { class: 'as-caption' }, label), h('span', { class: 'as-strong' }, option.metrics?.find((metric) => metric.label === label)?.value ?? 'Not measured'))),
            h('ul', { class: 'plan-points' }, option.pros?.map((text) => h('li', null, mark('check', 'success'), text)), option.cons?.map((text) => h('li', null, mark('minus', 'neutral'), text))),
            this.answer(option, picked),
            h('div', { class: 'plan-note', 'data-k': 'note' }, picked ? [this.notes.button(option.id, option.label), this.notes.body(option.id, option.label)] : null),
          );
        }),
      ),
      h(
        'div',
        { class: 'choice-foot', 'data-k': 'confirm' },
        p('field', { value: state.note ?? '', placeholder: 'Optional' }, { name: 'A note for the agents', grow: true, on: { change: (value) => void c.setNote(String(value)) } }),
        done ? p('status', { value: 'saved', kind: 'write', text: `Confirmed: ${chosen.map(this.label).join(', ')}` }) : button('confirm', 'Confirm the choice', () => (this.notes.flush(), void c.commitSelection()), { kind: 'primary', locked: chosen.length === 0 }),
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
      h('div', { class: 'same-place' }, h('div', { 'data-k': 'chart', 'data-shown': view !== 'table' }, this.chart(view === 'table' ? 'arrived' : view)), h('div', { 'data-k': 'table', 'data-shown': view === 'table' }, this.table())),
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
