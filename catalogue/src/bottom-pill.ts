// Non-blocking floating bottom pill docked above the composer.
// Shows four centered tabs (active, pending, approvals, needs you); voice toggles from the composer bar.
// Clicking a tab expands the pill upward over the feed without moving or blocking the composer.
// Each tab opens as a list, also when it holds one thing. A person chooses what to open, and nothing opens by itself.
import { APPROVAL_FROM, APPROVAL_LABELS, APPROVAL_TITLE, type ApprovalState } from './approval.js';
import { AnswerNotes } from './answer-note.js';
import { composer, withFiles } from './composer.js';
import { h, type Child } from './dom.js';
import { icon, mark } from './preview/draw.js';
import type { Wire } from './wire.js';

export const PILL_PANELS = ['collapsed', 'active', 'pending', 'approvals', 'needs', 'voice'] as const;
export type PillPanel = (typeof PILL_PANELS)[number];
type TabId = Exclude<PillPanel, 'collapsed' | 'voice'>;
const TABS: readonly TabId[] = ['active', 'pending', 'approvals', 'needs'];
const isTab = (panel: PillPanel | undefined): panel is TabId => TABS.includes(panel as TabId);

export interface PillQuestionChoice {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
}

export interface PillTaskRow {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly elapsed: string;
  readonly bar: readonly (0 | 1 | 2 | 3)[];
}

export interface PillQuestionSpec {
  readonly id: string;
  readonly ask: string;
  readonly from: string;
  readonly mode: 'single' | 'multiple';
  readonly choices: readonly PillQuestionChoice[];
  /** What the microphone of the own answer hears in this demo. */
  readonly heard: string;
}

export const PILL_QUESTIONS: readonly PillQuestionSpec[] = [
  {
    id: 'retry-policy',
    ask: 'Which retry policy should apply on slow links?',
    from: 'Upload reviewer',
    mode: 'single',
    choices: [
      { id: 'retry-backoff', label: 'Exponential backoff (up to 5 retries)', detail: 'Keeps resumable chunks alive across brief drops.' },
      { id: 'pause-ask', label: 'Pause and ask before resuming', detail: 'Waits for explicit confirmation after a 30 s stall.' },
      { id: 'split-chunks', label: 'Reduce chunk size to 4 MB on slow links', detail: 'Trades extra requests for faster recovery.' },
    ],
    heard: 'Retry three times, then pause and ask me.',
  },
  {
    id: 'report-parts',
    ask: 'What must the upload report show?',
    from: 'Docs writer',
    mode: 'multiple',
    choices: [
      { id: 'retries', label: 'Retries for each file', detail: 'Shows which files needed more than one try.' },
      { id: 'waiting', label: 'Time spent on the network', detail: 'Separates a slow link from a slow server.' },
      { id: 'checksums', label: 'Checksum of each part', detail: 'Proves that nothing changed on the way.' },
    ],
    heard: 'Add the size of the largest file too.',
  },
];

/** What a person did with one question. */
export class PillQuestion {
  picked: readonly string[];
  custom = '';
  files: readonly string[] = [];
  listening = false;
  /** Null: the question still waits. */
  answer: string | null = null;
  readonly texts = new Map<string, string>();
  readonly notes: AnswerNotes;

  constructor(
    readonly spec: PillQuestionSpec,
    changed: () => void,
  ) {
    this.picked = spec.mode === 'single' && spec.choices[0] ? [spec.choices[0].id] : [];
    this.notes = new AnswerNotes(spec.id, { get: (id) => this.texts.get(id) ?? '', set: (id, text) => void (text ? this.texts.set(id, text) : this.texts.delete(id)) }, changed);
  }

  /** An own answer takes the place of the one answer. Beside several answers, it is one more of them. */
  get own(): boolean {
    return this.custom.trim() !== '' || this.files.length > 0;
  }

  /** The answers that go now, in the order of the list. */
  get selected(): readonly PillQuestionChoice[] {
    return this.spec.mode === 'single' && this.own ? [] : this.spec.choices.filter(({ id }) => this.picked.includes(id));
  }

  pick(id: string): void {
    if (this.spec.mode === 'multiple') {
      this.picked = this.picked.includes(id) ? this.picked.filter((one) => one !== id) : [...this.picked, id];
      return;
    }
    this.picked = [id];
    this.custom = '';
    this.files = [];
  }
}

