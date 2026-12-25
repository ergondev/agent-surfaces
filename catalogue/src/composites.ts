// The composite surfaces. The triage list and the choice run on the controllers of the package. Each one talks to a small
// demo host in this page, so the traffic goes in both directions. The approval is in approval.ts, and the draft in editable.ts.
import { createChoiceController, type ChoiceController, type ChoiceSurfaceSpecV1 } from '../../src/choice/index.js';
import type { SurfaceDispatchResultV1 } from '../../src/core/index.js';
import { TRIAGE_STATUSES, createTriageListController, type TriageItemV1, type TriageListController, type TriageSeverityV1, type TriageStatusV1 } from '../../src/triage/index.js';
import type { ToneV1 } from '../../src/contracts/index.js';
import type { Line } from './approval.js';
import { h } from './dom.js';
import { mark, p } from './preview/draw.js';
import { documentOf, t } from './preview/live.js';

const button = (label: string, press: () => void, more: Partial<Parameters<typeof p<'button'>>[1]> = {}): HTMLElement =>
  p('button', { label, ...more }, { on: { press }, key: label });

export const traffic = (lines: readonly Line[]): HTMLElement =>
  h(
    'section',
    { class: 'doc traffic', 'aria-label': 'Traffic with the host' },
    h('h2', null, 'What went over the wire'),
    lines.length === 0
      ? h('p', { class: 'as-caption' }, 'Nothing yet. Use the surface above.')
      : h('ol', { 'aria-live': 'polite' }, lines.map((line, i) => h('li', { 'data-k': lines.length - i }, h('span', { class: 'traffic-from' }, line.from === 'you' ? 'You' : line.from === 'agent' ? 'Agent' : 'Host'), h('span', null, line.text)))),
  );

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// ---------------------------------------------------------------- triage

export const TRIAGE_WORDS: Readonly<Record<TriageStatusV1, readonly [string, ToneV1]>> = {
  auto_fixed: ['Repaired by the agent', 'success'],
  fixed: ['Fixed', 'success'],
  needs_decision: ['Needs a decision', 'warning'],
  open: ['Open', 'info'],
  in_progress: ['In progress', 'progress'],
  parked: ['Parked', 'neutral'],
  deferred: ['Deferred', 'neutral'],
};
const SEVERITY: Readonly<Record<TriageSeverityV1, readonly [string, ToneV1]>> = {
  critical: ['Critical', 'danger'],
  high: ['High', 'danger'],
  medium: ['Medium', 'warning'],
  low: ['Low', 'info'],
  info: ['Note', 'neutral'],
};

const FINDINGS: readonly TriageItemV1[] = [
  { id: 'f1', group: 'Uploads', title: 'A lost part starts the file again', summary: 'The client sends the first part again after a lost connection.', severity: 'critical', category: 'bug', status: 'in_progress', evidence: [{ label: 'Source', path: 'src/upload/resume.ts', line: 88 }] },
  { id: 'f2', group: 'Uploads', title: 'The error text blames the person', summary: 'It says "Invalid file" when the server is too slow.', severity: 'medium', category: 'ui', status: 'needs_decision', evidence: [{ label: 'Source', path: 'src/upload/messages.ts', line: 14 }] },
  { id: 'f3', group: 'Uploads', title: 'No test with an empty file', severity: 'low', category: 'qa', status: 'open', evidence: [{ label: 'Source', path: 'test/upload/size.test.ts' }] },
  { id: 'f4', group: 'Security', title: 'A signed address is valid for seven days', summary: 'One hour is enough for each part.', severity: 'high', category: 'security', status: 'open', evidence: [{ label: 'Source', path: 'src/server/storage/create-a-signed-address-for-each-part-of-a-large-file.ts', line: 203 }] },
  { id: 'f5', group: 'Security', title: 'An old library had a known fault', severity: 'medium', category: 'security', status: 'auto_fixed' },
];

export class Triage {
  readonly lines: Line[] = [];
  refuseNext = false;
  private readonly items = FINDINGS.map((item) => ({ ...item }));
  private turn = 0;
  private readonly controller: TriageListController;

  constructor(private readonly changed: () => void) {
    this.controller = createTriageListController({
      surfaceId: 'demo-triage',
      items: this.items,
      adapter: { dispatch: (action) => this.host(action.type, action) },
      onStatusRejection: ({ itemId, message }) => {
        this.say('host', `Refused the change of "${this.title(itemId)}". The old state is back. ${message}`);
      },
    });
    this.controller.subscribe(() => changed());
  }

  private title = (id: string): string => this.items.find((item) => item.id === id)?.title ?? id;

  private say(from: Line['from'], text: string): void {
    this.lines.unshift({ from, text });
    this.lines.length = Math.min(this.lines.length, 6);
    this.changed();
  }

