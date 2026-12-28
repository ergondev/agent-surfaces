// The rich parts of a transcript, drawn by the package itself. The studio has styles of its own with the same class names, so the
// parts live in a shadow root. Their stylesheet is the published one, and the colours of the stage come in through the tokens.
import primitives from '../../../src/web/primitives.css?inline';
import {
  renderBatchTriage,
  renderCitationStrip,
  renderDelegationRun,
  renderDiffReviewBlock,
  renderReleasePipeline,
  renderRunPlan,
  renderStructuredError,
  renderThinkingStatus,
  renderToolCallTrace,
  renderUsageMeter,
  type RichTranscriptOptions,
} from '../../../src/web/index.js';
import { h } from '../dom.js';
import { FIRST, history, type Ctx, type Page } from '../page.js';
import {
  BATCH_TRIAGE,
  CITATIONS,
  DELEGATION,
  FAILURE,
  MIXED_TRACE,
  RELEASE_PIPELINE,
  REVIEW,
  RUN_PLAN,
  STORY_END,
  USAGE,
  WAITING_TRACE,
  thinkingAt,
  traceAt,
} from '../rich-story.js';
import styles from '../rich.css?inline';
import type { View } from '../view.js';
import { press } from './messages.js';

const STEP = 100;

const CODE = `import { renderToolCallTrace } from '@ergondev/agent-surfaces/web';
import '@ergondev/agent-surfaces/tokens/agnostic.css';
import '@ergondev/agent-surfaces/web/primitives.css';

const trace = renderToolCallTrace(
  { id: 'run-1', live: true, calls: [] },
  // A call that waits says so. The answer stands in the pill of the host.
  { onOpenPill: (callId) => pill.open(callId) },
);
feed.append(trace.element);

// The same element changes in place, so a fold and a focus stay.
agent.on('tools', (calls, live) => trace.update({ id: 'run-1', live, calls }));`;

const isStill = (view: View): boolean => view.props['lessMotion'] === 'true';
const hasFindings = (view: View): boolean => view.props['findings'] !== 'false';

/** The four parts in one shadow root, and the time that moves the first two. */
class RichDemo {
  time = 0;
  playing = false;
  private timer = 0;
  private host: HTMLElement | null = null;
  private motion: HTMLElement | null = null;
  private views: { draw(view: View): void; destroy(): void } | null = null;
  private play: HTMLButtonElement | null = null;
  private view: View | null = null;

  constructor(private readonly changed: () => void) {}

  mount(host: HTMLElement, view: View): void {
    this.view = view;
    if (host !== this.host) {
      this.close();
      this.view = view;
      this.host = host;
      this.build(host);
      this.start();
    }
    host.toggleAttribute('data-still', isStill(view));
    // On the host for the tokens of the page, and inside for the stylesheet of the parts.
    for (const el of [host, this.motion]) {
      if (isStill(view)) el?.setAttribute('data-as-motion', 'reduced');
      else el?.removeAttribute('data-as-motion');
    }
    this.draw();
  }

  toggle = (): void => {
    if (this.playing) this.hold();
    else this.start();
  };

  restart = (): void => {
    this.time = 0;
    this.start();
  };

  close(): void {
    clearInterval(this.timer);
    this.views?.destroy();
    this.views = this.host = this.motion = this.play = this.view = null;
    this.playing = false;
    this.time = 0;
  }

