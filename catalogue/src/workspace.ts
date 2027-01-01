// The complete workspace: the threads on the left, the feed in the middle, and a page on the right that several people see and change.
import type { ActorV1 } from '../../src/contracts/index.js';
import {
  SIDEBAR_COUNTS_ATTR,
  SIDEBAR_INDICATOR_ATTR,
  SIDEBAR_INDICATOR_STACK_ATTR,
  SIDEBAR_INDICATOR_STYLE_ATTR,
  normalizeSidebarIndicatorPosition,
  normalizeSidebarIndicatorStack,
  normalizeSidebarIndicatorStyle,
  type SidebarIndicatorPosition,
  type SidebarIndicatorStack,
  type SidebarIndicatorStyle,
} from '../../src/web/sidebar-indicator.js';
import type { DeliveryEvent } from './delivery.js';
import { h, render, s, type Child } from './dom.js';
import { avatar, icon, mark, p, participant } from './preview/draw.js';
import { mainStory } from './story.js';

// ---------------------------------------------------------------- the people

export const PRESENCES = { solo: 'Solo', 'co-viewing': 'Co-viewing', editing: 'Editing' } as const;
export type PresenceName = keyof typeof PRESENCES;

const MIRA: ActorV1 = { id: 'mira', kind: 'human', name: 'Mira Holm' };
const JONAS: ActorV1 = { id: 'jonas', kind: 'human', name: 'Jonas Berg' };

export interface Person {
  readonly actor: ActorV1;
  readonly does: 'looks' | 'edits' | 'writes';
  /** The block of the page where this person is. Null: this person is in the thread. */
  readonly at: string | null;
}

/** Who else is here. A person who edits holds one block, and everybody else can change all the other ones. */
export function peopleIn(presence: PresenceName): readonly Person[] {
  switch (presence) {
    case 'solo':
      return [];
    case 'co-viewing':
      return [{ actor: MIRA, does: 'looks', at: 'limit' }, { actor: JONAS, does: 'looks', at: 'intro' }];
    case 'editing':
      return [{ actor: MIRA, does: 'edits', at: 'later' }, { actor: JONAS, does: 'writes', at: null }];
  }
}

const first = ({ name }: ActorV1): string => name.split(' ')[0] ?? name;

export const faces = (presence: PresenceName): Child => peopleIn(presence).map(({ actor }) => avatar(actor));

/** What the other people do now, in a few words beside their faces. */
export function hereNow(presence: PresenceName): Child {
  if (presence === 'solo') return null;
  const writes = presence === 'editing';
  return h(
    'span',
    { class: 'here-now' },
    writes ? h('span', { class: 'typing', 'data-part': participant(JONAS.id), 'aria-hidden': 'true' }, h('i'), h('i'), h('i')) : mark('dot', 'success'),
    h('span', null, writes ? 'Jonas writes a message' : 'Mira and Jonas are here'),
  );
}

// ---------------------------------------------------------------- the left panel

const TOP_GROUPS = {
  Priority: 'star',
  Projects: 'folder',
} as const;

const BOTTOM_GROUPS = {
  Snoozed: 'clock',
  Settled: 'archive',
} as const;

const GROUPS = {
  ...TOP_GROUPS,
  ...BOTTOM_GROUPS,
} as const;

type Group = keyof typeof GROUPS;

export type AttentionKind = 'ready-for-test' | 'adr-review' | 'question' | 'approval';

const ATTENTION_META: Readonly<Record<AttentionKind, { readonly label: string; readonly path: string }>> = {
  'ready-for-test': {
    label: 'Ready for test',
    path: 'M6 2h4M7 2v3.8L3.6 12.2a1 1 0 0 0 .9 1.5h7a1 1 0 0 0 .9-1.5L9 5.8V2M5.5 10.2h5',
  },
  'adr-review': {
    label: 'ADR / plan review',
    path: 'M3.5 2h6l3 3v9h-9zM9.5 2v3h3M5.8 8h4.4M5.8 10.8h4.4',
  },
  question: {
    label: 'Question prompt',
    path: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM6.3 6.3a1.75 1.75 0 0 1 3.4.6c0 1.2-1.7 1.4-1.7 2.4M8 11.4h.01',
  },
  approval: {
    label: 'Approval needed',
    path: 'M8 2l5.2 2.1v4.2c0 3-2.3 4.8-5.2 5.7-2.9-.9-5.2-2.7-5.2-5.7V4.1z',
  },
};

