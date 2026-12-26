// The unified bottom pill integrated with the composer: approvals, questions (ask_user), running status, and voice dictation.
// Everything stays docked at the bottom of the thread so nothing floats over the transcript or sits as heavy boxes above the composer.
import type { ApprovalState } from './approval.js';
import { h, type Child } from './dom.js';
import { icon, mark } from './preview/draw.js';
import type { Wire } from './wire.js';

export const PILL_PANELS = ['collapsed', 'approval', 'question', 'running', 'voice'] as const;
export type PillPanel = (typeof PILL_PANELS)[number];

export interface PillQuestionChoice {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
}

export interface RunningStep {
  readonly id: string;
  readonly label: string;
  readonly status: 'done' | 'working' | 'queued';
  readonly elapsed: string;
}

const QUESTION_CHOICES: readonly PillQuestionChoice[] = [
  { id: 'retry-backoff', label: 'Exponential backoff (up to 5 retries)', detail: 'Keeps resumable chunks alive across brief drops.' },
  { id: 'pause-ask', label: 'Pause and ask before resuming', detail: 'Waits for explicit confirmation after a 30 s stall.' },
  { id: 'split-chunks', label: 'Reduce chunk size to 4 MB on slow links', detail: 'Trades extra requests for faster recovery.' },
];

const RUNNING_STEPS: readonly RunningStep[] = [
  { id: 'chunk-resume', label: 'Verify resumable chunk checkpoints on 2.4 GB fixture', status: 'done', elapsed: '14 s' },
  { id: 'slow-net', label: 'Replay 400 kbps packet-loss profile (42 of 50 files)', status: 'working', elapsed: '31 s' },
  { id: 'cleanup', label: 'Remove 14 stale upload parts from test storage', status: 'queued', elapsed: 'waiting' },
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

  /** Expandable sheet rendered directly inside `.composer` above `.composer-line`. */
  drawSheet(approvalEl: HTMLElement | null, busy: boolean): Child {
    if (this.panel === 'collapsed') return null;
    if (this.panel === 'approval') {
      if (approvalEl) return h('div', { class: 'pill-sheet', 'data-k': 'pill-sheet', 'data-panel': 'approval' }, approvalEl);
      return h(
        'div',
        { class: 'pill-sheet pill-empty', 'data-k': 'pill-sheet', 'data-panel': 'approval' },
        h('span', { class: 'as-status' }, mark('check', 'success'), 'No pending approvals in this thread.'),
      );
    }
    if (this.panel === 'question') return this.drawQuestionSheet();
    if (this.panel === 'running') return this.drawRunningSheet(busy);
    return this.drawVoiceSheet();
  }

  private drawQuestionSheet(): HTMLElement {
    if (this.questionAnswer !== null) {
      return h(
        'div',
        { class: 'pill-sheet pill-question', 'data-k': 'pill-sheet', 'data-panel': 'question', 'data-answered': true },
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
      { class: 'pill-sheet pill-question', 'data-k': 'pill-sheet', 'data-panel': 'question' },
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

  private drawRunningSheet(busy: boolean): HTMLElement {
    const active = busy && !this.paused;
    return h(
      'div',
      { class: 'pill-sheet pill-running', 'data-k': 'pill-sheet', 'data-panel': 'running' },
      h(
        'div',
        { class: 'pill-sheet-head' },
        h('div', { class: 'pill-sheet-title' }, mark(active ? 'ring' : 'dot', active ? 'progress' : 'neutral'), h('strong', null, active ? 'Running slow-network verification' : this.paused ? 'Verification paused' : 'Idle · all checks complete')),
        h(
          'button',
          { type: 'button', class: 'pill-inline-btn', onclick: () => this.togglePause() },
          icon(this.paused ? 'play' : 'pause'),
          h('span', null, this.paused ? 'Resume' : 'Pause'),
        ),
      ),
      h(
        'ol',
        { class: 'pill-steps' },
        RUNNING_STEPS.map((step) => {
          const shape = step.status === 'done' ? 'check' : step.status === 'working' && active ? 'ring' : 'hollow';
          const tone = step.status === 'done' ? 'success' : step.status === 'working' && active ? 'progress' : 'neutral';
          return h(
            'li',
            { class: 'pill-step', 'data-k': step.id, 'data-status': step.status },
            mark(shape, tone),
            h('span', { class: 'pill-step-label' }, step.label),
            h('span', { class: 'pill-step-time' }, step.elapsed),
          );
        }),
      ),
    );
  }

  private drawVoiceSheet(): HTMLElement {
    return h(
      'div',
      { class: 'pill-sheet pill-voice', 'data-k': 'pill-sheet', 'data-panel': 'voice', 'data-listening': this.voiceListening },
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

  /** Compact unified bottom pill strip docked along the bottom edge of `.composer`. */
  drawBar(approvalState: ApprovalState | null, busy: boolean): HTMLElement {
    const activeRun = busy && !this.paused;
    const approvalPending = approvalState === 'pending';
    const questionPending = this.questionAnswer === null;
    const seg = (id: Exclude<PillPanel, 'collapsed'>, label: string, lead: Child, badge: Child, title: string): HTMLElement =>
      h(
        'button',
        {
          type: 'button',
          class: 'pill-seg',
          'data-k': `pill-${id}`,
          'data-seg': id,
          'aria-expanded': this.panel === id,
          'aria-pressed': this.panel === id,
          title,
          onclick: () => this.toggle(id),
        },
        lead,
        h('span', { class: 'pill-seg-label' }, label),
        badge,
      );

    return h(
      'div',
      { class: 'bottom-pill', 'data-k': 'bottom-pill', role: 'toolbar', 'aria-label': 'Status, approvals, questions and voice' },
      seg(
        'running',
        activeRun ? 'Running · 2/3' : this.paused ? 'Paused' : 'Idle',
        mark(activeRun ? 'ring' : 'dot', activeRun ? 'progress' : 'neutral'),
        null,
        'Show running tasks and progress',
      ),
      approvalState !== null
        ? seg(
            'approval',
            approvalPending ? 'Approval' : approvalState === 'approved' ? 'Approved' : approvalState === 'rejected' ? 'Rejected' : 'Approval',
            icon('shield'),
            approvalPending ? h('span', { class: 'pill-dot', 'data-tone': 'warning', 'aria-label': '1 pending' }) : null,
            'Review pending tool approval',
          )
        : null,
      seg(
        'question',
        questionPending ? 'Question' : 'Answered',
        icon('question'),
        questionPending ? h('span', { class: 'pill-dot', 'data-tone': 'info', 'aria-label': '1 unanswered' }) : null,
        'Answer agent question',
      ),
      seg(
        'voice',
        this.panel === 'voice' && this.voiceListening ? 'Listening' : 'Voice',
        icon('microphone'),
        this.panel === 'voice' && this.voiceListening ? h('span', { class: 'pill-dot', 'data-tone': 'progress', 'aria-label': 'Active' }) : null,
        'Dictate a message by voice',
      ),
    );
  }
}
