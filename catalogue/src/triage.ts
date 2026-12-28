// The triage list: findings that a person and the agent work through together, inside the conversation. It runs on the
// controller of the package, and it talks to a small demo host in this page.
//
// Nothing in it jumps. A row has the same height in each of its states. A filter takes its picture when a person chooses it, so a
// row that gets a new state stays until the next choice. An answer of the host stands in the head, where one line is always free.
import type { ToneV1 } from '../../src/contracts/index.js';
import type { SurfaceDispatchResultV1 } from '../../src/core/index.js';
import { TRIAGE_STATUSES, createTriageListController, type TriageActionV1, type TriageItemV1, type TriageListController, type TriageSeverityV1, type TriageStatusV1 } from '../../src/triage/index.js';
import { h, type Child } from './dom.js';
import { mark, p } from './preview/draw.js';
import type { StatusShape } from './preview/statuses.js';
import type { Wire } from './wire.js';

export const TRIAGE_WORDS: Readonly<Record<TriageStatusV1, readonly [string, ToneV1, StatusShape]>> = {
  auto_fixed: ['Fixed by the agent', 'success', 'check'],
  fixed: ['Fixed', 'success', 'check'],
  needs_decision: ['Needs a decision', 'warning', 'warning'],
  open: ['Open', 'info', 'hollow'],
  in_progress: ['In progress', 'progress', 'ring'],
  parked: ['Parked', 'neutral', 'half'],
  deferred: ['Deferred', 'neutral', 'half'],
};
const SEVERITY: Readonly<Record<TriageSeverityV1, readonly [string, ToneV1]>> = {
  critical: ['Critical', 'danger'],
  high: ['High', 'danger'],
  medium: ['Medium', 'warning'],
  low: ['Low', 'info'],
  info: ['Note', 'neutral'],
};

/** What a person looks for. Each state of a finding belongs to exactly one of the last four. */
export const TRIAGE_FILTERS = { all: 'All', decide: 'To decide', work: 'In work', later: 'Later', done: 'Done' } as const;
export type TriageFilter = keyof typeof TRIAGE_FILTERS;
const BUCKET: Readonly<Record<TriageStatusV1, Exclude<TriageFilter, 'all'>>> = {
  needs_decision: 'decide',
  open: 'decide',
  in_progress: 'work',
  parked: 'later',
  deferred: 'later',
  fixed: 'done',
  auto_fixed: 'done',
};
export const bucketOf = ({ status }: Pick<TriageItemV1, 'status'>): Exclude<TriageFilter, 'all'> => BUCKET[status];
/** Approve starts the work, and Defer ends it for now. A finding that is ready needs neither of them. */
const canApprove = (item: TriageItemV1): boolean => ['decide', 'later'].includes(bucketOf(item));
const canDefer = (item: TriageItemV1): boolean => ['decide', 'work'].includes(bucketOf(item));

export const FINDINGS: readonly TriageItemV1[] = [
  { id: 'address', group: 'Security', title: 'A signed address is valid for seven days', summary: 'One hour is enough for each part of a file.', severity: 'high', category: 'security', status: 'needs_decision', evidence: [{ label: 'Source', path: 'src/server/storage/create-a-signed-address-for-each-part-of-a-large-file.ts', line: 203 }] },
  { id: 'words', group: 'Uploads', title: 'The error text blames the person', summary: 'It says "Invalid file" when the server is too slow.', severity: 'medium', category: 'ui', status: 'needs_decision', evidence: [{ label: 'Source', path: 'src/upload/messages.ts', line: 14 }] },
  { id: 'empty', group: 'Uploads', title: 'No test with an empty file', summary: 'Nobody knows what happens to an empty file.', severity: 'low', category: 'qa', status: 'open', evidence: [{ label: 'Source', path: 'test/upload/size.test.ts' }] },
  { id: 'progress', group: 'Uploads', title: 'The progress goes back after a pause', summary: 'The bar counts the last part two times.', severity: 'medium', category: 'bug', status: 'in_progress', evidence: [{ label: 'Source', path: 'src/upload/progress.ts', line: 57 }] },
  { id: 'names', group: 'Uploads', title: 'The size limit has two names', summary: 'It can wait for the new texts of the settings.', severity: 'info', category: 'ui', status: 'deferred', evidence: [{ label: 'Source', path: 'src/settings/limits.ts', line: 9 }] },
  { id: 'library', group: 'Security', title: 'An old library had a known fault', summary: 'The new version is in, and all tests pass.', severity: 'medium', category: 'security', status: 'auto_fixed', evidence: [{ label: 'Source', path: 'package.json', line: 31 }] },
];