  private start(): void {
    if (this.time >= STORY_END) this.time = 0;
    this.playing = true;
    clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      this.time = Math.min(STORY_END, this.time + STEP);
      if (this.time >= STORY_END) this.hold();
      else this.draw();
    }, STEP);
    this.draw();
    this.changed();
  }

  private hold(): void {
    clearInterval(this.timer);
    this.playing = false;
    this.draw();
    this.changed();
  }

  private draw(): void {
    if (this.view) this.views?.draw(this.view);
    if (this.play) this.play.textContent = this.playing ? 'Pause' : this.time >= STORY_END ? 'Play again' : 'Play';
  }

  private build(host: HTMLElement): void {
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    // A stylesheet object needs no inline style, so the policy of the page stays strict.
    root.adoptedStyleSheets = [primitives, styles].map((text) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      return sheet;
    });
    const says = h('p', { class: 'rich-says', role: 'status' });
    const delegationSays = h('p', { class: 'rich-says', role: 'status' });
    const planSays = h('p', { class: 'rich-says', role: 'status' });
    const pipelineSays = h('p', { class: 'rich-says', role: 'status' });
    const batchSays = h('p', { class: 'rich-says', role: 'status' });
    const errorSays = h('p', { class: 'rich-says', role: 'status' });
    const options: RichTranscriptOptions = {};
    const thinking = renderThinkingStatus(thinkingAt(0), options);
    const live = renderToolCallTrace(traceAt(0), options);
    const waiting = renderToolCallTrace(WAITING_TRACE, { ...options, onOpenPill: () => (says.textContent = 'The host opened its pill at this call.') });
    const mixed = renderToolCallTrace(MIXED_TRACE, options);
    const review = renderDiffReviewBlock(REVIEW, options);
    const failure = renderStructuredError(FAILURE, { ...options, onRetry: () => (errorSays.textContent = 'The host runs the command again.') });
    const delegation = renderDelegationRun(DELEGATION, {
      ...options,
      onOpenPill: (agentId) => (delegationSays.textContent = `The host opened its pill for ${agentId}.`),
    });
    const plan = renderRunPlan(RUN_PLAN, {
      ...options,
      onOpenPill: (stepId) => (planSays.textContent = `The host opened its pill for step ${stepId}.`),
    });
    const usage = renderUsageMeter(USAGE, options);
    const citations = renderCitationStrip(CITATIONS, options);
    const pipeline = renderReleasePipeline(RELEASE_PIPELINE, {
      ...options,
      onOpenPill: (gateId) => (pipelineSays.textContent = `The host opened its pill for gate ${gateId}.`),
    });
    const batch = renderBatchTriage(BATCH_TRIAGE, {
      ...options,
      onOpenPill: (findingId) => (batchSays.textContent = `The host opened its pill for finding ${findingId}.`),
    });

    this.play = h('button', { type: 'button', class: 'as-button', 'data-as-kind': 'quiet', onclick: this.toggle }) as HTMLButtonElement;
    const again = h('button', { type: 'button', class: 'as-button', 'data-as-kind': 'quiet', onclick: this.restart }, 'Start again');
    const part = (id: string, title: string, line: string, ...children: (Node | null)[]): HTMLElement =>
      h('section', { class: 'rich-part', 'aria-label': title, 'data-part': id }, h('div', { class: 'rich-head' }, h('h2', null, title), id === 'thinking' ? h('div', null, this.play, again) : null), h('p', { class: 'rich-line' }, line), children);
    this.motion = h(
      'div',
      { class: 'rich' },
      part('thinking', 'Thinking', 'One line says what the agent does now. At the end it says how long that took.', thinking.element),
      part('trace', 'Tool calls', 'Each call is one row. After the last one, the group folds into one line.', live.element),
      part('waiting', 'A call that waits', 'The row only says that it waits. The answer stands in the pill of the host.', waiting.element, says),
      part('mixed', 'A trace from the history', 'It opens folded, and says at once that one call failed.', mixed.element),
      part('delegation', 'Delegation run and swimlanes', 'Parallel agent lanes with shared-axis timeline, handoffs, and replay controls.', delegation.element, delegationSays),
      part('plan', 'Run plan', 'Horizontal step rail collapsing to a vertical list. Gate steps route to the pill.', plan.element, planSays),
      part('usage', 'Context window and cost', 'Segmented proportional bar with compaction threshold hairline and expandable breakdown.', usage.element),
      part('citations', 'Citations and sources', 'Inline source chips cross-highlight quotes and extracted fields with safe URLs.', citations.element),
      part('pipeline', 'Release / CI gate pipeline', 'Per-gate rows with duration bars and commit SHA chip. Passing gates fold away; sign-off routes to the pill.', pipeline.element, pipelineSays),
      part('batch', 'Batch triage and findings', 'Four equal-height summary tiles over a sortable, expandable findings table.', batch.element, batchSays),
      part('review', 'Diff and review', 'Open a finding to mark its line.', review.element),
      part('error', 'Structured error', 'What failed, the command and its exit code. The stack waits behind one press.', failure.element, errorSays),
    );
    root.replaceChildren(this.motion);
    const all = [thinking, live, waiting, mixed, delegation, plan, usage, citations, pipeline, batch, review, failure];
    let findings = true;
    this.views = {
      draw: (view) => {
        thinking.update(thinkingAt(this.time));
        live.update(traceAt(this.time));
        if (findings === hasFindings(view)) return;
        findings = hasFindings(view);
        const { findings: list = [], ...plain } = REVIEW;
        review.update(findings ? { ...plain, findings: list } : plain);
      },
      destroy: () => all.forEach((one) => one.destroy()),
    };
  }
}

export function richTranscriptPage(): Page {
  let ctx: Ctx | null = null;
  const demo = new RichDemo(() => ctx?.redraw());
  return {
    area: 'live',
    group: 'Conversation',
    label: 'review',
    path: 'surfaces/rich-transcript',
    title: 'Rich transcript',
    summary: 'Live tool calls, the thoughts of an agent, a diff with its review and an error with its stack. The package draws them, and they stand on the chat with no box around them.',
    ...history({ '0.5.0': FIRST }),
    rules: [
      'Each part stands on the ground of the chat. Only code has a soft ground, and nothing inside it has another one.',
      'A part never asks for a permission. A call that waits says so, and one quiet link opens the pill of the host.',
      'The live sign becomes the check in the same place, so a person who looks at it sees the end.',
      'A finished group folds away by itself, but never while a person reads one of its rows.',
      'The size of a letter, its colour and the space around it make the order. The weight is 400 or 500.',
      'A colour is a small mark, and a word beside it says the same.',
      'Everything stops for a person who wants less motion, and the end state stays the same.',
    ],
    controls: { findings: { kind: 'toggle' }, lessMotion: { kind: 'toggle' } },
    value: (name, view) => (name === 'findings' ? hasFindings(view) : isStill(view)),
    tools: () => [
      press('play', demo.playing ? 'Pause' : demo.time >= STORY_END ? 'Play again' : 'Play', demo.toggle, { icon: demo.playing ? 'pause' : 'play', kind: 'primary' }),
      press('again', 'Start again', demo.restart, { icon: 'undo', kind: 'quiet' }),
    ],
    stage: () => h('div', { class: 'item as-root', 'data-k': 'rich' }, h('div', { 'data-own': true, 'data-k': 'rich-host', 'data-rich': true })),
    after(stage, next) {
      ctx = next;
      const host = stage.querySelector<HTMLElement>('[data-rich]');
      if (host) demo.mount(host, next.view);
    },
    snippets: () => [{ title: 'Use it from the package', language: 'ts', text: CODE }],
    close() {
      demo.close();
      ctx = null;
    },
  };
}
