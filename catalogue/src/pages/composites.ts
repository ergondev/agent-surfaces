// The composite surfaces, each with live traffic to a demo host in this page.
import { emptyThread, type DeliveryEvent, type Thread } from '../delivery.js';
import { h } from '../dom.js';
import { FIRST, VERSION, item, type Ctx, type Page } from '../page.js';
import { p } from '../preview/draw.js';
import { Surfaces } from '../preview/live.js';
import { APPROVAL_LABELS, APPROVAL_STATES, Approval, Choice, TOOLS_DOC, Triage, traffic, type ApprovalState } from '../composites.js';
import { ThreadDemo, pane } from './messages.js';

const base = { group: 'Surfaces', version: VERSION, label: 'review', changes: FIRST } as const;

function triagePage(): Page {
  let ctx: Ctx | null = null;
  const make = (): Triage => new Triage(() => ctx?.redraw());
  let demo = make();
  return {
    ...base,
    path: 'surfaces/triage-list',
    title: 'Triage list',
    summary: 'Findings that a person and an agent work through together. A change goes in both directions, and a refused change comes back.',
    tools: () => [
      p('button', { label: 'Let the agent take a step', icon: 'agent', kind: 'primary' }, { key: 'agent', on: { press: () => demo.agentStep() } }),
      p('toggle', { on: demo.refuseNext, label: 'Refuse the next change' }, { key: 'refuse', on: { change: (value) => ((demo.refuseNext = value === true), ctx?.redraw()) } }),
      p('button', { label: 'Start again', icon: 'undo', kind: 'quiet' }, { key: 'again', on: { press: () => ((demo = make()), ctx?.redraw()) } }),
    ],
    stage(next) {
      ctx = next;
      return item(demo.draw());
    },
    below: () => traffic(demo.lines),
    close: () => void (ctx = null),
  };
}

function choicePage(): Page {
  let ctx: Ctx | null = null;
  const make = (): Choice => new Choice(() => ctx?.redraw());
  let demo = make();
  return {
    ...base,
    path: 'surfaces/choice',
    title: 'Choice',
    summary: 'The versions of several agents side by side, with the same facts in the same rows. One choice, or a request for a change.',
    tools: () => p('button', { label: 'Start again', icon: 'undo', kind: 'quiet' }, { key: 'again', on: { press: () => ((demo = make()), ctx?.redraw()) } }),
    stage(next) {
      ctx = next;
      return item(demo.draw());
    },
    below: () => traffic(demo.lines),
    close: () => void (ctx = null),
  };
}

const approvalState = (state: string): ApprovalState => (APPROVAL_STATES.includes(state as ApprovalState) ? (state as ApprovalState) : 'waiting');

function approvalPage(): Page {
  let ctx: Ctx | null = null,
    held = '';
  const demo = new Approval(() => ctx?.redraw());
  const surfaces = new Surfaces(() => ctx?.redraw());
  const load = (state: string): void => {
    held = state;
    demo.state = approvalState(state);
    demo.lines.length = 0;
    surfaces.reset('demo-approval');
  };
  return {
    ...base,
    path: 'surfaces/approval',
    title: 'Approval card',
    summary: 'One action, its exact effect and two answers. The words come from the host, never from the agent that asks.',
    states: APPROVAL_STATES.map((id) => ({ id: id === 'waiting' ? 'normal' : id, label: APPROVAL_LABELS[id] })),
    tools: () => p('button', { label: 'Ask again', icon: 'undo', kind: 'quiet' }, { key: 'again', on: { press: () => (load(held), ctx?.redraw()) } }),
    stage(next) {
      ctx = next;
      if (held !== next.view.state) load(next.view.state);
      return item(demo.draw(surfaces));
    },
    below: () => traffic(demo.lines),
    close: () => ((ctx = null), (held = '')),
  };
}

// ---------------------------------------------------------------- the transcript

/** A thread in the middle of its work: tools that ran, a question that waits, and a live reply below them. */
const START: Thread = {
  ...emptyThread(4),
  seq: 1,
  messages: { a: { id: 'a', text: 'Large files stop on a slow network. Find out why, and repair it.', way: 'queue', state: 'committed', seq: 1, turn: 4 } },
  rows: [
    { kind: 'user', id: 'row-a', message: 'a' },
    { kind: 'part', id: 'tools', part: 'tools' },
    { kind: 'reply', id: 'reply-found', turn: 4, live: false, text: 'I found the reason. After a lost connection, the client started each file **from the beginning**. It now asks the server for the last part that arrived.' },
    { kind: 'part', id: 'approval', part: 'approval' },
    { kind: 'reply', id: 'reply-live', turn: 4, live: true, text: 'While you decide, I test the repair on a slow network. ' },
  ],
};
const WAITING: readonly DeliveryEvent[] = [
  { type: 'send', id: 'b', text: 'Test it with a file above 2 GB too.', way: 'steer' },
  { type: 'accept', id: 'b' },
  { type: 'send', id: 'c', text: 'Then update the help page.', way: 'queue' },
  { type: 'accept', id: 'c' },
];

function transcriptPage(): Page {
  const surfaces = new Surfaces(() => demo.refresh()),
    approval = new Approval(() => demo.refresh());
  const demo = new ThreadDemo(
    () => {
      approval.state = 'waiting';
      approval.lines.length = 0;
      surfaces.reset('demo-tools');
      surfaces.reset('demo-approval');
      return { events: WAITING, start: START };
    },
    (id) => (id === 'approval' ? h('div', { class: 'as-card' }, approval.draw(surfaces)) : surfaces.draw(TOOLS_DOC)),
  );
  return {
    ...base,
    path: 'surfaces/thread',
    title: 'Thread transcript',
    summary: 'Messages, tool work, a question and the live reply in one column. Follow-ups show their delivery state while the agent works.',
    controls: { layout: { kind: 'choice', options: ['anchored', 'tray'] } },
    value: (_name, view) => (view.props['layout'] === 'tray' ? 'tray' : 'anchored'),
    tools: () => demo.tools(),
    stage: ({ view }) => {
      const layout = view.props['layout'] === 'tray' ? 'tray' : 'anchored';
      return h('div', { class: 'threads', 'data-k': layout }, h('div', { class: 'thread-column', 'data-tall': true }, pane(layout)));
    },
    after: (stage, ctx) => demo.after(stage, ctx),
    close: () => demo.close(),
  };
}

export const compositePages = (): readonly Page[] => [transcriptPage(), triagePage(), choicePage(), approvalPage()];
