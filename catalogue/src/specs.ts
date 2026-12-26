// One spec for each primitive of the contract: an example, its states and the props that the inspector can change.
import type { IconV1, PrimitiveNameV1, PrimitivesV1 } from '../../src/contracts/index.js';
import type { SurfaceDoc } from '../../src/runtime/index.js';
import { ICON_PATHS } from './preview/icons.js';
import { PRIMITIVES, documentOf, t, type Bound, type Host, type Tree } from './preview/live.js';
import { STATUSES } from './preview/statuses.js';

export const GROUPS = ['Layout', 'Text and content', 'Controls', 'Data and status', 'Overlays and navigation', 'Media'] as const;
export type Group = (typeof GROUPS)[number];

export const STATE_LABELS = {
  normal: 'Normal',
  hover: 'Hover',
  focus: 'Focus',
  disabled: 'Disabled',
  loading: 'Loading',
  error: 'Error',
  empty: 'Empty',
  long: 'Long text',
} as const;
export type StateName = keyof typeof STATE_LABELS;

export type Control =
  | { readonly kind: 'choice'; readonly options: readonly string[]; readonly optional?: true }
  | { readonly kind: 'toggle' }
  | { readonly kind: 'number'; readonly min: number; readonly max: number; readonly step?: number; readonly optional?: true }
  | { readonly kind: 'text'; readonly multiline?: true };

type Patch<T extends PrimitiveNameV1> = Partial<PrimitivesV1[T]>;
/** `skeleton`: the surface waits for its first data. `retry`: the data did not arrive. `same`: only the look changes. */
type StateSpec<T extends PrimitiveNameV1> = Patch<T> | 'skeleton' | 'retry' | 'same';

export interface Spec<T extends PrimitiveNameV1 = PrimitiveNameV1> {
  readonly type: T;
  readonly group: Group;
  readonly summary: string;
  readonly props: PrimitivesV1[T];
  readonly name?: string;
  readonly states: { readonly [S in StateName]?: StateSpec<T> };
  readonly controls: { readonly [K in keyof PrimitivesV1[T]]?: Control };
  /** This event writes its value to this prop, in the state of the screen. */
  readonly live?: { readonly prop: keyof PrimitivesV1[T] & string; readonly event: string };
  readonly on?: Tree['on'];
  readonly children?: Tree['children'];
  /** Puts the example in a small surface, when the primitive alone shows too little. */
  readonly around?: (node: Tree, props: PrimitivesV1[T]) => Tree;
  readonly host?: (state: StateName) => Host;
}

const LONG_URL = 'https://files.example.com/reports/2026/12/a-path-with-no-space-that-never-wants-to-break/final-version-27-of-the-upload-summary.pdf';
const LONG = `A long line with an address in it: ${LONG_URL}`;

const TONES = ['neutral', 'info', 'progress', 'success', 'warning', 'danger'] as const;
const GAPS: Control = { kind: 'choice', options: ['none', 'small', 'medium', 'large'] };
const TONE: Control = { kind: 'choice', options: TONES, optional: true };
const TOGGLE: Control = { kind: 'toggle' };
const TEXT: Control = { kind: 'text' };

const body = (text: string): Tree => t('text', { text });
const caption = (text: string): Tree => t('text', { text, role: 'caption' });
const block = (text: string): Tree => t('card', {}, { children: [body(text)] });
const row = (...children: Tree[]): Tree => t('stack', { direction: 'row', gap: 'small', wrap: true }, { children });

// ---------------------------------------------------------------- the small demo host behind the list and the table

interface Task {
  readonly id: string;
  readonly title: string;
  readonly activity: string;
  readonly at: string;
}
const TASKS: Readonly<Record<string, Task>> = {
  a: { id: 'a', title: 'Resume an upload after a lost connection', activity: 'working', at: '2026-12-25T08:40:00Z' },
  b: { id: 'b', title: 'Show the reason when a file is refused', activity: 'waiting', at: '2026-12-25T08:12:00Z' },
  c: { id: 'c', title: 'Count retries for each file', activity: 'done', at: '2026-12-25T07:30:00Z' },
  d: { id: 'd', title: 'Test an empty file', activity: 'queued', at: '2026-12-25T07:05:00Z' },
};
let taskOrder = Object.keys(TASKS);

