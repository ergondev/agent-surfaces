// The surfaces that a person and an agent use together. Each one stands inside a live thread, with live traffic to a demo host
// in this page. The thread is the same one as in the workspace, so the way to use a surface is the same everywhere.
import { PLANS } from '../composites.js';
import { EDITABLE_STATES, editableDocument, isEditableState } from '../editable.js';
import { FIRST, history, type Ctx, type Page } from '../page.js';
import { p } from '../preview/draw.js';
import { choiceStory, draftStory, triageStory } from '../story.js';
import { FINDINGS, TRIAGE_STATES, TRIAGE_WORDS, isTriageState } from '../triage.js';
import { ThreadDemo, press } from './messages.js';

const base = { area: 'live', group: 'Surfaces in the thread', label: 'review' } as const;
const DIRECTIONS = 'Works in all five visual directions, with short rules and code to copy.';
const statesOf = (names: Readonly<Record<string, string>>): NonNullable<Page['states']> => Object.entries(names).map(([id, label]) => ({ id, label }));

// ---------------------------------------------------------------- the findings

const TRIAGE_CODE = `import { createTriageListController } from '@ergondev/agent-surfaces/triage';

const list = createTriageListController({
  surfaceId: 'upload-review',
  items,
  // Each press goes to your host. The list shows it at once, and takes it back when the host refuses.
  adapter: { dispatch: (action) => host.send(action) },
  onStatusRejection: ({ itemId, message }) => show(itemId, message),
});

// Draw only the row of the feed that holds the list. The live reply around it goes on.
list.subscribe(() => drawPart('triage'));

// Select, defer and approve, with a button or with the keys X, D and A.
list.toggleSelect('words');
await list.setStatus('words', 'deferred');
await list.actionNow(['address', 'empty']);

// The text goes into the composer, and the person can change it before it goes.
await list.discuss('address', 'draft');`;

function triagePage(): Page {
  let ctx: Ctx | null = null;
  const demo: ThreadDemo = new ThreadDemo('triage', () => triageStory, {
    title: () => 'Review of the upload code',
    start: () => 'triage',
    usePill: true,
    prepare: ({ triage }, { state }) => triage.load(isTriageState(state) ? state : 'normal'),
  });
  return {
    ...base,
    path: 'surfaces/triage-list',
    title: 'Triage in transcript',
    summary: 'The findings of the agent stand in the conversation. A person filters, selects, approves and defers them there.',
    ...history({
      '0.3.0': 'The list stands inside a live thread. New: a filter, one action for several findings, Approve and Defer in each row, and keys.',
      '0.2.0': DIRECTIONS,
      '0.1.0': FIRST,
    }),
    rules: [
      'The list stands in the conversation, where the agent found the things. It is not a page of its own.',
      'One row for one finding. Its state, Approve and Defer stand at the same place in each row.',
      'A row has the same height in each state. A filter keeps its rows until the next choice, so nothing goes away under the pointer.',
      'A change shows at once. When the host refuses it, the old state comes back, with the reason in the head of the list.',
      'Arrow keys go from row to row. X selects, A approves and D defers. Each key has a button too.',
      `The states are a closed list: ${Object.values(TRIAGE_WORDS).map(([word]) => word.toLowerCase()).join(', ')}.`,
    ],
    states: statesOf(TRIAGE_STATES),
    controls: { groups: { kind: 'toggle' } },
    value: (_name, view) => view.props['groups'] === 'true',
    tools: () => [
      demo.clock(),
      press('agent', 'Agent step', () => demo.parts.triage.agentStep(), { icon: 'agent' }),
      p('toggle', { on: demo.parts.triage.refuseNext, label: 'Refuse the next change' }, { key: 'refuse', on: { change: (value) => ((demo.parts.triage.refuseNext = value === true), ctx?.redraw()) } }),
      demo.again(),
    ],
    stage: () => demo.place(),
    after(stage, next) {
      ctx = next;
      demo.after(stage, next);
      const grouped = next.view.props['groups'] === 'true';
      if (grouped === demo.parts.triage.grouped) return;
      demo.parts.triage.grouped = grouped;
      demo.refresh('triage');
    },
    below: () => demo.parts.wire.draw(),
    snippets: () => [
      { title: 'Use it from the package', language: 'ts', text: TRIAGE_CODE },
      { title: 'The findings of this list', language: 'json', text: JSON.stringify(FINDINGS, null, 2) },
    ],
    close: () => {
      demo.close();
      ctx = null;
    },
  };
}