/** The pages that a link can open. A person reaches each of them by hand too. */
export const TRIAGE_STATES = { normal: 'Needs answers', selected: 'Two selected', answered: 'Answered' } as const;
export type TriageState = keyof typeof TRIAGE_STATES;
export const isTriageState = (value: string): value is TriageState => Object.hasOwn(TRIAGE_STATES, value);

/** The keys of the list. They work while a row has the focus, and each one has a button too. */
export type RowKey = 'next' | 'previous' | 'first' | 'last' | 'select' | 'approve' | 'defer' | 'clear';
const KEYS: Readonly<Record<string, RowKey>> = { ArrowDown: 'next', j: 'next', ArrowUp: 'previous', k: 'previous', Home: 'first', End: 'last', ' ': 'select', x: 'select', a: 'approve', d: 'defer', Escape: 'clear' };

/** `within`: the focus is on a control in the row. Space then belongs to that control, and a menu keeps all of its keys. */
export function rowKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>, within: 'row' | 'control' | 'menu'): RowKey | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing || within === 'menu') return null;
  if (event.key === ' ' && within === 'control') return null;
  return KEYS[event.key.length === 1 ? event.key.toLowerCase() : event.key] ?? null;
}

export interface TriageHooks {
  /** Something in the list changed. */
  readonly changed: () => void;
  /** A person wants to talk about a finding. The text goes into the composer, and the person can change it. */
  readonly compose: (text: string) => void;
  /** Opens the host bottom attention pill for findings that need approval. */
  readonly openPill?: (ids: readonly string[]) => void;
}

/** The time that the host needs for an answer, and the agent for one repair. */
const HOST = 500;
const REPAIR = 5000;

export class Triage {
  /** The host refuses the next change, for example because another person was faster. */
  refuseNext = false;
  /** One heading for each group of the package, which a person can close. */
  grouped = false;
  private filter: TriageFilter = 'all';
  /** The rows of the filter, as they were when the person chose it. */
  private shown: ReadonlySet<string> | null = null;
  /** The row that Tab reaches. The arrow keys go to the other ones. */
  private at = FINDINGS[0]?.id ?? '';
  /** An answer of the host that a person must see. The next press takes it away. */
  private notice = '';
  /** Findings that a person approved, until the host answers. */
  private readonly starting = new Set<string>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private items: readonly TriageItemV1[] = FINDINGS;
  private turn = 0;
  /** Approved findings that the agent has not finished. It repairs one after the other. */
  private line = 0;
  private readonly controller: TriageListController;

  constructor(
    private readonly scope: string,
    private readonly wire: Wire,
    private readonly hooks: TriageHooks,
  ) {
    this.controller = createTriageListController({
      surfaceId: 'demo-triage',
      items: this.items,
      adapter: { dispatch: (action) => this.host(action) },
      onStatusRejection: ({ itemId, message }) => this.refused([itemId], message),
    });
    this.controller.subscribe(() => this.changed());
  }

  private changed(): void {
    this.hooks.changed();
  }