  /** The other side of the wire. It answers after a moment, like a real host. */
  private async host(type: string, action: object): Promise<SurfaceDispatchResultV1> {
    const refuse = this.refuseNext;
    this.refuseNext = false;
    await wait(500);
    if (refuse) return { ok: false, status: 'error', error: { code: 'conflict', message: 'Another person changed it first.' } };
    if (type === 'set_status') {
      const { item_id: id, status } = action as { item_id: string; status: TriageStatusV1 };
      this.patch(id, status);
      this.say('you', `"${this.title(id)}" is now: ${TRIAGE_WORDS[status][0].toLowerCase()}.`);
    } else if (type === 'action_now') {
      const { item_ids: ids } = action as { item_ids: string[] };
      for (const id of ids) this.patch(id, 'in_progress');
      this.say('you', `Start now: ${ids.map((id) => `"${this.title(id)}"`).join(', ')}.`);
      this.controller.clearSelection();
    } else {
      this.say('you', `Talk about "${this.title((action as { item_id: string }).item_id)}". The draft opens in the thread.`);
    }
    return { ok: true, status: 'ok' };
  }

  private patch(id: string, status: TriageStatusV1): void {
    const at = this.items.findIndex((item) => item.id === id),
      item = this.items[at];
    if (item) this.items[at] = { ...item, status };
    this.controller.setItems(this.items);
  }

  /** The agent changes a finding by itself, and the list follows. */
  agentStep(): void {
    const open = this.items.filter((item) => item.status === 'open' || item.status === 'in_progress');
    const item = open[this.turn++ % Math.max(1, open.length)];
    if (!item) return this.say('agent', 'Every finding has an answer.');
    this.patch(item.id, item.status === 'open' ? 'in_progress' : 'auto_fixed');
    this.say('agent', item.status === 'open' ? `Started on "${item.title}".` : `Repaired "${item.title}", with a test.`);
  }

  draw(): HTMLElement {
    const c = this.controller,
      selected = new Set(c.getState().selectedIds),
      overrides = c.getState().statusOverrides;
    return h(
      'section',
      { class: 'triage', 'aria-label': 'Findings of the upload review' },
      h(
        'div',
        { class: 'triage-bar' },
        h('h3', { class: 'as-heading' }, 'Findings of the upload review'),
        h('span', { class: 'as-caption', 'aria-live': 'polite' }, selected.size > 0 ? `${selected.size} selected` : `${this.items.length} findings`),
        h(
          'span',
          { class: 'triage-tools' },
          button(selected.size > 0 ? 'Clear' : 'Select all', () => (selected.size > 0 ? c.clearSelection() : c.selectAll()), { kind: 'quiet' }),
          button('Start now', () => void c.actionNow(), { kind: 'primary', icon: 'play', locked: selected.size === 0 }),
        ),
      ),
      c.getGroups().map((group) =>
        h(
          'div',
          { class: 'triage-group', 'data-k': group.name },
          h('button', { type: 'button', class: 'as-disclosure-head', 'aria-expanded': !group.collapsed, onclick: () => c.toggleGroup(group.name) }, p('icon', { icon: group.collapsed ? 'chevron-right' : 'chevron-down' }), h('span', { class: 'as-strong' }, group.name), h('span', { class: 'as-count' }, group.items.length)),
          group.collapsed ? null : h('ul', null, group.items.map((item) => this.row(item, selected.has(item.id), overrides[item.id] !== undefined))),
        ),
      ),
    );
  }

  private row(item: TriageItemV1, picked: boolean, saving: boolean): HTMLElement {
    const [word, tone] = item.severity ? SEVERITY[item.severity] : ['', 'neutral' as const];
    const place = item.evidence?.[0]?.path;
    return h(
      'li',
      { class: 'finding', 'data-k': item.id, 'data-pending': item.status === 'needs_decision' },
      p('toggle', { on: picked, style: 'check' }, { name: `Select ${item.title}`, on: { change: () => this.controller.toggleSelect(item.id) } }),
      h(
        'div',
        { class: 'finding-text' },
        h('span', { class: 'as-strong' }, item.title),
        item.summary ? h('span', null, item.summary) : null,
        h('span', { class: 'finding-facts' }, word ? h('span', { class: 'as-status' }, mark('dot', tone), word) : null, place ? h('code', { title: place }, `${place}${item.evidence?.[0]?.line ? `:${item.evidence[0].line}` : ''}`) : null),
      ),
      h(
        'div',
        { class: 'finding-state' },
        mark(saving ? 'ring' : item.status === 'needs_decision' ? 'diamond' : /fixed/.test(item.status) ? 'check' : item.status === 'open' ? 'hollow' : 'half', TRIAGE_WORDS[item.status]?.[1] ?? 'neutral'),
        p(
          'select',
          { options: TRIAGE_STATUSES.map((id) => ({ id, label: TRIAGE_WORDS[id][0] })), value: [item.status] },
          { name: `State of ${item.title}`, key: 'state', on: { change: (value) => void this.controller.setStatus(item.id, (value as TriageStatusV1[])[0] ?? 'open') } },
        ),
      ),
      p('button', { label: `Talk about ${item.title}`, icon: 'comment', iconOnly: true, kind: 'quiet' }, { key: 'talk', on: { press: () => void this.controller.discuss(item.id, 'draft') } }),
    );
  }
}