const ACTIVE_ROWS: readonly PillTaskRow[] = [
  { id: 'slow-net', name: 'Slow-network replay', detail: 'Replaying 400 kbps packet-loss profile (42 of 50 files)', elapsed: '0:31', bar: [1, 1, 1, 1, 1, 1, 1, 2, 2, 0] },
  { id: 'chunk-resume', name: 'Checkpoint audit', detail: 'Verifying resumable chunk offsets on 2.4 GB fixture', elapsed: '0:14', bar: [1, 1, 1, 1, 1, 2, 2, 0, 0, 0] },
];

const PENDING_ROWS: readonly PillTaskRow[] = [
  { id: 'cleanup', name: 'Storage cleanup', detail: 'Remove 14 stale upload parts after verification', elapsed: 'queued', bar: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0] },
];

const VOICE_COMMITTED = 'Keep the 4 MB fallback for links under 500 kbps and ';
const VOICE_TENTATIVE = 'log each resumed chunk offset in the audit summary';

const quietMotion = (): boolean =>
  typeof document !== 'undefined' &&
  (document.documentElement.dataset['motion'] === 'off' ||
    (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches));

export interface PillTriageApproval {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
  readonly state: 'pending' | 'approved' | 'deferred';
  readonly onApprove: () => void;
  readonly onDefer: () => void;
}

export class BottomPill {
  private shown: PillPanel = 'collapsed';
  /** The approval or the question that is open in a list. Null: the list itself. */
  item: string | null = null;
  questions: readonly PillQuestion[];
  triageApprovals: readonly PillTriageApproval[] = [];
  paused = false;
  voiceListening = true;
  voiceInserted = false;
  private hostEl: HTMLElement | null = null;
  private shellEl: HTMLElement | null = null;
  private panelEl: HTMLElement | null = null;
  private morphTimer = 0;
  private swapTimer = 0;

  constructor(
    private readonly wire: Wire,
    private readonly hooks: {
      readonly changed: () => void;
      readonly compose: (text: string) => void;
    },
  ) {
    this.questions = this.ask();
  }

  private ask = (): readonly PillQuestion[] => PILL_QUESTIONS.map((spec) => new PillQuestion(spec, () => this.hooks.changed()));

  get panel(): PillPanel {
    return this.shown;
  }

  /** Every way into a panel starts with its list. */
  set panel(next: PillPanel) {
    if (next !== this.shown) this.item = null;
    this.shown = next;
  }

  question(id: string): PillQuestion | undefined {
    return this.questions.find(({ spec }) => spec.id === id);
  }

  /** Binds the live dock container so FLIP animations always query connected DOM nodes across morph redraws. */
  bindHost(host: HTMLElement): void {
    this.hostEl = host;
  }

  private liveShell(): HTMLElement | null {
    const fromHost = this.hostEl?.isConnected ? this.hostEl.querySelector<HTMLElement>('.as-pill-shell') : null;
    if (fromHost) return fromHost;
    return this.shellEl?.isConnected ? this.shellEl : null;
  }

  private livePanel(): HTMLElement | null {
    const fromHost = this.hostEl?.isConnected ? this.hostEl.querySelector<HTMLElement>('.as-pill-panel') : null;
    if (fromHost) return fromHost;
    return this.panelEl?.isConnected ? this.panelEl : null;
  }

  open(panel: PillPanel): void {
    if (this.panel === panel) return;
    this.transitionTo(panel);
  }

  toggle(panel: Exclude<PillPanel, 'collapsed'>): void {
    this.transitionTo(this.panel === panel ? 'collapsed' : panel);
  }

  /** Opens one thing of a list. The focus goes to the way back. */
  openItem(id: string): void {
    this.swap(() => (this.item = id));
    this.liveShell()?.querySelector<HTMLElement>('[data-k="pill-back"]')?.focus({ preventScroll: true });
  }

  /** Back to the list, with the focus on the row that was open. */
  closeItem(): void {
    const was = this.item;
    this.swap(() => (this.item = null));
    this.liveShell()?.querySelector<HTMLElement>(`[data-item="${was}"]`)?.focus({ preventScroll: true });
  }

