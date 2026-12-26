// The agent UI, and the first page of the catalogue: the threads, one live conversation with every surface in it, the composer
// with the approval and the tray, and a page that several people see and change. Everything stands at its real size.
import { approvalDocument } from '../approval.js';
import { h } from '../dom.js';
import { FIRST, history, type Ctx, type Page } from '../page.js';
import { p } from '../preview/draw.js';
import type { View } from '../view.js';
import { Board, PRESENCES, THREADS, faces, hereNow, peopleIn, sidePanel, type PresenceName } from '../workspace.js';
import { MEASURE_CONTROL, ThreadDemo, measureOf, press } from './messages.js';

const PARTS = { threads: 'Threads', feed: 'Thread', page: 'Help page' } as const;
type PartName = keyof typeof PARTS;

const presenceOf = (view: View): PresenceName => (Object.hasOwn(PRESENCES, view.props['presence'] ?? '') ? (view.props['presence'] as PresenceName) : 'co-viewing');
const threadOf = (view: View): (typeof THREADS)[number] => THREADS.find((thread) => thread.id === view.props['thread']) ?? (THREADS[0] as (typeof THREADS)[number]);

const PRESENCE_CODE = `interface Presence {
  actor: ActorV1;
  /** Ids only, never a position on the screen. So each person can have another width. */
  target: { surface: string; key?: string };
  does: 'looks' | 'edits' | 'writes';
}

// A person who edits holds one block. All other blocks stay free for everybody else.
const free = (block: string, others: Presence[]) =>
  !others.some((other) => other.does === 'edits' && other.target.key === block);`;

export function workspacePage(): Page {
  let ctx: Ctx | null = null,
    board: Board | null = null,
    query = '',
    shown: PartName = 'feed',
    presence: PresenceName = 'co-viewing',
    thread = THREADS[0] as (typeof THREADS)[number],
    asks = true;
  /** The other people, the approval and the surfaces are in the first thread. */
  const main = (): boolean => thread.id === 'uploads';
  const demo: ThreadDemo = new ThreadDemo('workspace', (view) => threadOf(view).opening, {
    title: () => thread.title,
    key: (view) => threadOf(view).id,
    // The findings need an answer, so the thread opens there.
    start: () => (main() ? 'triage' : null),
    ask: () => (asks && main() ? demo.parts.ask() : null),
    side: () => (main() ? [hereNow(presence), faces(presence)] : null),
  });
  const set = (name: string, value: string): void => ctx?.go({ props: { ...ctx.view.props, [name]: value } });

  return {
    path: 'workspace',
    title: 'Workspace',
    area: 'live',
    group: 'Agent UI',
    summary: 'The complete agent UI at its real size. Every surface in the conversation works, so use it like the real one.',
    label: 'review',
    ...history({ '0.3.0': 'The first page of the catalogue. The findings, the choice, the draft and the numbers stand inside one live conversation.', '0.2.0': FIRST }),
    wants: 1180,
    rules: [
      'The thread is the main surface. The panels beside it are one quiet step away, with no line between them.',
      'Work happens in the conversation. Findings, a choice, a draft and an artefact stand in the feed, where the agent needs them.',
      'An approval stands in the composer pill, and a message for a later turn stands in the tray above it. Nothing covers the feed.',
      'Presence is a face, a soft ground and a name at the cursor. It never moves a row, and it never needs a box.',
      'A person who edits holds one block. Everybody else can change all the other ones at the same time.',
      'A small screen shows one part at a time, and each part keeps its state.',
    ],
    controls: { presence: { kind: 'choice', options: Object.keys(PRESENCES) }, thread: { kind: 'choice', options: THREADS.map(({ id }) => id) }, measure: MEASURE_CONTROL, approval: { kind: 'toggle' } },
    value: (name, view) => (name === 'presence' ? presenceOf(view) : name === 'thread' ? threadOf(view).id : name === 'measure' ? measureOf(view) : view.props['approval'] !== 'false'),
    tools: ({ view }) => [
      p('select', { view: 'segments', options: Object.entries(PRESENCES).map(([id, label]) => ({ id, label })), value: [presenceOf(view)] }, { key: 'presence', scope: 'workspace', name: 'Who is here', on: { change: (ids) => set('presence', (ids as string[])[0] ?? 'solo') } }),
      demo.clock(),
      press('again', 'Start again', () => (demo.restart(), board?.restart()), { icon: 'undo', kind: 'quiet' }),
    ],
    stage(next) {
      ctx = next;
      return h(
        'div',
        { class: 'workspace as-root', 'data-shown': shown, 'data-k': 'workspace' },
        h('div', { class: 'workspace-parts', 'data-k': 'parts' }, p('select', { view: 'segments', options: Object.entries(PARTS).map(([id, label]) => ({ id, label })), value: [shown] }, { key: 'parts', scope: 'workspace', on: { change: (ids) => ((shown = (ids as PartName[])[0] ?? 'feed'), next.redraw()) } })),
        sidePanel({
          chosen: threadOf(next.view).id,
          query,
          presence: presenceOf(next.view),
          waits: demo.parts.triage.count('decide'),
          pick: (id) => {
            shown = 'feed';
            set('thread', id);
          },
          search: (text) => {
            query = text;
            next.redraw();
          },
        }),
        demo.place(),
        h('section', { class: 'board', 'data-own': true, 'data-k': 'board', 'data-board': true, 'aria-label': 'Help page, shared' }),
      );
    },
    after(stage, next) {
      const { view } = next,
        now = presenceOf(view),
        chosen = threadOf(view),
        asking = view.props['approval'] !== 'false',
        news = now !== presence || chosen !== thread || asking !== asks;
      presence = now;
      thread = chosen;
      asks = asking;
      demo.after(stage, next);
      if (news) demo.refresh();
      const root = stage.querySelector<HTMLElement>('[data-board]');
      if (root && root !== board?.root) {
        board?.stop();
        board = new Board(root);
      }
      board?.show(presence);
    },
    below: ({ view }) => {
      const here = peopleIn(presenceOf(view));
      return [
        h('section', { class: 'doc' }, h('h2', null, 'Who is here'), h('p', null, here.length === 0 ? 'Only you. No face, no cursor and no empty place for them.' : `${here.map(({ actor, does, at }) => `${actor.name} ${does === 'edits' ? 'writes on the help page' : does === 'writes' ? 'writes a message in the thread' : at ? 'looks at the help page' : 'looks at the thread'}`).join('. ')}.`)),
        demo.parts.wire.draw(),
      ];
    },
    snippets: () => [
      { title: 'Presence', language: 'ts', text: PRESENCE_CODE },
      { title: 'The approval in the composer', language: 'json', text: JSON.stringify(approvalDocument, null, 2) },
    ],
    close: () => {
      demo.close();
      board?.stop();
      board = null;
      ctx = null;
      query = '';
      shown = 'feed';
    },
  };
}
