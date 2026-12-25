// The complete workspace: every new part of the system together, at its real size.
import { Approval, approvalDocument } from '../approval.js';
import { Results, traffic } from '../composites.js';
import { h } from '../dom.js';
import { FIRST, VERSION, type Ctx, type Page } from '../page.js';
import { p } from '../preview/draw.js';
import { Surfaces } from '../preview/live.js';
import type { View } from '../view.js';
import { Board, PRESENCES, THREADS, faces, footOf, peopleIn, sidePanel, type PresenceName } from '../workspace.js';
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
  const refresh = (): void => demo.refresh(),
    surfaces = new Surfaces(refresh),
    approval = new Approval(refresh),
    results = new Results('workspace-results', refresh);
  const demo: ThreadDemo = new ThreadDemo(
    'workspace',
    (view) => {
      approval.state = 'pending';
      approval.lines.length = 0;
      surfaces.reset('demo-approval');
      return threadOf(view).opening;
    },
    {
      title: () => thread.title,
      key: (view) => threadOf(view).id,
      part: () => ({ wide: true, el: results.draw() }),
      ask: () => (asks && thread.id === 'uploads' ? approval.draw(surfaces) : null),
      side: () => (thread.id === 'uploads' ? faces(presence) : null),
      foot: () => (thread.id === 'uploads' ? footOf(presence) : null),
    },
  );
  const set = (name: string, value: string): void => ctx?.go({ props: { ...ctx.view.props, [name]: value } });

  return {
    path: 'workspace',
    title: 'Workspace',
    group: 'Workspace',
    summary: 'The threads, the feed and a shared page at their real size, with an agent, a question and other people.',
    version: VERSION,
    label: 'review',
    changes: FIRST,
    wants: 1180,
    rules: [
      'The thread is the main surface. The panels beside it are one quiet step away, with no line between them.',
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
        asking = view.props['approval'] !== 'false';
      const news = now !== presence || chosen !== thread || asking !== asks;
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
        traffic(approval.lines),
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