  /** Ends every timer. So no answer comes later, and nothing changes after this. */
  stop(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private later(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        done();
      }, ms);
      this.timers.add(timer);
    });
  }

  private title = (id: string): string => this.items.find((item) => item.id === id)?.title ?? id;
  private names = (ids: readonly string[]): string => ids.map((id) => `"${this.title(id)}"`).join(', ');

  /** Opens the list in one of its states. */
  load(state: TriageState): void {
    if (state === 'selected') this.select(['words', 'empty']);
    if (state !== 'answered') return;
    this.patch(['address'], 'in_progress');
    this.patch(['words'], 'fixed');
    this.patch(['empty'], 'deferred');
  }

  // ---------------------------------------------------------------- the host

  /** The other side of the wire. It answers after a moment, like a real host. */
  private async host(action: TriageActionV1): Promise<SurfaceDispatchResultV1> {
    const refuse = this.refuseNext;
    this.refuseNext = false;
    await this.later(HOST);
    if (refuse) return { ok: false, status: 'error', error: { code: 'conflict', message: 'Another person changed it first.' } };
    if (action.type === 'set_status') {
      this.patch([action.item_id], action.status);
      this.wire.say('you', `set_status: ${this.names([action.item_id])} is now "${TRIAGE_WORDS[action.status][0]}".`);
    } else if (action.type === 'action_now') {
      this.patch(action.item_ids, 'in_progress');
      this.wire.say('you', `action_now: ${this.names(action.item_ids)}.`);
      for (const id of action.item_ids) void this.repair(id);
    } else {
      this.wire.say('you', `discuss: ${this.names([action.item_id])}. The draft is in the composer.`);
      this.hooks.compose(`About "${action.item.title}": `);
    }
    return { ok: true, status: 'ok' };
  }

  private patch(ids: readonly string[], status: TriageStatusV1): void {
    this.items = this.items.map((item) => (ids.includes(item.id) ? { ...item, status } : item));
    this.controller.setItems(this.items);
  }

  private refused(ids: readonly string[], message: string): void {
    this.notice = `${this.names(ids)} stays as it was. ${message}`;
    this.wire.say('host', `Refused the change of ${this.names(ids)}. The old state is back. ${message}`);
    this.changed();
  }

  /** The agent finishes an approved finding after a while. Until then, a person can still take it back. */
  private async repair(id: string): Promise<void> {
    await this.later(REPAIR * ++this.line);
    this.line--;
    if (this.controller.getItem(id)?.status !== 'in_progress') return;
    this.patch([id], 'auto_fixed');
    this.wire.say('agent', `Repaired "${this.title(id)}", with a test.`);
  }

  /** The agent changes a finding by itself, and the list follows. */
  agentStep(): void {
    const open = this.controller.getItems().filter((item) => item.status === 'open' || item.status === 'in_progress'),
      item = open[this.turn++ % Math.max(1, open.length)];
    if (!item) return this.wire.say('agent', 'Nothing here is open. The other findings need a person.');
    this.patch([item.id], item.status === 'open' ? 'in_progress' : 'auto_fixed');
    this.wire.say('agent', item.status === 'open' ? `Started on "${item.title}".` : `Repaired "${item.title}", with a test.`);
  }

  // ---------------------------------------------------------------- the person

  /** Findings in the state that the person sees, also before the host has answered. */
  get findings(): readonly TriageItemV1[] {
    return this.controller.getItems();
  }

  get selected(): readonly string[] {
    return this.controller.getState().selectedIds;
  }

  /** The rows that are visible now. */
  get rows(): readonly TriageItemV1[] {
    return this.findings.filter((item) => this.shown === null || this.shown.has(item.id));
  }

  count(filter: TriageFilter): number {
    return filter === 'all' ? this.items.length : this.findings.filter((item) => bucketOf(item) === filter).length;
  }

  show(filter: TriageFilter): void {
    this.filter = filter;
    this.shown = filter === 'all' ? null : new Set(this.findings.filter((item) => bucketOf(item) === filter).map((item) => item.id));
    this.notice = '';
    this.changed();
  }

  select(ids: readonly string[]): void {
    this.controller.clearSelection();
    for (const id of ids) this.controller.toggleSelect(id);
  }

  toggle(id: string): void {
    this.notice = '';
    this.controller.toggleSelect(id);
  }

  async approve(ids: readonly string[]): Promise<void> {
    const start = this.findings.filter((item) => ids.includes(item.id) && canApprove(item) && !this.starting.has(item.id)).map((item) => item.id);
    if (start.length === 0) return;
    this.notice = '';
    for (const id of start) this.starting.add(id);
    this.unselect(start);
    this.changed();
    const result = await this.controller.actionNow(start);
    for (const id of start) this.starting.delete(id);
    if (result && !result.ok) this.refused(start, result.error?.message ?? '');
    else this.changed();
  }

  async defer(ids: readonly string[]): Promise<void> {
    const wait = this.findings.filter((item) => ids.includes(item.id) && canDefer(item)).map((item) => item.id);
    this.notice = '';
    this.unselect(wait);
    await Promise.all(wait.map((id) => this.controller.setStatus(id, 'deferred')));
  }

  /** A person asks about a finding. The host answers with the start of a message. */
  async talk(id: string): Promise<void> {
    await this.controller.discuss(id, 'draft');
  }

  private unselect(ids: readonly string[]): void {
    for (const id of this.selected.filter((one) => ids.includes(one))) this.controller.toggleSelect(id);
  }

  private use(key: RowKey, item: TriageItemV1, row: HTMLElement): void {
    if (key === 'select') return this.toggle(item.id);
    if (key === 'approve') {
      if (!canApprove(item)) return;
      if (this.hooks.openPill) this.hooks.openPill([item.id]);
      return;
    }
    if (key === 'defer') return void this.defer([item.id]);
    if (key === 'clear') return void this.controller.clearSelection();
    const rows = [...(row.closest('.triage')?.querySelectorAll<HTMLElement>('.finding') ?? [])],
      at = rows.indexOf(row),
      to = key === 'first' ? 0 : key === 'last' ? rows.length - 1 : at + (key === 'next' ? 1 : -1);
    // The thread brings the row into view, by as little as possible. A browser can throw it into the middle.
    rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- drawing

  draw(): HTMLElement {
    const rows = this.rows,
      { selected } = this,
      groups = this.controller.getGroups(),
      closed = new Set(this.grouped ? groups.filter((group) => group.collapsed).flatMap((group) => group.items.map(({ id }) => id)) : []),
      waits = this.count('decide');
    const reach = rows.filter(({ id }) => !closed.has(id));
    if (!reach.some((item) => item.id === this.at)) this.at = reach[0]?.id ?? '';
    const list = (items: readonly TriageItemV1[]): HTMLElement => h('ul', { class: 'findings', 'data-k': 'rows' }, items.map((item) => h('li', { 'data-k': item.id }, this.row(item, selected.includes(item.id)))));
    return h(
      'section',
      { class: 'triage', 'aria-label': 'Findings of the upload review' },
      h(
        'header',
        { class: 'triage-head', 'data-k': 'head' },
        h('h3', { class: 'as-heading' }, 'Findings of the upload review'),
        h(
          'p',
          { class: 'triage-says', role: 'status', title: this.notice || null, 'data-refused': this.notice !== '' },
          this.notice ? [mark('cross', 'danger'), h('span', null, this.notice)] : h('span', null, waits === 0 ? 'Every finding has an answer' : waits === 1 ? '1 needs your decision' : `${waits} need your decision`),
        ),
      ),
      this.bar(rows, selected),
      rows.length === 0
        ? h('p', { class: 'as-empty', 'data-k': 'none' }, 'Nothing here now.')
        : this.grouped
          ? groups.map((group) => {
              const own = rows.filter((item) => group.items.some(({ id }) => id === item.id));
              return own.length === 0
                ? null
                : h(
                    'div',
                    { class: 'triage-group', 'data-k': group.name },
                    h('button', { type: 'button', class: 'as-disclosure-head', 'aria-expanded': !group.collapsed, onclick: () => this.controller.toggleGroup(group.name) }, p('icon', { icon: group.collapsed ? 'chevron-right' : 'chevron-down' }), h('span', { class: 'as-strong' }, group.name), h('span', { class: 'as-count' }, own.length)),
                    group.collapsed ? null : list(own),
                  );
            })
          : list(rows),
      h('p', { class: 'triage-keys', 'data-k': 'keys', 'aria-hidden': 'true' }, [['\u2191 \u2193', 'Move'], ['X', 'Select'], ['A', 'Open in pill'], ['D', 'Defer']].map(([key, does]) => h('span', null, h('kbd', null, key), does))),
    );
  }

  /** The filter. While something is selected, the actions for the selection stand at the same place. */
  private bar(rows: readonly TriageItemV1[], selected: readonly string[]): HTMLElement {
    const some = selected.length > 0,
      picked = this.findings.filter((item) => selected.includes(item.id));
    return h(
      'div',
      { class: 'triage-bar', 'data-k': 'bar', 'data-selects': some },
      p('toggle', { on: some, style: 'check', ...(rows.length === 0 ? { locked: true } : {}) }, { key: 'all', name: some ? 'Clear the selection' : 'Select all findings in view', on: { change: () => (some ? this.controller.clearSelection() : this.select(rows.map((item) => item.id))) } }),
      some
        ? h(
            'div',
            { class: 'triage-bulk', role: 'group', 'aria-label': 'Selected findings', 'data-k': 'bulk' },
            h('strong', { 'aria-live': 'polite' }, `${selected.length} selected`),
            picked.some(canApprove)
              ? this.hooks.openPill
                ? p('button', { label: 'Open in pill', kind: 'quiet' }, { key: 'open-pill', on: { press: () => this.hooks.openPill?.(picked.filter(canApprove).map((item) => item.id)) } })
                : h('span', { class: 'as-status' }, 'Needs approval')
              : null,
            p('button', { label: 'Defer', locked: !picked.some(canDefer) }, { key: 'defer', on: { press: () => void this.defer(selected) } }),
          )
        : p(
            'select',
            { view: 'segments', options: (Object.keys(TRIAGE_FILTERS) as TriageFilter[]).map((id) => ({ id, label: `${TRIAGE_FILTERS[id]} ${this.count(id)}` })), value: [this.filter] },
            { key: 'filter', scope: this.scope, name: 'Findings to show', on: { change: (ids) => this.show((ids as TriageFilter[])[0] ?? 'all') } },
          ),
    );
  }

  private row(item: TriageItemV1, picked: boolean): HTMLElement {
    const { id, title, summary, status, severity } = item,
      [word, tone, shape] = TRIAGE_WORDS[status],
      [weight, colour] = severity ? SEVERITY[severity] : ['', 'neutral' as const],
      { path = '', line } = item.evidence?.[0] ?? {},
      folder = path.slice(0, path.lastIndexOf('/') + 1),
      here = id === this.at,
      saves = this.starting.has(id) || this.controller.getState().statusOverrides[id] !== undefined,
      file = `${path.slice(folder.length)}${line ? `:${line}` : ''}`;
    const act = (key: string, label: string, press: () => void, more: { readonly kind?: 'quiet' } = {}): Child => p('button', { label, ...more, locked: saves }, { key, on: { press } });
    const row = h(
      'div',
      {
        class: 'finding',
        'data-finding': id,
        'data-status': status,
        'data-pending': bucketOf(item) === 'decide',
        'data-picked': picked,
        role: 'group',
        'aria-label': `${title}. ${word}.`,
        'aria-keyshortcuts': 'ArrowDown ArrowUp X A D',
        onfocusin: () => {
          if (this.at === id) return;
          this.at = id;
          this.changed();
        },
        onkeydown: (event: Event) => {
          const e = event as KeyboardEvent,
            here = e.currentTarget as HTMLElement,
            key = rowKey(e, e.target === here ? 'row' : e.target instanceof HTMLSelectElement ? 'menu' : 'control');
          // Escape belongs to the shell when nothing is selected.
          if (key === null || (key === 'clear' && this.selected.length === 0)) return;
          e.preventDefault();
          this.use(key, item, here);
        },
      },
      p('toggle', { on: picked, style: 'check' }, { key: 'pick', name: `Select "${title}"`, on: { change: () => this.toggle(id) } }),
      h(
        'div',
        { class: 'finding-text', 'data-k': 'text' },
        h('span', { class: 'as-strong' }, title),
        summary ? h('span', { class: 'finding-summary' }, summary) : null,
        h(
          'span',
          { class: 'finding-facts' },
          mark(saves ? 'ring' : shape, saves ? 'progress' : tone),
          p('select', { options: TRIAGE_STATUSES.map((one) => ({ id: one, label: TRIAGE_WORDS[one][0] })), value: [status] }, { key: 'state', name: `State of "${title}"`, on: { change: (ids) => ((this.notice = ''), void this.controller.setStatus(id, (ids as TriageStatusV1[])[0] ?? 'open')) } }),
          h('span', { class: 'as-status' }, weight ? [mark('dot', colour), weight] : null),
          // The end of a long path says more than its start, so the end stays visible. A narrow feed shows only the file.
          h('code', { title: `${folder}${file}` }, h('bdi', null, h('span', { class: 'finding-folder' }, folder), file)),
        ),
      ),
      h(
        'div',
        { class: 'finding-acts', 'data-k': 'acts' },
        canApprove(item)
          ? this.hooks.openPill
            ? act('open-pill', 'Open in pill', () => this.hooks.openPill?.([id]), { kind: 'quiet' })
            : h('span', { class: 'as-status' }, 'Needs approval')
          : null,
        canDefer(item) ? act('defer', 'Defer', () => void this.defer([id]), { kind: 'quiet' }) : null,
        p('button', { label: `Talk about "${title}"`, icon: 'comment', iconOnly: true, kind: 'quiet' }, { key: 'talk', on: { press: () => void this.talk(id) } }),
      ),
    );
    row.setAttribute('tabindex', here ? '0' : '-1');
    // One row is in the order of Tab, with everything in it. The other ones are one arrow key away.
    if (!here) for (const control of row.querySelectorAll('button, input, select')) control.setAttribute('tabindex', '-1');
    return row;
  }
}