// ---------------------------------------------------------------- the choice

const CHOICE_CODE = `import { createChoiceController } from '@ergondev/agent-surfaces/choice';

const choice = createChoiceController({
  spec,
  host: { dispatch: (action) => host.send(action) },
  onStateChange: () => drawPart('choice'),
});

await choice.selectOption('server');
// A note on one selected answer. It works the same with several answers.
await choice.setOptionNote('server', 'Keep the place for seven days.');
await choice.setNote('Start with the web client.');
await choice.commitSelection();`;

function choicePage(): Page {
  const demo: ThreadDemo = new ThreadDemo('choice', () => choiceStory, {
    title: () => 'Large files stop on a slow network',
    start: () => 'choice',
    usePill: true,
    prepare: ({ choice }, { state }) => choice.load(state === 'multiple' ? 'multiple' : 'single'),
  });
  return {
    ...base,
    path: 'surfaces/choice',
    title: 'Choice UI',
    summary: 'The versions of several agents, side by side in the conversation, with the same facts in the same rows.',
    ...history({ '0.5.0': 'Each selected answer can take a note of its own, with one answer and with several ones.', '0.3.0': 'The choice stands inside a live thread.', '0.2.0': DIRECTIONS, '0.1.0': FIRST }),
    rules: [
      'Each fact stands in the same row for each version, so a person compares and does not search.',
      'A recommendation is a small mark. It never makes the choice for the person.',
      'Each selected answer has a small Note button. A note never changes what is selected, and only a selected answer sends it.',
      'A person can ask one agent for a change and leave the other versions as they are. The request opens where its button was, so nothing moves.',
      'A narrow thread puts the versions below each other, with the same facts in one row.',
    ],
    states: statesOf({ normal: 'One answer', multiple: 'Several answers' }),
    tools: () => [demo.clock(), demo.again()],
    stage: () => demo.place(),
    after: (stage, ctx) => demo.after(stage, ctx),
    below: () => demo.parts.wire.draw(),
    snippets: () => [
      { title: 'Use it from the package', language: 'ts', text: CHOICE_CODE },
      { title: 'The specification of this choice', language: 'json', text: JSON.stringify(PLANS, null, 2) },
    ],
    close: () => demo.close(),
  };
}

// ---------------------------------------------------------------- the draft

function draftPage(): Page {
  const demo: ThreadDemo = new ThreadDemo('draft', ({ state }) => draftStory(state === 'plain'), {
    title: () => 'Rule for large uploads',
    start: () => 'draft',
    usePill: true,
    prepare: ({ draft }, { state }) => draft.load(isEditableState(state) ? state : 'markdown_edit'),
  });
  return {
    ...base,
    path: 'surfaces/editable-text',
    title: 'Editable text & Markdown',
    summary: 'An agent writes a draft into the conversation using the `editable_text` contract, and a person edits, previews and sends it back in place.',
    ...history({
      '0.4.0': 'Backed by the `editable_text` primitive contract with live `plain`, `markdown_edit`, `markdown_preview`, `dirty` and `submitted` states, de-boxed into the feed.',
      '0.3.0': 'The draft stands inside a live thread, and it keeps its text and its focus while the agent writes on.',
      '0.2.0': FIRST,
    }),
    rules: [
      'The person sees the source and the result side by side. On a narrow surface they stand below each other.',
      'The draft has one height in each view. A longer text scrolls in its own pane, so nothing in the thread moves while a person writes.',
      'The first draft stays available. One press goes back to it, and "Changes" shows each line that is different, also after the text went back.',
      'The preview never runs any HTML of the text, and it opens only addresses that the host allows.',
      'The answer carries the draft that it was made from, so the host can refuse an edit of an old one.',
    ],
    states: statesOf(EDITABLE_STATES),
    tools: () => [demo.clock(), demo.again()],
    stage: () => demo.place(),
    after: (stage, ctx) => demo.after(stage, ctx),
    below: () => demo.parts.wire.draw(),
    snippets: () => [
      { title: 'The editable_text primitive document', language: 'json', text: JSON.stringify(editableDocument, null, 2) },
    ],
    close: () => demo.close(),
  };
}

export const compositePages = (): readonly Page[] => [triagePage(), choicePage(), draftPage()];