function listHost(state: StateName): Host {
  const long = state === 'long' ? { ...TASKS, a: { ...TASKS['a'], title: LONG } } : TASKS;
  return {
    data: { tasks: { order: state === 'empty' ? [] : taskOrder, byId: long as never } },
    actions: ['task.move'],
    act: ({ payload }) => {
      const { id, before } = payload as { id: string; before: string | null };
      const rest = taskOrder.filter((x) => x !== id);
      rest.splice(before === null ? rest.length : rest.indexOf(before), 0, id);
      taskOrder = rest;
    },
  };
}

const RUNS = [
  { id: 'r1', tone: 'success', cells: { step: 'Unit tests', files: 214, time: '1 min 12 s' } },
  { id: 'r2', tone: 'success', cells: { step: 'Upload tests', files: 38, time: '2 min 04 s' } },
  { id: 'r3', tone: 'danger', cells: { step: 'Slow network', files: 6, time: '4 min 30 s' } },
  { id: 'r4', tone: 'neutral', cells: { step: 'Accessibility', files: 51, time: '48 s' } },
] as const;
let runSort: { column: string; direction: 'up' | 'down' } = { column: 'step', direction: 'up' };

function tableHost(state: StateName): Host {
  const key = runSort.column as keyof (typeof RUNS)[number]['cells'];
  const rows = [...RUNS].sort((a, b) => String(a.cells[key]).localeCompare(String(b.cells[key]), 'en', { numeric: true }) * (runSort.direction === 'up' ? 1 : -1));
  const long = rows.map((r, i) => (i === 0 ? { ...r, cells: { ...r.cells, step: LONG } } : r));
  return {
    data: { runs: { rows: (state === 'empty' ? [] : state === 'long' ? long : rows) as never, sort: runSort } },
    actions: ['runs.sort'],
    act: ({ payload }) => void (runSort = payload as typeof runSort),
  };
}

// ---------------------------------------------------------------- the specs

