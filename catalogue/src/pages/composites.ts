// The composite surfaces, each with live traffic to a demo host in this page.
import type { ToneV1 } from '../../../src/contracts/index.js';
import { Choice, PLANS, TRIAGE_WORDS, Triage, traffic } from '../composites.js';
import { EDITABLE_STATES, Editable, editableDocument, isEditableState } from '../editable.js';
import { VERSION, FIRST, item, since, type Ctx, type Page } from '../page.js';
import { p } from '../preview/draw.js';
import { Surfaces } from '../preview/live.js';
import { press } from './messages.js';

const base = { group: 'Surfaces', version: VERSION, label: 'review' } as const;
const DIRECTIONS = since('Works in all five visual directions, with short rules and code to copy.');

function editablePage(): Page {
  let ctx: Ctx | null = null,
    held = '';
  const redraw = (): void => ctx?.redraw(),
    surfaces = new Surfaces(redraw),
    demo = new Editable(surfaces, redraw);
  const load = (state: string): void => {
    held = state;
    demo.load(isEditableState(state) ? state : 'normal');
  };
  return {
    ...base,
    path: 'surfaces/editable-text',
    title: 'Editable text',
    summary: 'An agent writes a draft, and a person changes it in place and sends it back. Nobody copies a text into the chat.',
    changes: FIRST,
    rules: [
      'The person sees the source and the result side by side. On a narrow surface they stand below each other.',
      'The first draft stays available. One press goes back to it, and "Changes" shows each line that is different.',
      'The preview never runs any HTML of the text, and it opens only addresses that the host allows.',
      'The answer carries the draft that it was made from, so the host can refuse an edit of an old one.',
    ],
    gaps: 'The contract type `editable_text` is not in the package yet. This surface shows how it works, made from the primitives of today.',
    states: Object.entries(EDITABLE_STATES).map(([id, label]) => ({ id, label })),
    tools: () => press('again', 'Start again', () => (load(held), redraw()), { icon: 'undo', kind: 'quiet' }),
    stage(next) {
      ctx = next;
      if (held !== next.view.state) load(next.view.state);
      return item(demo.draw());
    },
    below: () => traffic(demo.lines),
    snippets: () => [{ title: 'The surface document of the draft', language: 'json', text: JSON.stringify(editableDocument, null, 2) }],
    close: () => {
      demo.stop();
      ctx = null;
      held = '';
    },
  };
}

const TRIAGE_CODE = `import { createTriageListController } from '@ergondev/agent-surfaces/triage';

const list = createTriageListController({
  surfaceId: 'upload-review',
  items,
  // Each press goes to your host. The list shows it at once, and takes it back when the host refuses.
  adapter: { dispatch: (action) => host.send(action) },
  onStatusRejection: ({ itemId, message }) => show(itemId, message),
});

list.subscribe(draw);
list.toggleSelect('f2');
await list.setStatus('f2', 'fixed');
await list.actionNow();`;

function triagePage(): Page {
  let ctx: Ctx | null = null;
  const make = (): Triage => new Triage(() => ctx?.redraw());
  let demo = make();
  return {
    ...base,
    path: 'surfaces/triage-list',
    title: 'Triage list',
    summary: 'Findings that a person and an agent work through together. A change goes in both directions, and a refused change comes back.',
    changes: DIRECTIONS,
    rules: [
      'One row for one finding, with its state at the same place in each row.',
      'A change shows at once. When the host refuses it, the old state comes back with a reason.',
      `The states are a closed list: ${Object.values<readonly [string, ToneV1]>(TRIAGE_WORDS).map(([word]) => word.toLowerCase()).join(', ')}.`,
    ],
    tools: () => [
      p('button', { label: 'Let the agent take a step', icon: 'agent', kind: 'primary' }, { key: 'agent', on: { press: () => demo.agentStep() } }),
      p('toggle', { on: demo.refuseNext, label: 'Refuse the next change' }, { key: 'refuse', on: { change: (value) => ((demo.refuseNext = value === true), ctx?.redraw()) } }),
      press('again', 'Start again', () => ((demo = make()), ctx?.redraw()), { icon: 'undo', kind: 'quiet' }),
    ],
    stage(next) {
      ctx = next;
      return item(demo.draw());
    },
    below: () => traffic(demo.lines),
    snippets: () => [{ title: 'Use it from the package', language: 'ts', text: TRIAGE_CODE }],
    close: () => void (ctx = null),
  };
}

const CHOICE_CODE = `import { createChoiceController } from '@ergondev/agent-surfaces/choice';

const choice = createChoiceController({
  spec,
  host: { dispatch: (action) => host.send(action) },
  onStateChange: draw,
});

await choice.selectOption('server');
await choice.setNote('Start with the web client.');
await choice.commitSelection();`;

function choicePage(): Page {
  let ctx: Ctx | null = null;
  const make = (): Choice => new Choice(() => ctx?.redraw());
  let demo = make();
  return {
    ...base,
    path: 'surfaces/choice',
    title: 'Choice',
    summary: 'The versions of several agents side by side, with the same facts in the same rows. One choice, or a request for a change.',
    changes: DIRECTIONS,
    rules: [
      'Each fact stands in the same row for each version, so a person compares and does not search.',
      'A recommendation is a small mark. It never makes the choice for the person.',
      'A person can ask one agent for a change and leave the other versions as they are.',
    ],
    tools: () => press('again', 'Start again', () => ((demo = make()), ctx?.redraw()), { icon: 'undo', kind: 'quiet' }),
    stage(next) {
      ctx = next;
      return item(demo.draw());
    },
    below: () => traffic(demo.lines),
    snippets: () => [
      { title: 'Use it from the package', language: 'ts', text: CHOICE_CODE },
      { title: 'The specification of this choice', language: 'json', text: JSON.stringify(PLANS, null, 2) },
    ],
    close: () => void (ctx = null),
  };
}

export const compositePages = (): readonly Page[] => [editablePage(), triagePage(), choicePage()];
