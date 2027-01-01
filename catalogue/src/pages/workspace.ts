// The agent UI, and the first page of the catalogue: the threads, one live conversation with every surface in it, the composer
// with the approval and the tray, and a page that several people see and change. Everything stands at its real size.
import {
  SIDEBAR_INDICATOR_POSITIONS,
  SIDEBAR_INDICATOR_STACKS,
  SIDEBAR_INDICATOR_STYLES,
  normalizeSidebarIndicatorPosition,
  normalizeSidebarIndicatorStack,
  normalizeSidebarIndicatorStyle,
  type SidebarIndicatorPosition,
  type SidebarIndicatorStack,
  type SidebarIndicatorStyle,
} from '../../../src/web/sidebar-indicator.js';
import { approvalDocument } from '../approval.js';
import { PILL_PANELS, type PillPanel } from '../bottom-pill.js';
import { h } from '../dom.js';
import { FIRST, history, type Ctx, type Page } from '../page.js';
import { icon, p } from '../preview/draw.js';
import type { View } from '../view.js';
import { Board, PRESENCES, THREADS, ThreadList, faces, hereNow, noteOf, peopleIn, workspaceButton, type PresenceName } from '../workspace.js';
import { MEASURE_CONTROL, ThreadDemo, measureOf, press } from './messages.js';

type Pane = 'surface' | 'inspector';