const SPECS: { readonly [T in PrimitiveNameV1]: Omit<Spec<T>, 'type'> } = {
  // Layout
  stack: {
    group: 'Layout',
    summary: 'Puts things in a column or a row. `auto` is a row that becomes a column when the surface is narrow.',
    props: { direction: 'auto', gap: 'medium' },
    states: { normal: 'same', long: 'same' },
    controls: {
      direction: { kind: 'choice', options: ['column', 'row', 'auto'] },
      gap: GAPS,
      align: { kind: 'choice', options: ['start', 'center', 'end', 'stretch', 'baseline'], optional: true },
      wrap: TOGGLE,
      scroll: TOGGLE,
    },
    children: ['First', 'Second', 'Third'].map(block),
  },
  grid: {
    group: 'Layout',
    summary: 'Equal cells. Give a number of columns, or a smallest width and let the surface choose.',
    props: { minWidth: 'small', gap: 'medium' },
    states: { normal: 'same', long: 'same' },
    controls: {
      columns: { kind: 'number', min: 1, max: 6, optional: true },
      minWidth: { kind: 'choice', options: ['small', 'medium', 'large'] },
      gap: GAPS,
    },
    children: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map(block),
  },
  list: {
    group: 'Layout',
    summary: 'Rows with stable ids. Arrow keys, Home, End and type-to-find work with no extra code.',
    props: { role: 'list', selection: 'many', selected: ['b'], movable: false },
    name: 'Tasks',
    states: { normal: 'same', hover: 'same', focus: 'same', loading: 'skeleton', error: 'retry', empty: 'same', long: 'same' },
    controls: {
      role: { kind: 'choice', options: ['list', 'options', 'tree', 'feed', 'menu'] },
      selection: { kind: 'choice', options: ['none', 'one', 'many'] },
      movable: TOGGLE,
    },
    live: { prop: 'selected', event: 'select' },
    on: { move: { type: 'task.move', target: 'tasks', payload: { id: { $event: '/value/id' }, before: { $event: '/value/before' } } } },
    children: {
      each: '/tasks',
      node: t('stack', { direction: 'row', gap: 'medium' }, {
        children: [
          t('text', { text: { $bind: 'title' }, grow: true }),
          t('status', { kind: 'activity', value: { $bind: 'activity' } }),
          t('time', { at: { $bind: 'at' }, style: 'clock', from: 'medium' }),
        ],
      }),
    },
    host: listHost,
  },
  card: {
    group: 'Layout',
    summary: 'One soft level for one real object, such as a draft or a file. Never a box in a box.',
    props: {},
    states: { normal: 'same', hover: 'same', focus: 'same', loading: 'skeleton', long: 'same' },
    controls: { tone: TONE },
    live: { prop: 'selected', event: 'press' },
    children: [t('text', { text: 'Release notes, draft 3', role: 'heading' }), body('Changed by the agent four minutes ago. Two paragraphs are new.'), caption('Press the card to select it')],
  },
  group: {
    group: 'Layout',
    summary: 'A named part of the surface. The heading groups the content, so no box is necessary.',
    props: { label: 'What changed', level: 3 },
    states: { normal: 'same', long: { label: LONG } },
    controls: { label: TEXT, level: { kind: 'choice', options: ['2', '3', '4'] } },
    children: [body('Uploads continue after a lost connection.'), body('A refused file shows its reason.')],
  },
  divider: {
    group: 'Layout',
    summary: 'A thin line, only where space alone does not separate enough.',
    props: {},
    states: { normal: 'same' },
    controls: {},
    around: (node) => t('stack', {}, { children: [body('Before the line'), node, body('After the line')] }),
  },

  // Text and content
  text: {
    group: 'Text and content',
    summary: 'Plain text in a role. A state never colours its words: the mark beside them does that.',
    props: { text: 'The upload continues where it stopped.', role: 'body', tone: 'normal' },
    states: { normal: 'same', loading: 'skeleton', long: { text: LONG } },
    controls: {
      text: TEXT,
      role: { kind: 'choice', options: ['body', 'title', 'heading', 'caption', 'number', 'mono'] },
      tone: { kind: 'choice', options: ['normal', 'muted'] },
      lines: { kind: 'number', min: 1, max: 5, optional: true },
    },
  },
  markdown: {
    group: 'Text and content',
    summary: 'Safe Markdown with no raw HTML. While it streams, only the last block changes.',
    props: {
      text: 'I found **two causes** for the lost uploads:\n\n1. The client forgot its place after a `408`.\n2. The server kept a part for only *ten minutes*.\n\n> Both have a test now.\n\nRead [the notes](https://example.com/notes) for the details.',
      streaming: false,
    },
    states: { normal: 'same', loading: { text: 'I found **two causes** for the lost', streaming: true }, long: { text: `${LONG}\n\n- ${LONG_URL}` } },
    controls: { text: { kind: 'text', multiline: true }, streaming: TOGGLE },
  },
  code: {
    group: 'Text and content',
    summary: 'Code, logs and diffs. A small sign marks a changed line, and the line keeps its normal colour.',
    props: { language: 'diff', copyable: true, wrap: false, text: ' async function resume(file) {\n-  return upload(file, 0);\n+  const place = await lastPart(file.id);\n+  return upload(file, place);\n }' },
    states: { normal: 'same', focus: 'same', long: { language: 'log', text: `GET ${LONG_URL} 200\nretry 1 of 8 after 250 ms` } },
    controls: { language: { kind: 'choice', options: ['diff', 'ts', 'log'] }, wrap: TOGGLE, copyable: TOGGLE, lines: { kind: 'number', min: 1, max: 6, optional: true } },
  },
  link: {
    group: 'Text and content',
    summary: 'An address that the host checks. A refused address stays readable, but nobody can press it.',
    props: { label: 'Read the release notes', href: 'https://example.com/notes' },
    states: { normal: 'same', hover: 'same', focus: 'same', error: { href: 'javascript:alert(1)' }, long: { label: LONG_URL } },
    controls: { label: TEXT, href: TEXT },
  },

  // Controls
  button: {
    group: 'Controls',
    summary: 'No border and a target of 44 px. A locked button says why it is locked.',
    props: { label: 'Send the reply', kind: 'primary', icon: 'send' },
    states: {
      normal: 'same',
      hover: 'same',
      focus: 'same',
      disabled: { locked: true, reason: 'Only the owner of this thread can send.' },
      loading: { busy: true, label: 'Sending' },
      long: { label: 'Send the reply to every person who follows this thread and to the two agents' },
    },
    controls: {
      label: TEXT,
      kind: { kind: 'choice', options: ['primary', 'normal', 'quiet', 'danger', 'row', 'pill'] },
      icon: { kind: 'choice', options: ['send', 'add', 'check', 'stop', 'undo', 'archive'], optional: true },
      iconOnly: TOGGLE,
      pressed: TOGGLE,
    },
    on: { press: { set: { '/local/pressedAt': { $event: '/time' } } } },
    around: (node, { label: _label, kind: _kind, ...rest }) =>
      t('stack', { gap: 'large' }, {
        children: [
          row(node),
          row(...(['primary', 'normal', 'quiet', 'danger', 'pill'] as const).map((kind) => t('button', { ...rest, kind, label: kind.charAt(0).toUpperCase() + kind.slice(1) }, node.on ? { on: node.on } : {}))),
        ],
      }),
  },
  field: {
    group: 'Controls',
    summary: 'One field for text, numbers, dates and search. It never asks for a secret.',
    props: { value: 'Upload queue', kind: 'text', placeholder: 'Name of the task' },
    name: 'Task name',
    states: {
      normal: 'same',
      hover: 'same',
      focus: 'same',
      disabled: { locked: true, reason: 'The agent works on this task now.' },
      error: { value: '', error: 'Give the task a name.' },
      empty: { value: '' },
      long: { value: LONG },
    },
    controls: {
      kind: { kind: 'choice', options: ['text', 'number', 'date', 'time', 'search', 'colour'] },
      placeholder: TEXT,
      multiline: TOGGLE,
    },
    live: { prop: 'value', event: 'change' },
  },
  toggle: {
    group: 'Controls',
    summary: 'On or off. The label is a part of the target.',
    props: { on: true, label: 'Tell me when the run ends', style: 'switch' },
    states: { normal: 'same', hover: 'same', focus: 'same', disabled: { locked: true, reason: 'Set by the owner of the project.' }, long: { label: LONG } },
    controls: { label: TEXT, style: { kind: 'choice', options: ['switch', 'check'] } },
    live: { prop: 'on', event: 'change' },
  },
  select: {
    group: 'Controls',
    summary: 'One choice or several, as a menu, a list, segments or cards.',
    props: {
      view: 'cards',
      value: ['queue'],
      options: [
        { id: 'queue', label: 'Queue it', description: 'The agent reads it after this reply.', icon: 'clock' },
        { id: 'steer', label: 'Steer the run', description: 'The agent reads it at its next step.', icon: 'merge' },
        { id: 'new', label: 'New thread', description: 'Another agent starts now.', icon: 'branch' },
      ],
    },
    name: 'When does the agent read it?',
    states: { normal: 'same', hover: 'same', focus: 'same', disabled: { locked: true, reason: 'The run ended.' }, empty: { options: [] }, long: { options: [{ id: 'queue', label: LONG }, { id: 'steer', label: 'Short' }] } },
    controls: { view: { kind: 'choice', options: ['menu', 'list', 'segments', 'cards'] }, multiple: TOGGLE },
    live: { prop: 'value', event: 'change' },
  },
  slider: {
    group: 'Controls',
    summary: 'A number in a range. It shows the value while it moves and sends it once at the end.',
    props: { value: 6, min: 1, max: 12, step: 1, unit: ' agents' },
    name: 'Parallel work',
    states: { normal: 'same', hover: 'same', focus: 'same', disabled: { locked: true, reason: 'The budget sets this number.' } },
    controls: { max: { kind: 'number', min: 2, max: 40 }, unit: TEXT },
    live: { prop: 'value', event: 'change' },
  },
  editable_text: {
    group: 'Controls',
    summary: 'Host-agnostic editable text and Markdown prompt editor with safe live preview, reset and submit.',
    props: {
      value: '# Upload rule\n\nFiles above 100 MB go up in **8 MB parts**.\n\n- Resume from the last arrived part.\n- Keep open uploads for `7 days`.',
      format: 'markdown',
      mode: 'edit',
      allowReset: true,
      submitLabel: 'Send back',
      cancelLabel: 'Cancel',
      placeholder: 'Write your draft here',
    },
    name: 'Editable draft',
    states: {
      normal: 'same',
      hover: 'same',
      focus: 'same',
      disabled: { locked: true, reason: 'The agent is applying the submitted version.' },
      empty: { value: '' },
      long: { value: `# Long draft\n\n${LONG}\n\n- ${LONG_URL}` },
    },
    controls: {
      format: { kind: 'choice', options: ['plain', 'markdown'] },
      mode: { kind: 'choice', options: ['edit', 'preview'] },
      allowReset: TOGGLE,
      readOnly: TOGGLE,
      submitLabel: TEXT,
      placeholder: TEXT,
    },
    live: { prop: 'value', event: 'change' },
    on: {
      modeChange: { set: { '/local/mode': { $event: '/value' } } },
      submit: { set: { '/local/submittedAt': { $event: '/time' } } },
    },
  },

  // Data and status
  badge: {
    group: 'Data and status',
    summary: 'A count or one word. Above its limit it shows the limit and a plus sign.',
    props: { value: 12, tone: 'info' },
    states: { normal: 'same', empty: { value: 0 }, long: { value: 1280, max: 999 } },
    controls: { tone: TONE },
    around: (node, props) => row(node, ...TONES.map((tone) => t('badge', { ...props, value: tone, tone }))),
  },
  status: {
    group: 'Data and status',
    summary: 'A mark and a word. The shape carries the state, so it stays clear with no colour.',
    props: { kind: 'activity', value: 'working' },
    states: { normal: 'same', error: { value: 'failed' }, long: { value: 'a_state_that_this_version_does_not_know' } },
    controls: { value: { kind: 'choice', options: Object.keys(STATUSES['activity'] ?? {}) }, attention: { kind: 'choice', options: ['unseen', 'input', 'failure'], optional: true }, label: TOGGLE },
    around: (node) =>
      t('stack', { gap: 'large' }, {
        children: [
          node,
          t('grid', { minWidth: 'small', gap: 'large' }, {
            children: Object.entries(STATUSES).map(([kind, words]) =>
              t('group', { label: kind.charAt(0).toUpperCase() + kind.slice(1), level: 4 }, { children: Object.keys(words).map((value) => t('status', { kind: kind as 'activity', value })) }),
            ),
          }),
        ],
      }),
  },
  avatar: {
    group: 'Data and status',
    summary: 'Round for a person, square for an agent. The shape comes from the login, never from the name.',
    props: { actor: { id: 'maya', kind: 'human', name: 'Maya Okafor' } },
    states: { normal: 'same' },
    controls: { activity: { kind: 'choice', options: ['working', 'waiting', 'done', 'failed'], optional: true } },
    around: (node, { activity }) =>
      row(
        node,
        ...(
          [
            { id: 'builder', kind: 'agent', name: 'Builder', onBehalfOf: 'Maya Okafor' },
            { id: 'reviewer', kind: 'agent', name: 'Reviewer' },
            { id: 'jonas', kind: 'human', name: 'Jonas Lind' },
            { id: 'host', kind: 'system', name: 'System' },
          ] as const
        ).map((actor) => t('avatar', activity === undefined ? { actor } : { actor, activity })),
      ),
  },
  progress: {
    group: 'Data and status',
    summary: 'Always counts, never a percentage alone. A failure has its own part of the bar.',
    props: { done: 34, total: 48, unit: 'files' },
    name: 'Files checked',
    states: { normal: 'same', error: { done: 34, failed: 5 }, empty: { done: 0 } },
    controls: { done: { kind: 'number', min: 0, max: 48 }, failed: { kind: 'number', min: 0, max: 14, optional: true }, limit: { kind: 'number', min: 1, max: 60, optional: true } },
    around: (node) =>
      t('stack', { gap: 'large' }, {
        children: [
          node,
          t('progress', { done: 148, total: 200, unit: 'thousand tokens', limit: 180, parts: [{ id: 'files', label: 'Files', value: 82 }, { id: 'chat', label: 'Conversation', value: 41 }, { id: 'tools', label: 'Tools', value: 25 }] }, { name: 'Context' }),
        ],
      }),
  },
  sparkline: {
    group: 'Data and status',
    summary: 'The direction of a value in one line of text. The last number is always readable.',
    props: { values: [12, 18, 15, 22, 31, 28, 35, 33, 41], tone: 'info', unit: ' ms' },
    name: 'Response time',
    states: { normal: 'same', loading: 'skeleton', empty: { values: [] } },
    controls: { tone: TONE },
  },
  table: {
    group: 'Data and status',
    summary: 'The headings stay, and on a narrow surface the first column stays too.',
    props: { columns: [{ id: 'step', label: 'Step', sortable: true }, { id: 'files', label: 'Files', align: 'end', sortable: true }, { id: 'time', label: 'Time', align: 'end' }] },
    name: 'Test runs',
    states: { normal: 'same', hover: 'same', focus: 'same', loading: 'skeleton', error: 'retry', empty: 'same', long: 'same' },
    controls: {},
    on: { sort: { type: 'runs.sort', target: 'runs', payload: { column: { $event: '/value/column' }, direction: { $event: '/value/direction' } } } },
    host: tableHost,
  },
  time: {
    group: 'Data and status',
    summary: 'A moment, a length, a running clock or a countdown. The platform formats each one.',
    props: { at: '2026-12-25T08:40:00Z', style: 'both' },
    states: { normal: 'same' },
    controls: { style: { kind: 'choice', options: ['clock', 'relative', 'both'] } },
    around: (node) =>
      t('grid', { minWidth: 'small', gap: 'large' }, {
        children: [
          t('group', { label: 'A moment', level: 4 }, { children: [node] }),
          t('group', { label: 'A length', level: 4 }, { children: [t('time', { ms: 272_000 })] }),
          t('group', { label: 'A running clock', level: 4 }, { children: [t('time', { since: new Date(Date.now() - 95_000).toISOString() })] }),
          t('group', { label: 'A countdown', level: 4 }, { children: [t('time', { until: new Date(Date.now() + 600_000).toISOString() })] }),
        ],
      }),
  },

  // Overlays and navigation
  tabs: {
    group: 'Overlays and navigation',
    summary: 'One child for each tab. The arrow keys move between the tabs.',
    props: { active: 'plan', items: [{ id: 'plan', label: 'Plan' }, { id: 'files', label: 'Files', count: 6 }, { id: 'checks', label: 'Checks', count: 3 }] },
    name: 'Run details',
    states: { normal: 'same', hover: 'same', focus: 'same', long: { items: [{ id: 'plan', label: LONG_URL }, { id: 'files', label: 'Files', count: 6 }, { id: 'checks', label: 'Checks', count: 3 }] } },
    controls: {},
    live: { prop: 'active', event: 'change' },
    children: [body('Three steps are done, and one waits for you.'), body('Six files changed in this run.'), body('Three checks ran, and all passed.')],
  },
  disclosure: {
    group: 'Overlays and navigation',
    summary: 'The first child is always visible. The rest shows when a person opens it.',
    props: { open: false, expandable: true },
    states: { normal: 'same', hover: 'same', focus: 'same' },
    controls: { expandable: TOGGLE },
    live: { prop: 'open', event: 'change' },
    children: [t('status', { kind: 'tool', value: 'succeeded', text: 'Ran 14 tools in 2 min 08 s' }), body('Read 9 files.'), body('Changed 3 files.'), body('Ran the upload tests twice.')],
  },
  overlay: {
    group: 'Overlays and navigation',
    summary: 'A menu, a dialog, a popover or a hint. A narrow surface shows a sheet. It opens only from a press.',
    props: { kind: 'dialog', open: false, size: 'normal' },
    name: 'Stop the run?',
    states: { normal: 'same', hover: 'same', focus: 'same' },
    controls: { kind: { kind: 'choice', options: ['menu', 'dialog', 'popover', 'hint'] }, size: { kind: 'choice', options: ['normal', 'wide', 'full'] } },
    live: { prop: 'open', event: 'close' },
    children: [
      t('button', { label: 'Stop the run' }, { on: { press: { set: { '/local/open': true } } } }),
      t('text', { text: 'Stop the run?', role: 'heading' }),
      body('The agent keeps its three finished steps. The step that runs now is lost.'),
      row(t('button', { label: 'Stop now', kind: 'danger' }, { on: { press: { set: { '/local/open': false } } } }), t('button', { label: 'Let it run', kind: 'quiet' }, { on: { press: { set: { '/local/open': false } } } })),
    ],
  },

  // Media
  image: {
    group: 'Media',
    summary: 'A picture from an asset id, never from an address of an agent. Marks point at parts of it.',
    props: {
      asset: 'asset:harbour',
      alt: 'Drawing of a harbour at dusk with two boats',
      ratio: 16 / 9,
      marks: [
        { id: 'boat', label: 'Move this boat to the left', place: { kind: 'region', shape: { kind: 'point', x: 0.3, y: 0.66 } } },
        { id: 'sky', label: 'Keep the sky', place: { kind: 'region', shape: { kind: 'box', x: 0.52, y: 0.08, w: 0.4, h: 0.34 } }, state: 'dashed' },
      ],
    },
    states: { normal: 'same', loading: 'skeleton', error: { asset: 'asset:gone' } },
    controls: { alt: TEXT, fit: { kind: 'choice', options: ['cover', 'contain'] } },
    on: { mark: { set: { '/local/mark': { $event: '/value' } } } },
  },
  icon: {
    group: 'Media',
    summary: `A closed list of ${Object.keys(ICON_PATHS).length} names, so each platform can draw all of them.`,
    props: { icon: 'agent', tone: 'info' },
    states: { normal: 'same' },
    controls: { icon: { kind: 'choice', options: Object.keys(ICON_PATHS) }, tone: TONE },
    around: (node) =>
      t('stack', { gap: 'large' }, {
        children: [
          node,
          t('grid', { minWidth: 'small', gap: 'small' }, { children: (Object.keys(ICON_PATHS) as IconV1[]).map((name) => row(t('icon', { icon: name }), caption(name))) }),
        ],
      }),
  },
  media: {
    group: 'Media',
    summary: 'Video or audio from an asset id, with captions and an optional part.',
    props: { kind: 'video', asset: 'asset:harbour-video', captions: 'asset:harbour-captions' },
    name: 'Harbour, four seconds',
    states: { normal: 'same', loading: 'skeleton', error: { asset: 'asset:gone' } },
    controls: {},
  },
};

