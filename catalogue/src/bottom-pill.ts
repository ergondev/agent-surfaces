// Non-blocking floating Ergon R6 bottom pill docked above the composer.
// Shows three centered tabs (active, pending, needs you) plus a compact voice toggle.
// Clicking a tab expands the pill upward over the feed without moving or blocking the composer.
import type { ApprovalState } from './approval.js';
import { h, type Child } from './dom.js';
import { icon, mark } from './preview/draw.js';
import type { Wire } from './wire.js';

export const PILL_PANELS = ['collapsed', 'active', 'pending', 'needs', 'voice'] as const;
export type PillPanel = (typeof PILL_PANELS)[number];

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

const QUESTION_CHOICES: readonly PillQuestionChoice[] = [
  { id: 'retry-backoff', label: 'Exponential backoff (up to 5 retries)', detail: 'Keeps resumable chunks alive across brief drops.' },
  { id: 'pause-ask', label: 'Pause and ask before resuming', detail: 'Waits for explicit confirmation after a 30 s stall.' },
  { id: 'split-chunks', label: 'Reduce chunk size to 4 MB on slow links', detail: 'Trades extra requests for faster recovery.' },
];

const ACTIVE_ROWS: readonly PillTaskRow[] = [
  { id: 'slow-net', name: 'Slow-network replay', detail: 'Replaying 400 kbps packet-loss profile (42 of 50 files)', elapsed: '0:31', bar: [1, 1, 1, 1, 1, 1, 1, 2, 2, 0] },
  { id: 'chunk-resume', name: 'Checkpoint audit', detail: 'Verifying resumable chunk offsets on 2.4 GB fixture', elapsed: '0:14', bar: [1, 1, 1, 1, 1, 2, 2, 0, 0, 0] },
];

const PENDING_ROWS: readonly PillTaskRow[] = [
  { id: 'cleanup', name: 'Storage cleanup', detail: 'Remove 14 stale upload parts after verification', elapsed: 'queued', bar: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0] },
];

const VOICE_COMMITTED = 'Keep the 4 MB fallback for links under 500 kbps and ';
const VOICE_TENTATIVE = 'log each resumed chunk offset in the audit summary';

export class BottomPill {
  panel: PillPanel = 'collapsed';
  questionSelected = QUESTION_CHOICES[0]?.id ?? 'retry-backoff';
  questionCustom = '';
  questionAnswer: string | null = null;
  paused = false;
  voiceListening = true;
  voiceInserted = false;

  constructor(
    private readonly wire: Wire,
    private readonly hooks: {
      readonly changed: () => void;
      readonly compose: (text: string) => void;
    },
  ) {}

  open(panel: PillPanel): void {
    if (this.panel === panel) return;
    this.panel = panel;
    this.hooks.changed();
  }

  toggle(panel: Exclude<PillPanel, 'collapsed'>): void {
    this.panel = this.panel === panel ? 'collapsed' : panel;
    this.hooks.changed();
  }

  answerQuestion(choiceId?: string): void {
    const picked = choiceId ?? this.questionSelected;
    const custom = this.questionCustom.trim();
    const label = custom || (QUESTION_CHOICES.find((item) => item.id === picked)?.label ?? picked);
    this.questionAnswer = label;
    this.wire.say('you', `ask_user.answer: ${label}`);
    this.hooks.changed();
  }

  skipQuestion(): void {
    this.questionAnswer = 'Skipped';
    this.wire.say('you', 'ask_user.skip: deferred to default policy');
    this.hooks.changed();
  }

  reopenQuestion(): void {
    this.questionAnswer = null;
    this.questionCustom = '';
    this.hooks.changed();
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

  reset(): void {
    this.panel = 'collapsed';
    this.questionSelected = QUESTION_CHOICES[0]?.id ?? 'retry-backoff';
    this.questionCustom = '';
    this.questionAnswer = null;
    this.paused = false;
    this.voiceListening = true;
    this.voiceInserted = false;
  }

  /** Renders the floating Ergon R6 bottom pill directly above the composer (non-blocking). */
  draw(approvalEl: HTMLElement | null, approvalState: ApprovalState | null, busy: boolean): HTMLElement {
    const isOpen = this.panel !== 'collapsed';
    const activeCount = busy && !this.paused ? ACTIVE_ROWS.length : 0;
    const pendingCount = PENDING_ROWS.length + (this.paused && busy ? ACTIVE_ROWS.length : 0);
    const needsCount = (approvalState === 'pending' ? 1 : 0) + (this.questionAnswer === null ? 1 : 0);

    const tab = (id: 'active' | 'pending' | 'needs', count: number, word: string): HTMLElement =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: 'as-pill-tab',
          'data-k': `pill-${id}`,
          'data-tab': id,
          'aria-selected': this.panel === id,
          'aria-label': `${count} ${word}`,
          onclick: () => this.toggle(id),
        },
        h('i', { class: `as-pill-dot is-${id}`, 'aria-hidden': true }),
        h('b', null, String(count)),
        h('span', null, word),
      );