export const attentionIcon = (kind: AttentionKind): HTMLElement => {
  const meta = ATTENTION_META[kind];
  return h(
    'span',
    {
      class: 'as-sb-attn-icon',
      'data-attn': kind,
      title: meta.label,
      'aria-label': meta.label,
      role: 'img',
    },
    s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('path', { d: meta.path })),
  );
};

const ATTENTION_PRIORITY: Readonly<Record<AttentionKind, number>> = {
  approval: 0,
  question: 1,
  'ready-for-test': 2,
  'adr-review': 3,
};

/** Sort attention kinds highest-priority first so `single` stack mode shows the most urgent badge. */
export const sortAttentionKinds = (items: readonly AttentionKind[]): AttentionKind[] =>
  [...items].sort((a, b) => ATTENTION_PRIORITY[a] - ATTENTION_PRIORITY[b]);

export const attentionStack = (items: readonly AttentionKind[]): HTMLElement => {
  const ordered = sortAttentionKinds(items);
  const label = ordered.map((kind) => ATTENTION_META[kind].label).join(', ');
  return h(
    'span',
    {
      class: 'as-sb-attn-stack',
      'data-attn-count': String(ordered.length),
      title: label,
      'aria-label': label,
    },
    ordered.map(attentionIcon),
  );
};

const STATE_MARK = {
  working: () => mark('ring', 'progress'),
  waiting: () => mark('question', 'info'),
  warning: () => mark('warning', 'warning'),
  done: () => mark('check', 'success'),
  idle: () => mark('hollow', 'neutral'),
} as const;

export interface ProjectInfo {
  readonly id: string;
  readonly name: string;
  readonly badgeBg: string;
  readonly badgeFg: string;
  readonly svgPath: string;
}

export const PROJECTS: readonly ProjectInfo[] = [
  {
    id: 'api-gateway',
    name: 'api-gateway',
    badgeBg: '#2563eb',
    badgeFg: '#eff6ff',
    svgPath: 'M3 4.5h10v3H3zM3 8.5h10v3H3zM5.2 6h.01M5.2 10h.01M7.5 6h3.2M7.5 10h3.2',
  },
  {
    id: 'web-app',
    name: 'web-app',
    badgeBg: '#0d9488',
    badgeFg: '#f0fdfa',
    svgPath: 'M3 4h10v8H3zM3 6.5h10M5 5.25h.01M6.8 5.25h.01',
  },
  {
    id: 'docs-site',
    name: 'docs-site',
    badgeBg: '#7c3aed',
    badgeFg: '#f5f3ff',
    svgPath: 'M3.5 3.5H7a1 1 0 0 1 1 1v8a1 1 0 0 0-1-1H3.5zM12.5 3.5H9a1 1 0 0 0-1 1v8a1 1 0 0 1 1-1h3.5z',
  },
];