export const specOf = (type: PrimitiveNameV1): Spec => ({ type, ...SPECS[type] }) as unknown as Spec;
export const ALL_SPECS: readonly Spec[] = GROUPS.flatMap((group) => PRIMITIVES.map(specOf).filter((spec) => spec.group === group));

// ---------------------------------------------------------------- from a spec to a document

export function readControl(control: Control, raw: string): unknown {
  switch (control.kind) {
    case 'toggle':
      return raw === 'true';
    case 'number': {
      const value = Number(raw);
      return raw === '' || !Number.isFinite(value) ? undefined : Math.min(control.max, Math.max(control.min, value));
    }
    case 'choice':
      return !control.options.includes(raw) ? undefined : /^\d+$/.test(raw) ? Number(raw) : raw;
    case 'text':
      return raw;
  }
}

export function propsOf(spec: Spec, state: StateName, changed: Readonly<Record<string, string>>): Record<string, unknown> {
  const patch = spec.states[state];
  const props: Record<string, unknown> = { ...spec.props, ...(typeof patch === 'object' ? patch : {}) };
  for (const [name, control] of Object.entries(spec.controls) as [string, Control][]) {
    const raw = changed[name];
    if (raw === undefined) continue;
    const value = readControl(control, raw);
    if (value === undefined) delete props[name];
    else props[name] = value;
  }
  return props;
}