  private collapseAndFocusTab(preferredTab?: PillPanel): void {
    const returnTab = isTab(preferredTab) ? preferredTab : 'active';
    this.open('collapsed');
    const shell = this.liveShell();
    if (!shell) return;
    const tab = shell.querySelector<HTMLElement>(`[data-tab="${returnTab}"]`) ?? shell.querySelector<HTMLElement>('.as-pill-tab');
    tab?.focus({ preventScroll: true });
  }

  /** Measures unscaled layout dimensions so FLIP sizing stays exact inside CSS-scaled canvases. */
  private unscaledSize(el: HTMLElement): { width: number; height: number } {
    if (el.offsetWidth > 0 || el.offsetHeight > 0) {
      return { width: el.offsetWidth, height: el.offsetHeight };
    }
    const rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  /** Animates the pill with a FLIP width/height morph (open/close) or panel height + row stagger (tab switch). */
  private transitionTo(next: PillPanel): void {
    const prev = this.panel;
    const shell = this.liveShell();
    const panelEl = this.livePanel();
    const calm = quietMotion();

    if (!shell || calm) {
      this.panel = next;
      this.hooks.changed();
      return;
    }

    const wasOpen = prev !== 'collapsed';
    const willOpen = next !== 'collapsed';

    // Tab-to-tab swap while already open: smooth panel height transition + staggered row entrance.
    if (wasOpen && willOpen && panelEl) {
      this.swap(() => (this.panel = next));
      return;
    }

    // Open or close: FLIP morph the shell's width and height anchored to bottom-center so the tabs never move.
    const from = this.unscaledSize(shell);
    clearTimeout(this.morphTimer);
    shell.style.width = '';
    shell.style.height = '';
    this.panel = next;
    this.hooks.changed();

    const target = this.liveShell() ?? shell;
    const to = this.unscaledSize(target);
    if (from.width <= 0 || to.width <= 0) return;

    target.style.width = `${from.width}px`;
    target.style.height = `${from.height}px`;
    target.classList.add('is-moving');
    void target.offsetWidth;
    target.style.width = `${to.width}px`;
    target.style.height = `${to.height}px`;
    const activePanel = this.livePanel();
    if (willOpen && activePanel) {
      activePanel.classList.add('is-swap');
    }
    this.morphTimer = window.setTimeout(() => {
      target.classList.remove('is-moving');
      target.style.width = '';
      target.style.height = '';
      this.livePanel()?.classList.remove('is-swap');
    }, 340);
  }

  /** Changes what the open panel shows, with a smooth height and a staggered entrance. */
  private swap(change: () => unknown): void {
    const before = quietMotion() ? null : this.livePanel();
    if (!before) {
      change();
      this.hooks.changed();
      return;
    }
    const fromH = this.unscaledSize(before).height;
    clearTimeout(this.swapTimer);
    before.style.height = '';
    before.classList.remove('is-swap');
    change();
    this.hooks.changed();
    const now = this.livePanel() ?? before;
    now.scrollTop = 0;
    const toH = this.unscaledSize(now).height;
    if (fromH <= 0 || toH <= 0) return;
    now.style.height = `${fromH}px`;
    void now.offsetHeight;
    now.classList.add('is-swap');
    now.style.height = `${toH}px`;
    this.swapTimer = window.setTimeout(() => {
      now.style.height = '';
      now.classList.remove('is-swap');
    }, 320);
  }

  /** Sends the selected answers with their notes, and the own answer. Then the list shows what still waits. */
  answerQuestion(id: string): void {
    const question = this.question(id);
    if (!question) return;
    question.notes.flush();
    const answers = question.selected.map(({ id: choice, label }) => {
      const note = question.texts.get(choice);
      return note ? `${label} (note: ${note})` : label;
    });
    if (question.own) answers.push(withFiles(question.custom, question.files).replace(/\s*\n\s*/g, ' '));
    if (answers.length === 0) return;
    question.listening = false;
    question.answer = answers.join('; ');
    this.wire.say('you', `ask_user.answer: ${question.answer}`);
    this.leave(id);
  }

  skipQuestion(id: string): void {
    const question = this.question(id);
    if (!question) return;
    question.listening = false;
    question.answer = 'Skipped';
    this.wire.say('you', 'ask_user.skip: deferred to default policy');
    this.leave(id);
  }

  reopenQuestion(id: string): void {
    const question = this.question(id);
    if (!question) return;
    question.answer = null;
    this.hooks.changed();
  }

  /** After an answer. The question closes when it was open, and the list comes back. */
  private leave(id: string): void {
    if (this.item === id) this.closeItem();
    else this.hooks.changed();
  }

  /** The microphone of the own answer. The second press puts the words into the field. */
  dictate(question: PillQuestion): void {
    question.listening = !question.listening;
    if (!question.listening) question.custom = [question.custom.trim(), question.spec.heard].filter(Boolean).join(' ');
    this.hooks.changed();
    this.liveShell()?.querySelector<HTMLElement>('.composer textarea')?.focus({ preventScroll: true });
  }

  togglePause(): void {
    this.paused = !this.paused;
    this.wire.say('you', this.paused ? 'run.pause: active verification paused' : 'run.resume: active verification resumed');
    this.hooks.changed();
  }

  toggleVoice(): void {
    this.voiceListening = !this.voiceListening;
    this.hooks.changed();
  }

  insertVoice(): void {
    const transcript = `${VOICE_COMMITTED}${VOICE_TENTATIVE}.`;
    this.voiceInserted = true;
    this.voiceListening = false;
    this.hooks.compose(transcript);
    this.wire.say('you', 'voice.insert: transcript placed into composer');
    this.panel = 'collapsed';
    this.hooks.changed();
  }

  /** Opens the approvals panel focused on one or more triage findings routed from the transcript. */
  openTriageApprovals(items: readonly PillTriageApproval[], focusId?: string): void {
    const map = new Map(this.triageApprovals.map((a) => [a.id, a]));
    for (const next of items) map.set(next.id, next);
    this.triageApprovals = Array.from(map.values());
    const targetItem = focusId ? `triage:${focusId}` : items.length === 1 ? `triage:${items[0]!.id}` : null;
    this.panel = 'approvals';
    this.item = targetItem;
    this.hooks.changed();
  }

  /** Syncs triage approval states from the live findings map without overriding refused actions. */
  syncTriageApprovals(states: ReadonlyMap<string, 'pending' | 'approved' | 'deferred'>): void {
    if (this.triageApprovals.length === 0) return;
    let changed = false;
    this.triageApprovals = this.triageApprovals.map((a) => {
      const next = states.get(a.id);
      if (!next || next === a.state) return a;
      changed = true;
      return { ...a, state: next };
    });
    if (changed) this.hooks.changed();
  }

  reset(): void {
    clearTimeout(this.morphTimer);
    clearTimeout(this.swapTimer);
    this.morphTimer = 0;
    this.swapTimer = 0;
    this.panel = 'collapsed';
    this.item = null;
    this.questions = this.ask();
    this.triageApprovals = [];
    this.paused = false;
    this.voiceListening = true;
    this.voiceInserted = false;
  }

  /** Renders the floating bottom pill directly above the composer (non-blocking). */
  draw(approvalEl: HTMLElement | null, approvalState: ApprovalState | null, busy: boolean): HTMLElement {
    const isOpen = this.panel !== 'collapsed';
    const activeCount = busy && !this.paused ? ACTIVE_ROWS.length : 0;
    const pendingCount = PENDING_ROWS.length + (this.paused && busy ? ACTIVE_ROWS.length : 0);
    const approvalCount = (approvalEl && approvalState === 'pending' ? 1 : 0) + this.triageApprovals.filter((a) => a.state === 'pending').length;
    const needsCount = approvalCount + this.questions.filter(({ answer }) => answer === null).length;
    const focusTabId: TabId = isTab(this.panel) ? this.panel : 'active';

    const onTabKeyDown = (event: Event, id: TabId): void => {
      const e = event as KeyboardEvent;
      const idx = TABS.indexOf(id);
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = TABS.length - 1;
      if (nextIdx < 0) return;
      e.preventDefault();
      const nextId = TABS[nextIdx];
      if (!nextId) return;
      if (this.panel !== 'collapsed') this.open(nextId);
      const targetTab = this.liveShell()?.querySelector<HTMLElement>(`[data-tab="${nextId}"]`);
      targetTab?.focus({ preventScroll: true });
    };

    const tab = (id: TabId, count: number, word: string, sign: HTMLElement): HTMLElement =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: 'as-pill-tab',
          'data-k': `pill-${id}`,
          'data-tab': id,
          'aria-selected': this.panel === id,
          'aria-controls': isOpen ? 'as-pill-panel' : null,
          tabindex: focusTabId === id ? 0 : -1,
          'aria-label': `${count} ${word}`,
          title: `${count} ${word}`,
          onclick: () => this.toggle(id),
          onkeydown: (event: Event) => onTabKeyDown(event, id),
        },
        sign,
        h('b', null, String(count)),
      );