export const projectAppIcon = (project: ProjectInfo): HTMLElement =>
  h(
    'span',
    {
      class: 'side-project-icon',
      'data-project-icon': project.id,
      style: { '--project-badge-bg': project.badgeBg, '--project-badge-fg': project.badgeFg },
      'aria-hidden': 'true',
    },
    s(
      'svg',
      { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
      s('path', { d: project.svgPath }),
    ),
  );

export interface ThreadInfo {
  readonly id: string;
  readonly title: string;
  readonly group: Group | null;
  readonly project?: string;
  readonly state: keyof typeof STATE_MARK;
  readonly attention?: readonly AttentionKind[];
  readonly note: string;
  readonly opening: readonly DeliveryEvent[];
}

const talk = (ask: string, answer: string): readonly DeliveryEvent[] => [
  { type: 'place', id: 't0', text: ask, state: 'committed' }, { type: 'say', text: answer },
];

export const THREADS: readonly ThreadInfo[] = [
  { id: 'uploads', title: 'Large files stop on a slow network', group: 'Priority', state: 'working', attention: ['question', 'ready-for-test'], note: 'Builder tests the repair', opening: mainStory() },
  { id: 'days', title: 'How long we keep an open upload', group: 'Priority', state: 'waiting', attention: ['approval', 'adr-review'], note: 'Waits for your answer', opening: talk('How long must the server keep an open upload?', 'Most people come back on the same day. The last one came back after five days.\n\nIs it correct that we keep an open upload for seven days?') },
  { id: 'inbox', title: 'Inbox', group: null, state: 'waiting', attention: ['question'], note: 'One question', opening: talk('What needs my attention?', 'The upload team needs a decision on how long to keep incomplete files. Shall I collect the retention figures?') },
  { id: 'retry', title: 'Retry limit on mobile', group: 'Priority', state: 'warning', attention: ['approval'], note: 'Test failed', opening: talk('Check the retry limit on a phone.', 'The client stopped after eight attempts. The server allows twelve. I will check the client settings.') },
  { id: 'rate-limit', title: 'Token bucket burst limit', group: 'Projects', project: 'api-gateway', state: 'working', attention: ['ready-for-test'], note: 'Running load check', opening: talk('Verify the token bucket burst limit.', 'Burst handling passed at 2x baseline. Running one more soak check before handoff.') },
  { id: 'words', title: 'Clear words for each error', group: 'Projects', project: 'web-app', state: 'done', note: 'Review complete', opening: talk('Find every error text that blames the person.', 'I found three of them. "Invalid file" is the worst one, because the server was only too slow.\n\n- "Invalid file" is now "The file did not arrive. Try again."\n- "Bad request" is now "We could not read this file."\n- "Denied" is now "Only an owner can do this."') },
  { id: 'docs', title: 'Help centre', group: 'Projects', project: 'docs-site', state: 'waiting', attention: ['adr-review'], note: 'Waiting for review', opening: talk('Is the help page ready?', 'The draft covers lost connections and the retry limit. Can you check the last paragraph?') },
  { id: 'numbers', title: 'Upload numbers for December', group: 'Snoozed', state: 'done', note: 'Report ready', opening: talk('How many uploads failed this month?', '412 of 18,300 uploads failed. 371 of them had a file above 100 MB, and the repair is for exactly this case.') },
  { id: 'empty', title: 'An upload with an empty file', group: 'Settled', state: 'done', note: 'Test passed', opening: talk('What happens with an empty file?', 'It now gives a clear reason and no retry. A test makes sure that it stays like this.') },
  { id: 'new', title: 'New thread', group: 'Projects', project: 'api-gateway', state: 'idle', note: 'Ready for a message', opening: [] },
];

export const noteOf = ({ id, note }: Pick<ThreadInfo, 'id' | 'note'>, waits: number): string => (id !== 'uploads' || waits === 0 ? note : waits === 1 ? '1 finding waits' : `${waits} findings wait`);

export const workspaceButton = (label: string, glyph: string, press: () => void, props: Record<string, unknown> = {}): HTMLElement =>
  h('button', { type: 'button', class: 'workspace-button', title: label, 'aria-label': label, onclick: press, ...props }, icon(glyph));

/** The catalogue replaces query parameters. Keep the thread arrows local to the workspace. */
export class ThreadList {
  private query = '';
  private attention = false;
  private readonly collapsed = new Set<Group>(['Snoozed', 'Settled']);
  private readonly searchCollapsed = new Set<Group>();
  private readonly collapsedProjects = new Set<string>();
  private readonly searchCollapsedProjects = new Set<string>();
  private visits: string[] = [];
  private at = -1;
  environment = 'local';

  constructor(private readonly redraw: () => void, private readonly pick: (id: string) => void) {}

  private get closed(): Set<Group> {
    return this.query.trim() ? this.searchCollapsed : this.collapsed;
  }

  private get closedProjects(): Set<string> {
    return this.query.trim() ? this.searchCollapsedProjects : this.collapsedProjects;
  }

  private toggle(group: Group): void {
    if (!this.closed.delete(group)) this.closed.add(group);
    this.redraw();
  }

  private toggleProject(projectId: string): void {
    if (!this.closedProjects.delete(projectId)) this.closedProjects.add(projectId);
    this.redraw();
  }

  private travel(delta: number): void {
    const id = this.visits[this.at + delta];
    if (id) {
      this.at += delta;
      this.pick(id);
    }
  }

  private leadSwap(lead: HTMLElement | string, expanded: boolean): HTMLElement {
    return h(
      'span',
      { class: 'side-lead-swap as-sb-lead-swap', 'aria-hidden': 'true' },
      h('span', { class: 'side-lead-icon as-sb-lead-icon' }, typeof lead === 'string' ? icon(lead) : lead),
      h('span', { class: 'side-lead-chevron as-sb-lead-chevron' }, icon(expanded ? 'chevron-down' : 'chevron-right')),
    );
  }

  draw(
    chosen: string,
    waits: number,
    close: () => void,
    indicator: SidebarIndicatorPosition = 'right',
    showCounts = false,
    indicatorStyle: SidebarIndicatorStyle = 'icons',
    indicatorStack: SidebarIndicatorStack = 'stagger',
  ): HTMLElement {
    const position = normalizeSidebarIndicatorPosition(indicator);
    const style = normalizeSidebarIndicatorStyle(indicatorStyle);
    const stack = normalizeSidebarIndicatorStack(indicatorStack);
    const right = position === 'right';
    const counts = showCounts ? 'show' : 'hide';
    if (this.visits[this.at] !== chosen) this.visits.splice(++this.at, Infinity, chosen);
    const query = this.query.trim().toLowerCase();
    const found = THREADS.filter(({ id, title, state, attention }) =>
      (id !== 'new' || this.visits.includes(id)) && title.toLowerCase().includes(query) &&
      (!this.attention || state === 'waiting' || state === 'warning' || (attention?.length ?? 0) > 0 || (id === 'uploads' && waits > 0)),
    );
    const renderIndicator = (thread: ThreadInfo): HTMLElement =>
      thread.attention && thread.attention.length > 0 ? attentionStack(thread.attention) : STATE_MARK[thread.state]();
    const row = (thread: ThreadInfo): HTMLElement => {
      const { id, title, group } = thread;
      const note = noteOf(thread, waits);
      const badge = id === 'uploads' && waits > 0 ? waits : null;
      const isInbox = group === null;
      const leadingIcon = isInbox ? icon('inbox') : null;
      return h('button', {
        class: 'side-row as-sb-row', type: 'button', 'data-k': id, 'aria-current': id === chosen ? 'true' : null,
        title: `${title} · ${note}`, onclick: () => this.pick(id),
      },
      h('span', { class: 'side-left as-sb-left-slot' },
        leadingIcon,
        !isInbox ? h('span', { class: 'side-ind-left as-sb-ind', 'aria-hidden': right ? 'true' : null }, renderIndicator(thread)) : null,
      ),
      h('span', { class: 'side-title' }, title),
      badge !== null ? h('span', { class: 'side-count as-sb-badge', 'aria-hidden': 'true' }, badge) : null,
      h('span', { class: 'side-ind-right as-sb-right-ind', 'aria-hidden': !isInbox && !right ? 'true' : null }, renderIndicator(thread)),
      h('span', { class: 'sr' }, note));
    };
    const renderGroup = (name: Group): HTMLElement | null => {
      const threads = found.filter((thread) => thread.group === name);
      if (!threads.length) return null;
      const expanded = name === 'Projects' ? true : !this.closed.has(name);
      const id = `threads-${name}`;
      const body = name === 'Projects'
        ? h('div', { class: 'side-list side-projects', id, hidden: !expanded },
            PROJECTS.map((project) => {
              const pThreads = threads.filter((thread) => thread.project === project.id);
              if (!pThreads.length) return null;
              const pExpanded = !this.closedProjects.has(project.id);
              const pid = `threads-project-${project.id}`;
              return h('div', { class: 'side-project', 'data-k': `project-${project.id}` },
                h('button', {
                  type: 'button',
                  class: 'side-project-row as-sb-toggle',
                  'aria-controls': pid,
                  'aria-expanded': pExpanded,
                  onclick: () => this.toggleProject(project.id),
                },
                this.leadSwap(projectAppIcon(project), pExpanded),
                h('span', { class: 'side-project-label' }, project.name),
                h('span', { class: 'side-count as-sb-badge' }, pThreads.length)),
                h('ul', { class: 'side-list side-project-threads', id: pid, hidden: !pExpanded },
                  pThreads.map((item) => h('li', { 'data-k': item.id }, row(item)))),
              );
            }),
          )
        : h('ul', { class: 'side-list', id, hidden: !expanded }, threads.map((item) => h('li', { 'data-k': item.id }, row(item))));
      if (name === 'Projects') {
        const headingId = 'side-projects-heading';
        return h('section', { 'data-k': name, 'aria-labelledby': headingId },
          h('h3', { class: 'side-section-title', id: headingId },
            h('span', { class: 'side-group-label' }, name)),
          body,
        );
      }
      return h('section', { 'data-k': name },
        h('button', {
          type: 'button',
          class: 'side-group as-sb-toggle',
          'aria-controls': id,
          'aria-expanded': expanded,
          onclick: () => this.toggle(name),
        },
        h('span', { class: 'side-group-label' }, name),
        h('span', { class: 'side-count as-sb-badge' }, threads.length),
        h('span', { class: 'side-group-chevron', 'aria-hidden': 'true' }, icon(expanded ? 'chevron-down' : 'chevron-right'))),
        body,
      );
    };
    return h(
      'nav',
      {
        class: 'side',
        id: 'workspace-threads',
        'aria-label': 'Threads',
        'data-k': 'side',
        [SIDEBAR_INDICATOR_ATTR]: position,
        [SIDEBAR_COUNTS_ATTR]: counts,
        [SIDEBAR_INDICATOR_STYLE_ATTR]: style,
        [SIDEBAR_INDICATOR_STACK_ATTR]: stack,
      },
      h('div', { class: 'side-head' },
        workspaceButton('Hide threads', 'table', close),
        h('strong', null, 'Workspace'),
        workspaceButton('Back', 'arrow-up', () => this.travel(-1), { disabled: this.at < 1 }),
        workspaceButton('Forward', 'arrow-up', () => this.travel(1), { disabled: this.at === this.visits.length - 1 }),
      ),
      h('div', { class: 'side-search' }, icon('search'),
        h('input', { type: 'search', value: this.query, placeholder: 'Search', 'aria-label': 'Search threads',
          oninput: (event: Event) => {
            this.query = (event.currentTarget as HTMLInputElement).value;
            this.searchCollapsed.clear();
            this.searchCollapsedProjects.clear();
            this.redraw();
          },
        }),
        workspaceButton('Needs attention', 'filter', () => {
          this.attention = !this.attention;
          this.redraw();
        }, { 'aria-pressed': this.attention }),
        workspaceButton('New thread', 'edit', () => {
          this.query = '';
          this.attention = false;
          this.collapsed.delete('Projects');
          this.collapsedProjects.delete('api-gateway');
          this.pick('new');
        }),
      ),
      h('div', { class: 'side-groups' },
        found.filter(({ group }) => group === null).map(row),
        found.length === 0 ? h('p', { class: 'as-empty' }, 'No matching threads') : null,
        (Object.keys(TOP_GROUPS) as Group[]).map(renderGroup),
        h('div', { class: 'side-groups-bottom' },
          (Object.keys(BOTTOM_GROUPS) as Group[]).map(renderGroup),
        ),
      ),
      h('section', { class: 'side-hosts', 'aria-label': 'Environments' },
        h('strong', null, 'Environments'),
        ['local', 'node-a', 'node-b'].map((host) => h('button', {
          type: 'button', 'aria-pressed': this.environment === host,
          onclick: () => { this.environment = host; this.redraw(); },
        }, icon('terminal'), host, this.environment === host ? mark('check', 'success') : null)),
      ),
      h('div', { class: 'side-tools' },
        workspaceButton('Expand all groups', 'chevron-down', () => {
          this.closed.clear();
          this.closedProjects.clear();
          this.redraw();
        }),
        workspaceButton('Collapse all groups', 'chevron-right', () => {
          for (const group of Object.keys(GROUPS) as Group[]) {
            if (group !== 'Projects') this.closed.add(group);
          }
          for (const project of PROJECTS) this.closedProjects.add(project.id);
          this.redraw();
        }),
        workspaceButton('Show settled threads', 'archive', () => {
          this.query = '';
          this.attention = false;
          this.collapsed.delete('Settled');
          this.redraw();
          requestAnimationFrame(() => document.querySelector<HTMLElement>('#threads-Settled button')?.focus({ preventScroll: false }));
        }),
      ),
    );
  }
}

// ---------------------------------------------------------------- the page on the right

type BlockKind = 'title' | 'heading' | 'text';
interface Block {
  readonly id: string;
  readonly kind: BlockKind;
  readonly text: string;
}
const PAGE: readonly Block[] = [
  { id: 'title', kind: 'title', text: 'Uploads that continue' },
  { id: 'intro', kind: 'text', text: 'A large file no longer starts again when your connection is lost. It waits, and it continues from the last part that arrived.' },
  { id: 'see', kind: 'heading', text: 'What you see' },
  { id: 'wait', kind: 'text', text: 'While a file waits, its row says "Waiting for the connection". You do not have to do anything.' },
  { id: 'limit', kind: 'text', text: 'Each part gets twelve tries. After that, the file stops and asks you what to do next.' },
  { id: 'close', kind: 'heading', text: 'When you close the page' },
  { id: 'later', kind: 'text', text: 'The upload continues when you open the page again, for seven days.' },
];
export const BLOCK_IDS: readonly string[] = PAGE.map((block) => block.id);
const TAG: Readonly<Record<BlockKind, string>> = { title: 'h3', heading: 'h4', text: 'p' };

/** What the other person writes while you look at the page. */
const ADDED = ' On a phone, keep the page open until the last part has arrived.';

/** The page that the agent wrote. You can change each block that nobody else holds, also while another person writes in the next one. */
export class Board {
  readonly root: HTMLElement;
  private readonly texts = new Map(PAGE.map(({ id, text }) => [id, text]));
  private presence: PresenceName = 'solo';
  private typed = 0;
  private mine: string | null = null;
  private timer = 0;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  show(presence: PresenceName): void {
    if (presence === this.presence && this.root.childElementCount > 0) return;
    this.presence = presence;
    clearInterval(this.timer);
    if (presence === 'editing' && this.typed < ADDED.length) {
      // A person who asks for less motion sees the finished sentence.
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) this.typed = ADDED.length;
      else this.timer = window.setInterval(() => this.type(), 110);
    }
    this.draw();
  }

  restart(): void {
    this.typed = 0;
    this.mine = null;
    for (const { id, text } of PAGE) this.texts.set(id, text);
    this.root.replaceChildren();
    const { presence } = this;
    this.presence = 'solo';
    this.show(presence);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private type(): void {
    if (++this.typed >= ADDED.length) clearInterval(this.timer);
    this.draw();
  }

  private draw(): void {
    const people = peopleIn(this.presence),
      writer = people.find((person) => person.does === 'edits');
    render(
      this.root,
      h(
        'header',
        { class: 'board-head', 'data-k': 'head' },
        icon('document'),
        h('strong', null, 'Help page'),
        writer && this.typed < ADDED.length ? p('status', { kind: 'write', value: 'saving', text: `${first(writer.actor)} writes` }) : p('status', { kind: 'write', value: 'saved' }),
        h('span', { class: 'board-faces' }, people.filter((person) => person.at !== null).map(({ actor }) => avatar(actor))),
      ),
      h(
        'div',
        { class: 'board-page', 'data-k': 'page' },
        p('image', { asset: 'asset:harbour', alt: 'A harbour in the evening, with two sailing boats', ratio: 2.8 }, { key: 'picture' }),
        PAGE.map((block) => this.block(block, people.filter((person) => person.at === block.id))),
      ),
    );
    // Near the end of the line, the name stands on the other side of the cursor.
    const caret = this.root.querySelector<HTMLElement>('.caret'),
      name = caret?.firstElementChild as HTMLElement | null | undefined;
    if (caret && name) caret.toggleAttribute('data-end', caret.offsetLeft + name.offsetWidth > (caret.closest<HTMLElement>('.block')?.clientWidth ?? 0));
  }

  private block({ id, kind }: Block, here: readonly Person[]): HTMLElement {
    const writer = here.find((person) => person.does === 'edits'),
      text = this.texts.get(id) ?? '';
    const says = here.map(({ actor, does }) => `${first(actor)} ${does === 'edits' ? 'writes here' : 'looks here'}`).join(', ');
    return h(
      'div',
      { class: 'block', 'data-k': id, 'data-mine': this.mine === id, 'data-part': here[0] ? participant(here[0].actor.id) : null, 'data-does': here[0]?.does },
      h('span', { class: 'block-who', title: says || null }, here.map(({ actor }) => avatar(actor, undefined, true)), says ? h('span', { class: 'sr' }, says) : null),
      writer
        ? h(TAG[kind], { class: 'block-text', 'data-k': 'held', 'aria-label': `${says}. You can change it when they are ready.` }, text + ADDED.slice(0, this.typed), h('span', { class: 'caret', 'aria-hidden': 'true' }, h('span', { class: 'caret-name' }, first(writer.actor))))
        : h(
            TAG[kind],
            {
              class: 'block-text',
              'data-k': 'free',
              // The browser owns the text while a person writes, so a new drawing never moves the cursor.
              'data-own': true,
              contenteditable: 'plaintext-only',
              role: 'textbox',
              'aria-multiline': 'true',
              'aria-label': `${kind === 'text' ? 'Paragraph' : 'Heading'} of the help page`,
              spellcheck: 'false',
              oninput: (event: Event) => this.texts.set(id, (event.currentTarget as HTMLElement).textContent ?? ''),
              onfocus: () => ((this.mine = id), this.draw()),
              onblur: () => ((this.mine = null), this.draw()),
            },
            text,
          ),
    );
  }
}