    return h(
      'div',
      { class: 'as-pill-dock', 'data-k': 'bottom-pill' },
      h(
        'div',
        { class: `as-pill-shell${isOpen ? ' is-open' : ''}`, 'data-k': 'pill-shell', 'data-panel': this.panel },
        isOpen ? h('div', { class: 'as-pill-panel', role: 'tabpanel', 'data-k': 'pill-sheet', 'data-panel': this.panel }, this.drawPanel(approvalEl, approvalState, busy)) : null,
        h(
          'div',
          { class: 'as-pill-head' },
          h(
            'div',
            { class: 'as-pill-tabs', role: 'tablist', 'aria-label': 'Agent status, approvals and questions' },
            tab('active', activeCount, 'active'),
            tab('pending', pendingCount, 'pending'),
            tab('needs', needsCount, 'needs you'),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'as-pill-mic',
              'data-k': 'pill-voice',
              'aria-pressed': this.panel === 'voice',
              'aria-label': 'Voice dictation',
              title: 'Voice dictation',
              onclick: () => this.toggle('voice'),
            },
            icon('microphone'),
          ),
          isOpen
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'as-pill-close',
                  'data-k': 'pill-close',
                  'aria-label': 'Collapse status pill',
                  title: 'Collapse',
                  onclick: () => this.open('collapsed'),
                },
                icon('chevron-down'),
              )
            : null,
        ),
      ),
    );
  }

  private drawPanel(approvalEl: HTMLElement | null, approvalState: ApprovalState | null, busy: boolean): Child {
    if (this.panel === 'active') return this.drawActivePanel(busy);
    if (this.panel === 'pending') return this.drawPendingPanel(busy);
    if (this.panel === 'needs') return this.drawNeedsPanel(approvalEl, approvalState);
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
        ? h('div', { class: 'as-pill-rows' }, ACTIVE_ROWS.map((row) => this.drawTaskRow(row, 'active')))
        : h('p', { class: 'as-pill-none' }, this.paused ? 'Active verification is paused.' : 'No agent is active right now.'),
    );
  }

  private drawPendingPanel(busy: boolean): HTMLElement {
    const rows = this.paused && busy ? [...ACTIVE_ROWS, ...PENDING_ROWS] : PENDING_ROWS;
    return h(
      'div',
      { class: 'as-pill-body' },
      h('div', { class: 'as-pill-rows' }, rows.map((row) => this.drawTaskRow(row, 'pending'))),
    );
  }

  private drawTaskRow(row: PillTaskRow, kind: 'active' | 'pending'): HTMLElement {
    return h(
      'div',
      { class: 'as-pill-row', 'data-k': row.id },
      h('span', { class: 'as-pill-ico' }, mark(kind === 'active' ? 'ring' : 'hollow', kind === 'active' ? 'progress' : 'neutral')),
      h('span', { class: 'as-pill-main' }, h('b', null, row.name), h('span', null, row.detail)),
      h(
        'span',
        { class: `as-pill-bar is-${kind}`, 'aria-hidden': true },
        row.bar.map((v) => h('i', { 'data-v': String(v) })),
      ),
      h('time', null, row.elapsed),
    );
  }

  private drawNeedsPanel(approvalEl: HTMLElement | null, approvalState: ApprovalState | null): HTMLElement {
    return h(
      'div',
      { class: 'as-pill-needs' },
      approvalEl
        ? h('div', { class: 'as-pill-needs-card', 'data-k': 'needs-approval', 'data-state': approvalState ?? 'pending' }, approvalEl)
        : null,
      h('div', { class: 'as-pill-needs-card', 'data-k': 'needs-question' }, this.drawQuestionCard()),
    );
  }

  private drawQuestionCard(): HTMLElement {
    if (this.questionAnswer !== null) {
      return h(
        'div',
        { class: 'pill-question', 'data-answered': true },
        h(
          'div',
          { class: 'pill-sheet-head' },
          h('span', { class: 'as-status' }, mark('check', 'success'), h('strong', null, `Answered: ${this.questionAnswer}`)),
          h('button', { type: 'button', class: 'pill-inline-btn', onclick: () => this.reopenQuestion() }, 'Change'),
        ),
      );
    }
    return h(
      'div',
      { class: 'pill-question' },
      h(
        'div',
        { class: 'pill-sheet-head' },
        h('div', { class: 'pill-sheet-title' }, icon('question'), h('strong', null, 'Which retry policy should apply on slow links?')),
        h('span', { class: 'pill-sheet-meta' }, 'ask_user · Upload reviewer'),
      ),
      h(
        'div',
        { class: 'pill-choices', role: 'radiogroup', 'aria-label': 'Retry policy options' },
        QUESTION_CHOICES.map((choice) => {
          const picked = this.questionSelected === choice.id && this.questionCustom.trim() === '';
          return h(
            'button',
            {
              type: 'button',
              role: 'radio',
              class: 'pill-choice',
              'aria-checked': picked,
              'data-k': choice.id,
              onclick: () => {
                this.questionSelected = choice.id;
                this.questionCustom = '';
                this.hooks.changed();
              },
            },
            h('span', { class: 'pill-choice-dot', 'aria-hidden': true }),
            h('span', { class: 'pill-choice-copy' }, h('strong', null, choice.label), h('span', null, choice.detail)),
          );
        }),
      ),
      h(
        'div',
        { class: 'pill-sheet-foot' },
        h('input', {
          type: 'text',
          class: 'pill-custom-input',
          value: this.questionCustom,
          placeholder: 'Or type a custom answer...',
          'aria-label': 'Custom answer',
          oninput: (event: Event) => {
            this.questionCustom = (event.target as HTMLInputElement).value;
          },
          onkeydown: (event: Event) => {
            const e = event as KeyboardEvent;
            if (e.key === 'Enter') {
              e.preventDefault();
              this.answerQuestion();
            }
          },
        }),
        h(
          'div',
          { class: 'pill-sheet-actions' },
          h('button', { type: 'button', class: 'as-button', 'data-kind': 'primary', onclick: () => this.answerQuestion() }, 'Answer'),
          h('button', { type: 'button', class: 'as-button', 'data-kind': 'quiet', onclick: () => this.skipQuestion() }, 'Skip'),
        ),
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
        h('button', { type: 'button', class: 'as-button', 'data-kind': 'quiet', onclick: () => this.open('collapsed') }, 'Dismiss'),
      ),
    );
  }
}