const presenceOf = (view: View): PresenceName => (Object.hasOwn(PRESENCES, view.props['presence'] ?? '') ? (view.props['presence'] as PresenceName) : 'co-viewing');
const threadOf = (view: View): (typeof THREADS)[number] => THREADS.find((thread) => thread.id === view.props['thread']) ?? (THREADS[0] as (typeof THREADS)[number]);
const pillOf = (view: View): PillPanel => (PILL_PANELS.includes(view.props['pill'] as PillPanel) ? (view.props['pill'] as PillPanel) : 'collapsed');
const indicatorOf = (view: View): SidebarIndicatorPosition => normalizeSidebarIndicatorPosition(view.props['indicator']);
const countsOf = (view: View): boolean => view.props['counts'] === 'true';
const indicatorStyleOf = (view: View): SidebarIndicatorStyle => normalizeSidebarIndicatorStyle(view.props['style']);
const indicatorStackOf = (view: View): SidebarIndicatorStack => normalizeSidebarIndicatorStack(view.props['stack']);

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
    observed: HTMLElement | null = null,
    resize: ResizeObserver | null = null,
    compact = false,
    sidebar = true,
    overlay = false,
    pane: Pane | null = 'surface',
    focus: string | null = null,
    presence: PresenceName = 'co-viewing',
    thread = THREADS[0] as (typeof THREADS)[number],
    pillState: PillPanel = 'collapsed';
  /** The other people, the approval and the surfaces are in the first thread. */
  const main = (): boolean => thread.id === 'uploads';
  const demo: ThreadDemo = new ThreadDemo('workspace', (view) => threadOf(view).opening, {
    title: () => thread.title,
    key: (view) => threadOf(view).id,
    // The findings need an answer, so the thread opens there.
    start: () => (main() ? 'triage' : null),
    prepare: (parts, view) => {
      parts.pill.panel = pillOf(view);
    },
    ask: () => (main() ? demo.parts.ask() : null),
    approvalState: () => (main() ? demo.parts.approval.state : null),
    usePill: true,
  });
  const set = (name: string, value: string): void => ctx?.go({ props: { ...ctx.view.props, [name]: value } });
  const makeList = () => new ThreadList(() => ctx?.redraw(), (id) => {
    if (compact) sidebar = false;
    if (overlay) pane = null;
    if (id === 'new' || compact) focus = '[data-composer="main"] textarea';
    set('thread', id);
  });
  let list = makeList();
  function toggleSidebar(): void {
    sidebar = !sidebar;
    focus = sidebar ? '.side-search input' : '[aria-controls="workspace-threads"]';
    ctx?.redraw();
  }
  function toggle(next: Pane): void {
    pane = pane === next ? null : next;
    focus = pane ? '.workspace-close' : `[aria-controls="workspace-${next}"]`;
    ctx?.redraw();
  }
  // Measure the actual preview, including a user-resized canvas. Never scale a desktop split onto a phone.
  function measure(): void {
    const width = observed?.clientWidth;
    if (!width) return;
    const small = width < 700;
    if (small !== compact) sidebar = !small;
    const covers = (observed?.querySelector<HTMLElement>('.workspace-panel')?.clientWidth ?? 0) < 380 + 300;
    if (covers !== overlay) pane = covers ? null : 'surface';
    if (compact === small && overlay === covers) return;
    compact = small;
    overlay = covers;
    ctx?.redraw();
  }

  return {
    path: 'workspace',
    title: 'Workspace',
    area: 'live',
    group: 'Agent UI',
    summary: 'The complete agent UI at its real size. Every surface in the conversation works, so use it like the real one.',
    label: 'review',
    ...history({
      '0.5.0': 'Needs you and Approvals open as lists. The own answer has the full composer, each selected answer can take a note, and each state has its own sign.',
      '0.4.0': 'De-boxed breakout surfaces with hairline dividers, icon-left queued rows on a distinct surface tone, and unified bottom pill for running status, approvals, questions, and voice.',
      '0.3.0': 'The first page of the catalogue. The findings, the choice, the draft and the numbers stand inside one live conversation.',
      '0.2.0': FIRST,
    }),
    wants: 1180,
    rules: [
      'The thread is the main surface. Panels beside it sit on a distinct tonal step with a hairline divider, so adjacent surfaces never blend.',
      'Breakout surfaces use crisp hairline dividers and typography rather than heavy padded card boxes.',
      'Approvals, ask_user questions, running status, and voice live in the unified bottom pill integrated with the composer.',
      'Every tab of the pill opens as a list, also with one thing in it. A person chooses what to open.',
      'A question mark is a question, a warning sign waits for something, and a turning ring is work that goes on now.',
      'Queued messages appear above the composer on a distinct tonal surface as clean rows with a left queued icon and no heavy wrapper box.',
      'Presence is a face, a soft ground and a name at the cursor. It never moves a row, and it never needs a box.',
      'A small screen shows one part at a time, and each part keeps its state.',
      'Sidebar status indicators support right (default) and left placement via data-as-sidebar-indicator, collapsing the left slot when empty so text shifts cleanly left.',
      'Numeric count badges toggle independently via data-as-sidebar-counts (hide by default, or show) so all four position and count combinations work.',
      'Indicator glyph style (icons by default, or dots) and stacking mode (stagger by default, or single) toggle independently via data-as-sidebar-indicator-style and data-as-sidebar-indicator-stack.',
      'Projects renders as a quiet non-interactive section label with no hover or chevron; each project row displays a distinct app icon that swaps to a chevron on hover/focus.',
    ],
    controls: {
      indicator: { kind: 'choice', options: [...SIDEBAR_INDICATOR_POSITIONS] },
      style: { kind: 'choice', options: [...SIDEBAR_INDICATOR_STYLES] },
      stack: { kind: 'choice', options: [...SIDEBAR_INDICATOR_STACKS] },
      counts: { kind: 'toggle' },
      pill: { kind: 'choice', options: [...PILL_PANELS] },
      presence: { kind: 'choice', options: Object.keys(PRESENCES) },
      thread: { kind: 'choice', options: THREADS.map(({ id }) => id) },
      measure: MEASURE_CONTROL,
    },
    value: (name, view) =>
      name === 'indicator'
        ? indicatorOf(view)
        : name === 'style'
          ? indicatorStyleOf(view)
          : name === 'stack'
            ? indicatorStackOf(view)
            : name === 'counts'
              ? countsOf(view)
              : name === 'pill'
                ? demo.parts.pill.panel
                : name === 'presence'
                  ? presenceOf(view)
                  : name === 'thread'
                    ? threadOf(view).id
                    : measureOf(view),
    tools: ({ view }) => [
      p('select', { view: 'segments', options: Object.entries(PRESENCES).map(([id, label]) => ({ id, label })), value: [presenceOf(view)] }, { key: 'presence', scope: 'workspace', name: 'Who is here', on: { change: (ids) => set('presence', (ids as string[])[0] ?? 'solo') } }),
      demo.clock(),
      press('again', 'Start again', () => (demo.restart(), board?.restart()), { icon: 'undo', kind: 'quiet' }),
    ],
    stage(next) {
      ctx = next;
      const chosen = threadOf(next.view);
      const waits = demo.parts.triage.count('decide');
      const here = presenceOf(next.view);
      const covered = overlay && pane !== null;
      return h(
        'div',
        { class: 'workspace as-root', 'data-k': 'workspace', 'data-compact': compact, 'data-sidebar': sidebar,
          onkeydown: (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            if (compact && sidebar) toggleSidebar();
            else if (pane && (covered || (event.target as Element).closest('.workspace-drawer'))) toggle(pane);
            else return;
            event.preventDefault();
          },
        },
        sidebar
          ? list.draw(
              chosen.id,
              waits,
              toggleSidebar,
              indicatorOf(next.view),
              countsOf(next.view),
              indicatorStyleOf(next.view),
              indicatorStackOf(next.view),
            )
          : null,
        h('section', {
          class: 'workspace-panel', 'data-k': 'panel', 'aria-label': 'Thread panel',
          'data-pane': pane, 'data-overlay': overlay, inert: compact && sidebar,
        },
          h('div', { class: 'workspace-conversation', inert: covered },
            h('header', { class: 'workspace-head' },
              !sidebar ? workspaceButton('Show threads', 'table', toggleSidebar, { 'aria-controls': 'workspace-threads' }) : null,
              h('nav', { class: 'workspace-crumbs', 'aria-label': 'Breadcrumbs' },
                h('span', null, '# uploads'), h('span', { 'aria-hidden': 'true' }, '/'),
                h('strong', { 'aria-current': 'page', title: chosen.title }, chosen.title),
              ),
              h('span', { class: 'workspace-environment' }, list.environment),
              h('div', { class: 'workspace-actions' },
                workspaceButton('Surface pane', 'document', () => toggle('surface'), { 'aria-controls': 'workspace-surface', 'aria-expanded': pane === 'surface' }),
                workspaceButton('Thread inspector', 'info', () => toggle('inspector'), { 'aria-controls': 'workspace-inspector', 'aria-expanded': pane === 'inspector' }),
              ),
            ),
            demo.place(),
          ),
          h('aside', { class: 'workspace-drawer', inert: !pane, 'aria-label': 'Thread details' },
            h('div', { id: 'workspace-surface', hidden: pane === 'inspector' },
              h('section', { class: 'board', 'data-own': true, 'data-k': 'board', 'data-board': true, 'aria-label': 'Help page, shared' }),
            ),
            h('section', { id: 'workspace-inspector', hidden: pane !== 'inspector' },
              h('header', { class: 'board-head' }, icon('info'), h('strong', null, 'Thread inspector')),
              h('dl', { class: 'workspace-details' },
                h('dt', null, 'Thread'), h('dd', null, chosen.title),
                h('dt', null, 'Status'), h('dd', null, noteOf(chosen, waits)),
                h('dt', null, 'Environment'), h('dd', null, list.environment),
                h('dt', null, 'Shared help page'), h('dd', null, here === 'solo' ? 'Only you' : [faces(here), hereNow(here)]),
              ),
            ),
            workspaceButton('Close pane', 'close', () => pane && toggle(pane), { class: 'workspace-button workspace-close' }),
          ),
        ),
      );
    },
    after(stage, next) {
      if (stage !== observed) {
        resize?.disconnect();
        observed = stage;
        resize = new ResizeObserver(measure);
        resize.observe(stage);
        const panel = stage.querySelector('.workspace-panel');
        if (panel) resize.observe(panel);
      }
      const { view } = next,
        now = presenceOf(view),
        chosen = threadOf(view),
        nextPill = pillOf(view),
        news = now !== presence || chosen !== thread || nextPill !== pillState;
      presence = now;
      thread = chosen;
      demo.after(stage, next);
      if (nextPill !== pillState) {
        pillState = nextPill;
        demo.parts.pill.panel = nextPill;
      }
      if (news) demo.refresh();
      const root = stage.querySelector<HTMLElement>('[data-board]');
      if (root && root !== board?.root) {
        board?.stop();
        board = new Board(root);
      }
      board?.show(presence);
      if (focus) {
        stage.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
        focus = null;
      }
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
      resize?.disconnect();
      observed = null;
      list = makeList();
      compact = overlay = false;
      sidebar = true;
      pane = 'surface';
      focus = null;
    },
  };
}