    const panelEl = isOpen
      ? h('div', { id: 'as-pill-panel', class: 'as-pill-panel', role: 'tabpanel', 'data-k': 'pill-sheet', 'data-panel': this.panel }, this.drawPanel(approvalEl, approvalState, busy))
      : null;

    const shellEl = h(
      'div',
      {
        class: `as-pill-shell${isOpen ? ' is-open' : ''}`,
        'data-k': 'pill-shell',
        'data-panel': this.panel,
        onkeydown: (event: Event) => {
          const e = event as KeyboardEvent;
          if (e.key === 'Escape' && this.panel !== 'collapsed') {
            e.preventDefault();
            // One step back at a time: from the open thing to its list, and from the list to the closed pill.
            if (this.item !== null) this.closeItem();
            else this.collapseAndFocusTab(this.panel);
          }
        },
      },
      panelEl,
      h(
        'div',
        { class: 'as-pill-head' },
        h(
          'div',
          { class: 'as-pill-tabs', role: 'tablist', 'aria-label': 'Agent status, approvals and questions' },
          // Only a run that goes on now has the live sign.
          tab('active', activeCount, 'active', activeCount > 0 ? mark('ring', 'success') : mark('hollow', 'neutral')),
          tab('pending', pendingCount, 'pending', mark('warning', 'neutral')),
          tab('approvals', approvalCount, approvalCount === 1 ? 'approval' : 'approvals', icon('shield', approvalCount > 0 ? 'warning' : 'neutral')),
          tab('needs', needsCount, 'needs you', mark('warning', needsCount > 0 ? 'warning' : 'neutral')),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'as-pill-close',
            'data-k': 'pill-close',
            'aria-label': 'Collapse status pill',
            title: 'Collapse',
            tabindex: isOpen ? null : -1,
            onclick: () => this.collapseAndFocusTab(this.panel),
          },
          icon('chevron-down'),
        ),
      ),
    );

    this.shellEl = shellEl;
    this.panelEl = panelEl;

    return h('div', { class: 'as-pill-dock', 'data-k': 'bottom-pill' }, shellEl);
  }

  private drawPanel(approvalEl: HTMLElement | null, approvalState: ApprovalState | null, busy: boolean): Child {
    if (this.panel === 'active') return this.drawActivePanel(busy);
    if (this.panel === 'pending') return this.drawPendingPanel(busy);
    if (this.panel === 'approvals' || this.panel === 'needs') return this.drawListPanel(this.panel, approvalEl, approvalState);
    if (this.panel === 'voice') return this.drawVoicePanel();
    return null;
  }

  private drawActivePanel(busy: boolean): HTMLElement {
    const active = busy && !this.paused;
    return h(
      'div',
      { class: 'as-pill-body' },
      h(
        'div',
        { class: 'as-pill-body-head' },
        h('span', { class: 'as-pill-body-title' }, active ? 'Running now' : this.paused ? 'Paused' : 'Idle'),
        busy
          ? h(
              'button',
              { type: 'button', class: 'pill-inline-btn', onclick: () => this.togglePause() },
              icon(this.paused ? 'play' : 'pause'),
              h('span', null, this.paused ? 'Resume' : 'Pause'),
            )
          : null,
      ),
      active
        ? h('div', { class: 'as-pill-rows' }, ACTIVE_ROWS.map((row, idx) => this.drawTaskRow(row, 'active', idx)))
        : h('p', { class: 'as-pill-none' }, this.paused ? 'Active verification is paused.' : 'No agent is active right now.'),
    );
  }

  private drawPendingPanel(busy: boolean): HTMLElement {
    const rows = this.paused && busy ? [...ACTIVE_ROWS, ...PENDING_ROWS] : PENDING_ROWS;
    return h(
      'div',
      { class: 'as-pill-body' },
      h('div', { class: 'as-pill-rows' }, rows.map((row, idx) => this.drawTaskRow(row, 'pending', idx))),
    );
  }

  private drawTaskRow(row: PillTaskRow, kind: 'active' | 'pending', index: number): HTMLElement {
    return h(
      'div',
      { class: 'as-pill-row', 'data-k': row.id, style: { '--i': String(index) } },
      h('span', { class: 'as-pill-ico' }, kind === 'active' ? mark('ring', 'success') : mark('warning', 'neutral')),
      h('span', { class: 'as-pill-main' }, h('b', null, row.name), h('span', null, row.detail)),
      h(
        'span',
        { class: `as-pill-bar is-${kind}`, 'aria-hidden': true },
        row.bar.map((v) => h('i', { 'data-v': String(v) })),
      ),
      h('time', null, row.elapsed),
    );
  }

  /** The list of approvals, or the list of everything that needs the person. One press opens a row. */
  private drawListPanel(panel: 'approvals' | 'needs', approvalEl: HTMLElement | null, approvalState: ApprovalState | null): HTMLElement {
    const question = panel === 'needs' && this.item !== null ? this.question(this.item) : undefined;
    if (this.item === 'approval' && approvalEl) return this.drawItem(panel, h('div', { class: 'as-pill-needs-card', 'data-k': 'needs-approval', 'data-state': approvalState ?? 'pending' }, approvalEl));
    if (this.item?.startsWith('triage:')) {
      const tid = this.item.slice('triage:'.length);
      const triageItem = this.triageApprovals.find((a) => a.id === tid);
      if (triageItem) return this.drawItem(panel, this.drawTriageApproval(triageItem));
    }
    if (question) return this.drawItem(panel, h('div', { class: 'as-pill-needs-card', 'data-k': `needs-${question.spec.id}` }, this.drawQuestion(question)));

    const approval = approvalEl ? this.approvalRow(approvalState ?? 'pending') : null,
      triagePending = this.triageApprovals.filter((a) => a.state === 'pending').map((a) => this.triageApprovalRow(a)),
      triageDone = this.triageApprovals.filter((a) => a.state !== 'pending').map((a) => this.triageApprovalRow(a)),
      questions = panel === 'needs' ? this.questions : [],
      waits = questions.filter(({ answer }) => answer === null),
      done = questions.filter(({ answer }) => answer !== null);
    // What still waits stands first.
    const rows = [
      approvalState === 'pending' ? approval : null,
      ...triagePending,
      ...waits.map(this.questionRow),
      approvalState === 'pending' ? null : approval,
      ...triageDone,
      ...done.map(this.questionRow),
    ].filter((row) => row !== null);
    return h(
      'div',
      { class: 'as-pill-body', 'data-k': 'list' },
      h('div', { class: 'as-pill-body-head' }, h('span', { class: 'as-pill-body-title' }, panel === 'needs' ? 'Needs you' : 'Approvals')),
      rows.length > 0 ? h('ul', { class: 'as-pill-rows' }, rows.map((row, i) => h('li', { 'data-k': row.dataset['item'], style: { '--i': String(i) } }, row))) : h('p', { class: 'as-pill-none' }, panel === 'needs' ? 'Nothing needs you now.' : 'No approval waits for you.'),
    );
  }

  /** One open thing, below the way back to its list. */
  private drawItem(panel: 'approvals' | 'needs', body: HTMLElement): HTMLElement {
    return h(
      'div',
      { class: 'as-pill-needs', 'data-k': 'item' },
      h(
        'div',
        { class: 'as-pill-item-head' },
        h('button', { type: 'button', class: 'pill-inline-btn as-pill-back', 'data-k': 'pill-back', onclick: () => this.closeItem() }, icon('chevron-right'), h('span', null, panel === 'needs' ? 'Needs you' : 'Approvals')),
      ),
      body,
    );
  }

  private row(id: string, sign: HTMLElement, title: string, detail: string): HTMLElement {
    return h(
      'button',
      { type: 'button', class: 'as-pill-row', 'data-item': id, onclick: () => this.openItem(id) },
      h('span', { class: 'as-pill-ico' }, sign),
      h('span', { class: 'as-pill-main' }, h('b', null, title), h('span', null, detail)),
      icon('chevron-right'),
    );
  }

  private approvalRow(state: ApprovalState): HTMLElement {
    const sign = { pending: () => mark('warning', 'warning'), 'no-permission': () => icon('lock'), approved: () => mark('check', 'success'), rejected: () => mark('cross', 'danger'), expired: () => mark('minus', 'neutral') }[state]();
    return this.row('approval', sign, APPROVAL_TITLE, state === 'pending' ? `Approval · ${APPROVAL_FROM}` : `Approval · ${APPROVAL_LABELS[state]}`);
  }

  private triageApprovalRow(item: PillTriageApproval): HTMLElement {
    const sign = item.state === 'approved' ? mark('check', 'success') : item.state === 'deferred' ? mark('minus', 'neutral') : mark('warning', 'warning');
    const detail = item.state === 'pending' ? 'Finding · Needs approval' : item.state === 'approved' ? 'Finding · Approved' : 'Finding · Deferred';
    return this.row(`triage:${item.id}`, sign, item.title, detail);
  }

  private drawTriageApproval(item: PillTriageApproval): HTMLElement {
    return h(
      'div',
      { class: 'as-pill-needs-card', 'data-k': `needs-triage-${item.id}`, 'data-state': item.state },
      h(
        'div',
        { class: 'pill-sheet-head' },
        h('div', { class: 'pill-sheet-title' }, icon('shield', item.state === 'pending' ? 'warning' : 'neutral'), h('strong', null, item.title)),
        h('span', { class: 'pill-sheet-meta' }, item.summary ?? 'Triage finding routed from transcript'),
      ),
      item.state === 'pending'
        ? h(
            'div',
            { class: 'pill-answered' },
            h('button', { type: 'button', class: 'pill-inline-btn', 'data-k': 'triage-approve', onclick: () => item.onApprove() }, 'Approve'),
            h('button', { type: 'button', class: 'pill-inline-btn', 'data-k': 'triage-defer', onclick: () => item.onDefer() }, 'Defer'),
          )
        : item.state === 'deferred'
          ? h(
              'div',
              { class: 'pill-answered' },
              h('span', { class: 'as-status' }, mark('minus', 'neutral'), h('span', null, 'Deferred')),
              h('button', { type: 'button', class: 'pill-inline-btn', 'data-k': 'triage-approve', onclick: () => item.onApprove() }, 'Approve'),
            )
          : h(
              'div',
              { class: 'pill-answered' },
              h('span', { class: 'as-status' }, mark('check', 'success'), h('span', null, 'Approved')),
            ),
    );
  }

  private questionRow = ({ spec, answer }: PillQuestion): HTMLElement =>
    answer === null
      ? this.row(spec.id, icon('question', 'info'), spec.ask, `Question · ${spec.from} asks`)
      : this.row(spec.id, answer === 'Skipped' ? mark('minus', 'neutral') : mark('check', 'success'), spec.ask, answer === 'Skipped' ? answer : `Answered: ${answer}`);

  private drawQuestion(question: PillQuestion): HTMLElement {
    const { spec, answer } = question,
      several = spec.mode === 'multiple',
      selected = question.selected.map(({ id }) => id);
    const head = h(
      'div',
      { class: 'pill-sheet-head' },
      h('div', { class: 'pill-sheet-title' }, icon('question', 'info'), h('strong', null, spec.ask)),
      h('span', { class: 'pill-sheet-meta' }, `ask_user · ${spec.from}${several ? ' · choose one or more' : ''}`),
    );
    if (answer !== null) {
      return h(
        'div',
        { class: 'pill-question', 'data-answered': true },
        head,
        h(
          'div',
          { class: 'pill-answered' },
          h('span', { class: 'as-status' }, answer === 'Skipped' ? mark('minus', 'neutral') : mark('check', 'success'), h('span', null, answer)),
          h('button', { type: 'button', class: 'pill-inline-btn', onclick: () => this.reopenQuestion(spec.id) }, 'Change'),
        ),
      );
    }
    return h(
      'div',
      { class: 'pill-question' },
      head,
      h(
        'div',
        { class: 'pill-choices', role: several ? 'group' : 'radiogroup', 'aria-label': spec.ask, 'data-mode': spec.mode },
        spec.choices.map(({ id, label, detail }) => {
          const picked = selected.includes(id);
          return h(
            'div',
            { class: 'pill-choice', 'data-k': id, 'data-picked': picked },
            h(
              'button',
              {
                type: 'button',
                role: several ? 'checkbox' : 'radio',
                class: 'pill-choice-pick',
                'data-k': 'pick',
                'aria-checked': picked,
                onclick: () => {
                  question.pick(id);
                  this.hooks.changed();
                },
              },
              h('span', { class: 'pill-choice-dot', 'aria-hidden': true }, several && picked ? icon('check') : null),
              h('span', { class: 'pill-choice-copy' }, h('strong', null, label), h('span', null, detail)),
            ),
            picked ? question.notes.button(id, label) : null,
            picked ? question.notes.body(id, label) : null,
          );
        }),
      ),
      composer({
        name: `answer-${spec.id}`,
        label: 'Your own answer',
        placeholder: question.listening ? 'Listening. Press the microphone again to stop.' : several ? 'Add your own answer' : 'Or write your own answer',
        value: question.custom,
        rows: 2,
        files: question.files,
        setFiles: (files) => {
          question.files = files;
          this.hooks.changed();
        },
        input: (text) => {
          const was = question.own;
          question.custom = text;
          // Only the first and the last letter change what is selected.
          if (was !== question.own) this.hooks.changed();
        },
        send: () => {
          if (question.own) this.answerQuestion(spec.id);
        },
        sendLabel: 'Send your answer',
        voice: { on: question.listening, label: question.listening ? 'Stop dictation' : 'Dictate your answer', key: 'answer-voice', press: () => this.dictate(question) },
        extra: question.listening ? h('span', { class: 'pill-wave is-live', 'data-k': 'wave', 'aria-hidden': true }, h('i'), h('i'), h('i'), h('i'), h('i')) : null,
      }),
      h(
        'div',
        { class: 'pill-sheet-actions' },
        h('button', { type: 'button', class: 'as-button', 'data-kind': 'primary', 'aria-disabled': selected.length > 0 || question.own ? null : 'true', onclick: () => this.answerQuestion(spec.id) }, several && selected.length > 1 ? `Answer with ${selected.length}` : 'Answer'),
        h('button', { type: 'button', class: 'as-button', 'data-kind': 'quiet', onclick: () => this.skipQuestion(spec.id) }, 'Skip'),
      ),
    );
  }

  private drawVoicePanel(): HTMLElement {
    return h(
      'div',
      { class: 'as-pill-body pill-voice', 'data-listening': this.voiceListening },
      h(
        'div',
        { class: 'pill-sheet-head' },
        h(
          'div',
          { class: 'pill-sheet-title' },
          icon('microphone'),
          h('strong', null, this.voiceListening ? 'Listening · live dictation' : 'Voice dictation paused'),
          h('span', { class: 'pill-wave', 'aria-hidden': true }, h('i'), h('i'), h('i'), h('i'), h('i')),
        ),
        h(
          'button',
          { type: 'button', class: 'pill-inline-btn', onclick: () => this.toggleVoice() },
          icon(this.voiceListening ? 'stop' : 'microphone'),
          h('span', null, this.voiceListening ? 'Stop' : 'Resume'),
        ),
      ),
      h('p', { class: 'pill-voice-text' }, h('span', { class: 'pill-voice-committed' }, VOICE_COMMITTED), h('span', { class: 'pill-voice-tentative' }, VOICE_TENTATIVE)),
      h(
        'div',
        { class: 'pill-sheet-actions' },
        h('button', { type: 'button', class: 'as-button', 'data-kind': 'primary', onclick: () => this.insertVoice() }, 'Insert into composer'),
        h('button', { type: 'button', class: 'as-button', 'data-kind': 'quiet', onclick: () => this.collapseAndFocusTab('voice') }, 'Dismiss'),
      ),
    );
  }
}