export function exampleOf(spec: Spec, state: StateName, changed: Readonly<Record<string, string>> = {}): SurfaceDoc | 'skeleton' {
  const id = `primitive-${spec.type}`;
  const patch = spec.states[state];
  if (patch === 'skeleton') return 'skeleton';
  if (patch === 'retry') {
    return documentOf(id, t('stack', { gap: 'small', align: 'start' }, {
      children: [
        t('status', { kind: 'write', value: 'rejected', text: 'Not loaded' }),
        body('The host did not answer in ten seconds.'),
        t('button', { label: 'Try again', icon: 'refresh' }, { on: { press: { type: 'demo.retry' } } }),
      ],
    }));
  }
  const props = propsOf(spec, state, changed);
  const { live } = spec;
  const bound: Record<string, unknown> = { ...props };
  let on = spec.on;
  if (live) {
    const start = props[live.prop];
    bound[live.prop] = { $bind: `/local/${live.prop}`, else: start === undefined ? false : start };
    // A press of a card has no value of its own, so it turns the selection around. A close always gives false.
    const next = live.event === 'press' ? { $is: [{ $bind: `/local/${live.prop}`, else: false }, false] } : live.event === 'close' ? false : { $event: '/value' };
    on = { ...on, [live.event]: { set: { [`/local/${live.prop}`]: next } } };
  }
  if (spec.type === 'table') Object.assign(bound, { rows: { $bind: '/runs/rows' }, sort: { $bind: '/runs/sort' } });
  if (spec.type === 'image') bound['marks'] = (props['marks'] as { id: string }[]).map((mark) => ({ ...mark, selected: { $is: [{ $bind: '/local/mark' }, mark.id] } }));
  if (spec.type === 'link') on = {};
  const long = state === 'long' && Array.isArray(spec.children) ? [block(LONG), ...(spec.children as Tree[]).slice(1)] : spec.children;
  const node: Tree = {
    type: spec.type,
    props: bound as Bound<object>,
    ...(spec.name ? { name: spec.name } : {}),
    ...(on && Object.keys(on).length > 0 ? { on } : {}),
    ...(long ? { children: spec.type === 'tabs' || spec.type === 'card' ? (spec.children as Tree[]) : long } : {}),
  };
  const sources = spec.type === 'list' ? { tasks: { source: 'tasks' } } : spec.type === 'table' ? { runs: { source: 'runs' } } : undefined;
  return documentOf(id, spec.around ? spec.around(node, props as never) : node, sources);
}

export function hostOf(spec: Spec, state: StateName, retry: () => void): Host {
  if (spec.states[state] === 'retry') return { actions: ['demo.retry'], act: retry };
  return spec.host?.(state) ?? {};
}