// ---------------------------------------------------------------- choice

export const PLANS: ChoiceSurfaceSpecV1 = {
  schema: 'agent-surfaces.choice.v1',
  surface_id: 'demo-choice',
  prompt: 'Which way do we continue a lost upload?',
  description: 'Three agents made a working version. The tests and the numbers come from the same machine.',
  selection_mode: 'single',
  allow_custom_note: true,
  options: [
    { id: 'server', label: 'The server remembers', agent: { name: 'Builder', role: 'Backend' }, summary: 'The client asks for the last part, and continues from there.', recommended: true, pros: ['Works after a new browser', 'One place holds the truth'], cons: ['One more request at the start'], metrics: [{ label: 'Lost data', value: '0 MB' }, { label: 'Code', value: '+214 lines' }, { label: 'Tests', value: '38 of 38' }] },
    { id: 'client', label: 'The browser remembers', agent: { name: 'Reviewer', role: 'Web' }, summary: 'The browser writes down each part that arrived.', pros: ['No change on the server'], cons: ['Lost with the browser data', 'Two tabs can disagree'], metrics: [{ label: 'Lost data', value: '0 to 8 MB' }, { label: 'Code', value: '+96 lines' }, { label: 'Tests', value: '31 of 38' }] },
    { id: 'small', label: 'Smaller parts only', agent: { name: 'Scout', role: 'Research' }, summary: 'Parts of 1 MB, so a new start costs little.', pros: ['The smallest change'], cons: ['A large file still starts again'], metrics: [{ label: 'Lost data', value: 'up to the file' }, { label: 'Code', value: '+12 lines' }, { label: 'Tests', value: '24 of 38' }] },
  ],
};

export class Choice {
  readonly lines: Line[] = [];
  private revise: string | null = null;
  private request = '';
  private readonly controller: ChoiceController;

  constructor(private readonly changed: () => void) {
    this.controller = createChoiceController({
      spec: PLANS,
      host: {
        dispatch: async (action) => {
          await wait(400);
          if (action.type === 'select_option') this.say('you', `Confirmed: ${action.options.map((o) => o.label).join(', ')}.${action.note ? ` Note: ${action.note}` : ''}`);
          if (action.type === 'request_revision') {
            this.say('you', `A change for "${this.label(action.option_id)}": ${action.note}`);
            setTimeout(() => this.say('agent', `Reads the change for "${this.label(action.option_id)}" and makes a new version.`), 700);
          }
          return { ok: true, status: 'ok' };
        },
      },
      onStateChange: () => changed(),
    });
  }

  private label = (id: string): string => PLANS.options.find((option) => option.id === id)?.label ?? id;

  private say(from: Line['from'], text: string): void {
    this.lines.unshift({ from, text });
    this.lines.length = Math.min(this.lines.length, 6);
    this.changed();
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
            h('div', { class: 'plan-name' }, h('strong', null, option.label), option.recommended ? h('span', { class: 'as-status' }, mark('dot', 'info'), 'Recommended by the agents') : null, h('span', null, option.summary)),
            metrics.map((label) => h('div', { class: 'plan-metric', 'data-k': label }, h('span', { class: 'as-caption' }, label), h('span', { class: 'as-strong' }, option.metrics?.find((metric) => metric.label === label)?.value ?? 'Not measured'))),
            h('ul', { class: 'plan-points' }, option.pros?.map((text) => h('li', null, mark('check', 'success'), text)), option.cons?.map((text) => h('li', null, mark('minus', 'neutral'), text))),
            h(
              'div',
              { class: 'plan-actions' },
              h('button', { type: 'button', role: 'radio', 'aria-checked': picked, class: 'as-button', 'data-kind': 'normal', onclick: () => void c.selectOption(option.id) }, picked ? mark('check', 'info') : mark('hollow', 'neutral'), h('span', null, picked ? 'Your choice' : 'Choose')),
              button('Ask for a change', () => ((this.revise = this.revise === option.id ? null : option.id), this.changed()), { kind: 'quiet' }),
            ),
          );
        }),
      ),
      this.revise
        ? h(
            'div',
            { class: 'choice-foot', 'data-k': 'revise' },
            p('field', { value: this.request, placeholder: 'What must change?' }, { name: `Change for "${this.label(this.revise)}"`, grow: true, on: { change: (value) => void (this.request = String(value)) } }),
            button('Send the change', () => {
              if (!this.request.trim() || !this.revise) return;
              void c.requestRevision(this.revise, this.request.trim());
              this.request = '';
              this.revise = null;
              this.changed();
            }),
          )
        : null,
      h(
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
      view === 'table' ? this.table() : this.chart(view),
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
