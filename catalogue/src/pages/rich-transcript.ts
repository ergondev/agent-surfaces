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
  type RichTranscriptView,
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
  batchTriageFixture,
  citationsFixture,
  delegationFixture,
  diffReviewFixture,
  pipelineFixture,
  runPlanFixture,
  structuredErrorFixture,
  thinkingAt,
  thinkingFixture,
  toolCallFixture,
  traceAt,
  usageFixture,
  type BatchTriageScenario,
  type CitationVariant,
  type DiffFindingsFilter,
  type ErrorScenario,
  type PipelineScenario,
  type RunPlanScenario,
  type ThinkingMode,
  type ToolCallScenario,
  type UsageLevel,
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
const readToggle = (view: View, name: string, fallback: boolean): boolean =>
  view.props[name] === undefined ? fallback : view.props[name] === 'true';
const readChoice = <T extends string>(view: View, name: string, allowed: readonly T[], fallback: T): T => {
  const raw = view.props[name];
  return allowed.includes(raw as T) ? (raw as T) : fallback;
};

function attachRichSheets(host: HTMLElement): ShadowRoot {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  // A stylesheet object needs no inline style, so the policy of the page stays strict.
  root.adoptedStyleSheets = [primitives, styles].map((text) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    return sheet;
  });
  return root;
}

function applyMotion(host: HTMLElement, motionEl: HTMLElement | null, still: boolean): void {
  host.toggleAttribute('data-still', still);
  // On the host for the tokens of the page, and inside for the stylesheet of the parts.
  for (const el of [host, motionEl]) {
    if (still) el?.setAttribute('data-as-motion', 'reduced');
    else el?.removeAttribute('data-as-motion');
  }
}

/** Shared shadow-root mount helper for one isolated rich transcript component. */
class SoloRichDemo {
  time = 0;
  playing = false;
  private timer = 0;
  private host: HTMLElement | null = null;
  private rootEl: HTMLElement | null = null;
  private container: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private view: View | null = null;
  private activeKey: string | null = null;
  private instance: RichTranscriptView<unknown> | null = null;

  constructor(
    private readonly spec: {
      readonly timed?: boolean;
      readonly isTimedLive?: (view: View) => boolean;
      readonly keyOf?: (view: View) => string;
      readonly create: (view: View, time: number, say: (text: string) => void) => RichTranscriptView<unknown>;
      readonly update?: (instance: RichTranscriptView<unknown>, view: View, time: number, rootEl: HTMLElement) => void;
    },
    private readonly changed: () => void,
  ) {}

  mount(host: HTMLElement, view: View): void {
    this.view = view;
    const newlyMounted = host !== this.host;
    if (newlyMounted) {
      this.close();
      this.view = view;
      this.host = host;
      const root = attachRichSheets(host);
      this.statusEl = h('p', { class: 'rich-says', role: 'status' });
      this.container = h('div', { class: 'rich-part' });
      this.rootEl = h('div', { class: 'rich rich-solo' }, this.container, this.statusEl);
      root.replaceChildren(this.rootEl);
    }
    applyMotion(host, this.rootEl, isStill(view));
    const shouldRun = Boolean(this.spec.timed && (this.spec.isTimedLive?.(view) ?? false));
    if (shouldRun && newlyMounted) {
      this.start();
    } else if (!shouldRun && this.playing) {
      this.hold();
    } else {
      this.draw();
    }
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
    this.timer = 0;
    this.instance?.destroy();
    this.instance = null;
    this.activeKey = null;
    this.host = null;
    this.rootEl = null;
    this.container = null;
    this.statusEl = null;
    this.view = null;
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
    this.timer = 0;
    this.playing = false;
    this.draw();
    this.changed();
  }

  private draw(): void {
    if (!this.view || !this.container || !this.rootEl || !this.statusEl) return;
    const nextKey = this.spec.keyOf?.(this.view) ?? 'default';
    if (!this.instance || this.activeKey !== nextKey) {
      this.instance?.destroy();
      this.statusEl.textContent = '';
      this.activeKey = nextKey;
      this.instance = this.spec.create(this.view, this.time, (text) => {
        if (this.statusEl) this.statusEl.textContent = text;
      });
      this.container.replaceChildren(this.instance.element);
    }
    this.spec.update?.(this.instance, this.view, this.time, this.rootEl);
  }
}

function makeSoloPage(config: {
  readonly path: string;
  readonly title: string;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly controls: NonNullable<Page['controls']>;
  readonly value: NonNullable<Page['value']>;
  readonly snippet: string;
  readonly timed?: boolean;
  readonly isTimedLive?: (view: View) => boolean;
  readonly keyOf?: (view: View) => string;
  readonly create: (view: View, time: number, say: (text: string) => void) => RichTranscriptView<unknown>;
  readonly update?: (instance: RichTranscriptView<unknown>, view: View, time: number, rootEl: HTMLElement) => void;
}): Page {
  let ctx: Ctx | null = null;
  const demo = new SoloRichDemo(
    {
      ...(config.timed !== undefined ? { timed: config.timed } : {}),
      ...(config.isTimedLive ? { isTimedLive: config.isTimedLive } : {}),
      ...(config.keyOf ? { keyOf: config.keyOf } : {}),
      create: config.create,
      ...(config.update ? { update: config.update } : {}),
    },
    () => ctx?.redraw(),
  );
  return {
    area: 'transcript',
    group: 'Rich transcript',
    label: 'review',
    path: config.path,
    title: config.title,
    summary: config.summary,
    ...history({ '0.5.0': FIRST }),
    rules: config.rules,
    controls: config.controls,
    value: config.value,
    ...(config.timed
      ? {
          tools: (current: Ctx) =>
            (config.isTimedLive?.(current.view) ?? false)
              ? [
                  press('play', demo.playing ? 'Pause' : demo.time >= STORY_END ? 'Play again' : 'Play', demo.toggle, { icon: demo.playing ? 'pause' : 'play', kind: 'primary' }),
                  press('again', 'Start again', demo.restart, { icon: 'undo', kind: 'quiet' }),
                ]
              : null,
        }
      : {}),
    stage: () => h('div', { class: 'item as-root', 'data-k': 'rich' }, h('div', { 'data-own': true, 'data-k': 'rich-host', 'data-rich': true })),
    after(stage, next) {
      ctx = next;
      const host = stage.querySelector<HTMLElement>('[data-rich]');
      if (host) demo.mount(host, next.view);
    },
    snippets: () => [{ title: 'Use it from the package', language: 'ts', text: config.snippet }],
    close() {
      demo.close();
      ctx = null;
    },
  };
}

/** The composed overview page showing all rich transcript parts together with dividers and solo-page links. */
class RichDemo {
  time = 0;
  playing = false;
  private timer = 0;
  private host: HTMLElement | null = null;
  private motion: HTMLElement | null = null;
  private views: { draw(view: View): void; destroy(): void } | null = null;
  private play: HTMLButtonElement | null = null;
  private view: View | null = null;
  private ctx: Ctx | null = null;
  private soloLinks: Array<{ el: HTMLAnchorElement; path: string }> = [];

  constructor(private readonly changed: () => void) {}

  mount(host: HTMLElement, next: Ctx): void {
    this.ctx = next;
    this.view = next.view;
    if (host !== this.host) {
      this.close();
      this.ctx = next;
      this.view = next.view;
      this.host = host;
      this.build(host, (path) => next.href(path));
      this.start();
    }
    for (const link of this.soloLinks) {
      link.el.href = next.href(link.path);
    }
    applyMotion(host, this.motion, isStill(next.view));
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
    this.timer = 0;
    this.views?.destroy();
    this.views = this.host = this.motion = this.play = this.view = this.ctx = null;
    this.soloLinks = [];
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
    this.timer = 0;
    this.playing = false;
    this.draw();
    this.changed();
  }

  private draw(): void {
    if (this.view) this.views?.draw(this.view);
    if (this.play) this.play.textContent = this.playing ? 'Pause' : this.time >= STORY_END ? 'Play again' : 'Play';
  }

  private build(host: HTMLElement, href: (path: string) => string): void {
    const root = attachRichSheets(host);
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
    const soloLink = (path: string): HTMLElement => {
      const el = h(
        'a',
        {
          class: 'rich-open',
          href: href(path),
          onclick: (e: MouseEvent) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
              e.preventDefault();
              this.ctx?.go({ path });
            }
          },
        },
        'Open alone',
      ) as HTMLAnchorElement;
      this.soloLinks.push({ el, path });
      return el;
    };
    const part = (id: string, title: string, line: string, targetPath: string, ...children: (Node | null)[]): HTMLElement =>
      h(
        'section',
        { class: 'rich-part', 'aria-label': title, 'data-part': id },
        h(
          'div',
          { class: 'rich-head' },
          h('h2', null, title),
          h('div', null, id === 'thinking' ? [this.play, again] : null, soloLink(targetPath)),
        ),
        h('p', { class: 'rich-line' }, line),
        children,
      );
    this.motion = h(
      'div',
      { class: 'rich' },
      part('thinking', 'Thinking', 'One line says what the agent does now. At the end it says how long that took.', 'transcript/thinking', thinking.element),
      part('trace', 'Tool calls', 'Each call is one row. After the last one, the group folds into one line.', 'transcript/tool-calls', live.element),
      part('waiting', 'A call that waits', 'The row only says that it waits. The answer stands in the pill of the host.', 'transcript/tool-calls', waiting.element, says),
      part('mixed', 'A trace from the history', 'It opens folded, and says at once that one call failed.', 'transcript/tool-calls', mixed.element),
      part('delegation', 'Delegation run and swimlanes', 'Parallel agent lanes with shared-axis timeline, handoffs, and replay controls.', 'transcript/delegation', delegation.element, delegationSays),
      part('plan', 'Run plan', 'Horizontal step rail collapsing to a vertical list. Gate steps route to the pill.', 'transcript/run-plan', plan.element, planSays),
      part('usage', 'Context window and cost', 'Segmented proportional bar with compaction threshold hairline and expandable breakdown.', 'transcript/usage-meter', usage.element),
      part('citations', 'Citations and sources', 'Inline source chips cross-highlight quotes and extracted fields with safe URLs.', 'transcript/citations', citations.element),
      part('pipeline', 'Release / CI gate pipeline', 'Per-gate rows with duration bars and commit SHA chip. Passing gates fold away; sign-off routes to the pill.', 'transcript/release-pipeline', pipeline.element, pipelineSays),
      part('batch', 'Batch triage and findings', 'Four equal-height summary tiles over a sortable, expandable findings table.', 'transcript/batch-triage', batch.element, batchSays),
      part('review', 'Diff and review', 'Open a finding to mark its line.', 'transcript/diff-review', review.element),
      part('error', 'Structured error', 'What failed, the command and its exit code. The stack waits behind one press.', 'transcript/structured-error', failure.element, errorSays),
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
      if (host) demo.mount(host, next);
    },
    snippets: () => [{ title: 'Use it from the package', language: 'ts', text: CODE }],
    close() {
      demo.close();
      ctx = null;
    },
  };
}

const THINKING_MODES: readonly ThinkingMode[] = ['live', 'done'];
const TOOL_SCENARIOS: readonly ToolCallScenario[] = ['live', 'awaiting_approval', 'mixed_history', 'all_passed'];
const RUN_PLAN_SCENARIOS: readonly RunPlanScenario[] = ['in_progress', 'gate_waiting', 'all_done', 'failed_step'];
const USAGE_LEVELS: readonly UsageLevel[] = ['normal', 'near_compaction', 'over_limit'];
const CITATION_VARIANTS: readonly CitationVariant[] = ['full', 'minimal', 'blocked_url'];
const PIPELINE_SCENARIOS: readonly PipelineScenario[] = ['waiting_signoff', 'all_passed', 'failed_gate', 'running'];
const BATCH_SCENARIOS: readonly BatchTriageScenario[] = ['mixed', 'critical_only', 'empty_clean'];
const DIFF_FILTERS: readonly DiffFindingsFilter[] = ['all', 'critical_only', 'none'];
const ERROR_SCENARIOS: readonly ErrorScenario[] = ['command_failed', 'timeout', 'no_stack'];

/** Ten dedicated catalogue pages, one per rich transcript component. */
export function richTranscriptPages(): readonly Page[] {
  let lastShowBreakdown: boolean | null = null;
  let runningAnchorMs: number | null = null;
  const getPipelineFixture = (scenario: PipelineScenario) => {
    if (scenario === 'running') {
      runningAnchorMs ??= Date.now();
      return pipelineFixture(scenario, runningAnchorMs);
    }
    runningAnchorMs = null;
    return pipelineFixture(scenario);
  };
  return [
    makeSoloPage({
      path: 'transcript/thinking',
      title: 'Thinking status',
      summary: 'One line says what the agent does now. At the end it says how long that took, and keeps optional thoughts behind one disclosure.',
      rules: [
        'One live mark turns in place and becomes a check when thinking ends.',
        'Thoughts stay hidden until a person opens them.',
        'Without thoughts, there is no empty disclosure control.',
      ],
      controls: {
        mode: { kind: 'choice', options: THINKING_MODES },
        showThoughts: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'mode'
          ? readChoice(view, 'mode', THINKING_MODES, 'live')
          : name === 'showThoughts'
            ? readToggle(view, 'showThoughts', true)
            : isStill(view),
      timed: true,
      isTimedLive: (view) => readChoice(view, 'mode', THINKING_MODES, 'live') === 'live',
      create: (view, time) =>
        renderThinkingStatus(
          thinkingFixture(time, readChoice(view, 'mode', THINKING_MODES, 'live'), readToggle(view, 'showThoughts', true)),
        ) as RichTranscriptView<unknown>,
      update: (instance, view, time) =>
        instance.update(
          thinkingFixture(time, readChoice(view, 'mode', THINKING_MODES, 'live'), readToggle(view, 'showThoughts', true)),
        ),
      snippet: `import { renderThinkingStatus } from '@ergondev/agent-surfaces/web';

const thinking = renderThinkingStatus({
  id: 'thinking',
  state: 'thinking',
  phase: 'Reading files',
  elapsedMs: 1200,
  thoughts: ['Checking the retry offset before editing.'],
});
feed.append(thinking.element);`,
    }),
    makeSoloPage({
      path: 'transcript/tool-calls',
      title: 'Tool call trace',
      summary: 'Each tool call is one hairline row. Finished traces fold into a single summary line; calls awaiting approval route strictly to the host pill.',
      rules: [
        'Zero inline approval buttons: waiting calls only offer a quiet link to the host pill.',
        'Running calls count elapsed time in place with no layout jump.',
        'History traces with failures open folded and surface the failure count immediately.',
      ],
      controls: {
        scenario: { kind: 'choice', options: TOOL_SCENARIOS },
        showPillLink: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'scenario'
          ? readChoice(view, 'scenario', TOOL_SCENARIOS, 'live')
          : name === 'showPillLink'
            ? readToggle(view, 'showPillLink', true)
            : isStill(view),
      timed: true,
      isTimedLive: (view) => readChoice(view, 'scenario', TOOL_SCENARIOS, 'live') === 'live',
      keyOf: (view) => String(readToggle(view, 'showPillLink', true)),
      create: (view, time, say) => {
        const showPill = readToggle(view, 'showPillLink', true);
        return renderToolCallTrace(toolCallFixture(time, readChoice(view, 'scenario', TOOL_SCENARIOS, 'live')), {
          ...(showPill ? { onOpenPill: (callId) => say(`The host opened its pill at call ${callId}.`) } : {}),
        }) as RichTranscriptView<unknown>;
      },
      update: (instance, view, time) =>
        instance.update(toolCallFixture(time, readChoice(view, 'scenario', TOOL_SCENARIOS, 'live'))),
      snippet: CODE,
    }),
    makeSoloPage({
      path: 'transcript/delegation',
      title: 'Delegation run',
      summary: 'Parallel agent lane cards with shared-axis swimlanes, handoff markers, and interactive replay controls.',
      rules: [
        'All parallel agent lanes share one horizontal time axis.',
        'Waiting or blocked agents route to the host pill with zero inline approvals.',
        'Handoffs drop cleanly when either endpoint lane is filtered out.',
      ],
      controls: {
        showReplay: { kind: 'toggle' },
        showHandoffs: { kind: 'toggle' },
        includeWaiting: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'lessMotion'
          ? isStill(view)
          : readToggle(view, name, true),
      create: (view, _time, say) =>
        renderDelegationRun(
          delegationFixture(readToggle(view, 'showHandoffs', true), readToggle(view, 'includeWaiting', true)),
          { onOpenPill: (agentId) => say(`The host opened its pill for ${agentId}.`) },
        ) as RichTranscriptView<unknown>,
      update: (instance, view, _time, rootEl) => {
        rootEl.setAttribute('data-hide-replay', String(!readToggle(view, 'showReplay', true)));
        instance.update(
          delegationFixture(readToggle(view, 'showHandoffs', true), readToggle(view, 'includeWaiting', true)),
        );
      },
      snippet: `import { renderDelegationRun } from '@ergondev/agent-surfaces/web';

const run = renderDelegationRun(delegationData, {
  onOpenPill: (agentId) => pill.open(agentId),
});
feed.append(run.element);`,
    }),
    makeSoloPage({
      path: 'transcript/run-plan',
      title: 'Run plan',
      summary: 'Horizontal step hairline rail on wide viewports that collapses to a vertical list when narrow. Gate steps route to the host pill.',
      rules: [
        'Every step shows a shape mark and a plain status word.',
        'Gate steps never render inline Approve or Reject buttons.',
        'Width changes adapt through container queries with zero horizontal overflow.',
      ],
      controls: {
        scenario: { kind: 'choice', options: RUN_PLAN_SCENARIOS },
        showPillLink: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'scenario'
          ? readChoice(view, 'scenario', RUN_PLAN_SCENARIOS, 'in_progress')
          : name === 'showPillLink'
            ? readToggle(view, 'showPillLink', true)
            : isStill(view),
      keyOf: (view) => String(readToggle(view, 'showPillLink', true)),
      create: (view, _time, say) => {
        const showPill = readToggle(view, 'showPillLink', true);
        return renderRunPlan(runPlanFixture(readChoice(view, 'scenario', RUN_PLAN_SCENARIOS, 'in_progress')), {
          ...(showPill ? { onOpenPill: (stepId) => say(`The host opened its pill for step ${stepId}.`) } : {}),
        }) as RichTranscriptView<unknown>;
      },
      update: (instance, view) =>
        instance.update(runPlanFixture(readChoice(view, 'scenario', RUN_PLAN_SCENARIOS, 'in_progress'))),
      snippet: `import { renderRunPlan } from '@ergondev/agent-surfaces/web';

const plan = renderRunPlan(planData, {
  onOpenPill: (stepId) => pill.open(stepId),
});
feed.append(plan.element);`,
    }),
    makeSoloPage({
      path: 'transcript/usage-meter',
      title: 'Context & usage meter',
      summary: 'Segmented proportional bar for token usage with a compaction threshold hairline, optional cost readout, and expandable breakdown.',
      rules: [
        'Always pairs token counts with the limit rather than a bare percentage.',
        'Compaction threshold stays visible on the bar as a hairline mark.',
        'Over-limit totals clamp visually inside the track with zero overflow.',
      ],
      controls: {
        level: { kind: 'choice', options: USAGE_LEVELS },
        showCost: { kind: 'toggle' },
        showBreakdown: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'level'
          ? readChoice(view, 'level', USAGE_LEVELS, 'normal')
          : name === 'showCost'
            ? readToggle(view, 'showCost', true)
            : name === 'showBreakdown'
              ? readToggle(view, 'showBreakdown', true)
              : isStill(view),
      create: (view) => {
        lastShowBreakdown = null;
        return renderUsageMeter(
          usageFixture(
            readChoice(view, 'level', USAGE_LEVELS, 'normal'),
            readToggle(view, 'showCost', true),
            readToggle(view, 'showBreakdown', true),
          ),
        ) as RichTranscriptView<unknown>;
      },
      update: (instance, view) => {
        const showBreakdown = readToggle(view, 'showBreakdown', true);
        instance.update(
          usageFixture(
            readChoice(view, 'level', USAGE_LEVELS, 'normal'),
            readToggle(view, 'showCost', true),
            showBreakdown,
          ),
        );
        if (showBreakdown !== lastShowBreakdown) {
          lastShowBreakdown = showBreakdown;
          const toggle = instance.element.querySelector<HTMLButtonElement>('.as-rt-usage-head');
          if (toggle && (toggle.getAttribute('aria-expanded') === 'true') !== showBreakdown) {
            toggle.click();
          }
        }
      },
      snippet: `import { renderUsageMeter } from '@ergondev/agent-surfaces/web';

const usage = renderUsageMeter({
  id: 'usage-main',
  limitTokens: 128_000,
  compactAtTokens: 96_000,
  totalCostUsd: 0.18,
  segments: [{ id: 'files', label: 'Attached files', tokens: 29_500, slot: 3 }],
});
feed.append(usage.element);`,
    }),
    makeSoloPage({
      path: 'transcript/citations',
      title: 'Citations & sources',
      summary: 'Inline citation chips that cross-highlight quotes and optional extracted fields. Unsafe URL schemes stay inert and readable.',
      rules: [
        'Unsafe URL schemes such as javascript: never become clickable links.',
        'Overflow sources fold behind a single counter chip.',
        'Extracted fields cross-highlight their matched source chip on focus or hover.',
      ],
      controls: {
        variant: { kind: 'choice', options: CITATION_VARIANTS },
        showExtracted: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'variant'
          ? readChoice(view, 'variant', CITATION_VARIANTS, 'full')
          : name === 'showExtracted'
            ? readToggle(view, 'showExtracted', true)
            : isStill(view),
      create: (view) =>
        renderCitationStrip(
          citationsFixture(readChoice(view, 'variant', CITATION_VARIANTS, 'full'), readToggle(view, 'showExtracted', true)),
        ) as RichTranscriptView<unknown>,
      update: (instance, view) =>
        instance.update(
          citationsFixture(readChoice(view, 'variant', CITATION_VARIANTS, 'full'), readToggle(view, 'showExtracted', true)),
        ),
      snippet: `import { renderCitationStrip } from '@ergondev/agent-surfaces/web';

const citations = renderCitationStrip(citationData);
feed.append(citations.element);`,
    }),
    makeSoloPage({
      path: 'transcript/release-pipeline',
      title: 'Release / CI pipeline',
      summary: 'Per-gate rows with proportional duration bars, commit SHA chip, and live rollup. Passing gates fold away while sign-off gates route to the pill.',
      rules: [
        'Passing gates collapse into a summary line while active, failed, or waiting gates stay open.',
        'Sign-off gates never render inline approval controls.',
        'External run links pass through safe URL sanitisation.',
      ],
      controls: {
        scenario: { kind: 'choice', options: PIPELINE_SCENARIOS },
        showPillLink: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'scenario'
          ? readChoice(view, 'scenario', PIPELINE_SCENARIOS, 'waiting_signoff')
          : name === 'showPillLink'
            ? readToggle(view, 'showPillLink', true)
            : isStill(view),
      keyOf: (view) => String(readToggle(view, 'showPillLink', true)),
      create: (view, _time, say) => {
        runningAnchorMs = null;
        const showPill = readToggle(view, 'showPillLink', true);
        return renderReleasePipeline(getPipelineFixture(readChoice(view, 'scenario', PIPELINE_SCENARIOS, 'waiting_signoff')), {
          ...(showPill ? { onOpenPill: (gateId) => say(`The host opened its pill for gate ${gateId}.`) } : {}),
        }) as RichTranscriptView<unknown>;
      },
      update: (instance, view) =>
        instance.update(getPipelineFixture(readChoice(view, 'scenario', PIPELINE_SCENARIOS, 'waiting_signoff'))),
      snippet: `import { renderReleasePipeline } from '@ergondev/agent-surfaces/web';

const pipeline = renderReleasePipeline(pipelineData, {
  onOpenPill: (gateId) => pill.open(gateId),
});
feed.append(pipeline.element);`,
    }),
    makeSoloPage({
      path: 'transcript/batch-triage',
      title: 'Batch triage & findings',
      summary: 'Four equal-height summary tiles over a sortable, expandable findings table. Items needing a decision route to the host pill.',
      rules: [
        'Summary tiles keep equal height across single-line and wrapped labels.',
        'Row details expand in place using native disclosure semantics.',
        'Empty clean runs show a clear zero-findings state with intact summary tiles.',
      ],
      controls: {
        scenario: { kind: 'choice', options: BATCH_SCENARIOS },
        showPillLink: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'scenario'
          ? readChoice(view, 'scenario', BATCH_SCENARIOS, 'mixed')
          : name === 'showPillLink'
            ? readToggle(view, 'showPillLink', true)
            : isStill(view),
      keyOf: (view) => String(readToggle(view, 'showPillLink', true)),
      create: (view, _time, say) => {
        const showPill = readToggle(view, 'showPillLink', true);
        return renderBatchTriage(batchTriageFixture(readChoice(view, 'scenario', BATCH_SCENARIOS, 'mixed')), {
          ...(showPill ? { onOpenPill: (findingId) => say(`The host opened its pill for finding ${findingId}.`) } : {}),
        }) as RichTranscriptView<unknown>;
      },
      update: (instance, view) =>
        instance.update(batchTriageFixture(readChoice(view, 'scenario', BATCH_SCENARIOS, 'mixed'))),
      snippet: `import { renderBatchTriage } from '@ergondev/agent-surfaces/web';

const batch = renderBatchTriage(batchData, {
  onOpenPill: (findingId) => pill.open(findingId),
});
feed.append(batch.element);`,
    }),
    makeSoloPage({
      path: 'transcript/diff-review',
      title: 'Diff & review block',
      summary: 'Unified diff with severity-marked review findings. Opening a finding highlights its target line in the diff.',
      rules: [
        'Only the code block uses a soft ground; findings sit directly on the transcript surface.',
        'Severity uses both a mark and a text label.',
        'With no findings, the block renders cleanly as a plain diff.',
      ],
      controls: {
        findings: { kind: 'choice', options: DIFF_FILTERS },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'findings'
          ? readChoice(view, 'findings', DIFF_FILTERS, 'all')
          : isStill(view),
      create: (view) =>
        renderDiffReviewBlock(diffReviewFixture(readChoice(view, 'findings', DIFF_FILTERS, 'all'))) as RichTranscriptView<unknown>,
      update: (instance, view) =>
        instance.update(diffReviewFixture(readChoice(view, 'findings', DIFF_FILTERS, 'all'))),
      snippet: `import { renderDiffReviewBlock } from '@ergondev/agent-surfaces/web';

const review = renderDiffReviewBlock({
  id: 'queue',
  path: 'src/upload/queue.ts',
  diff: unifiedDiff,
  findings: [{ id: 'zero', severity: 'critical', title: 'Handle undefined offset', line: 9 }],
});
feed.append(review.element);`,
    }),
    makeSoloPage({
      path: 'transcript/structured-error',
      title: 'Structured error',
      summary: 'Concise failure summary with command, exit code, optional retry action, and ANSI stack trace behind one disclosure.',
      rules: [
        'Stack traces stay collapsed behind one press so transcripts remain scannable.',
        'Exit code and failing command render inline in monospace tabular numerals.',
        'Retry only renders when the host supplies onRetry or a safe retryHref.',
      ],
      controls: {
        scenario: { kind: 'choice', options: ERROR_SCENARIOS },
        allowRetry: { kind: 'toggle' },
        lessMotion: { kind: 'toggle' },
      },
      value: (name, view) =>
        name === 'scenario'
          ? readChoice(view, 'scenario', ERROR_SCENARIOS, 'command_failed')
          : name === 'allowRetry'
            ? readToggle(view, 'allowRetry', true)
            : isStill(view),
      keyOf: (view) => String(readToggle(view, 'allowRetry', true)),
      create: (view, _time, say) => {
        const allowRetry = readToggle(view, 'allowRetry', true);
        return renderStructuredError(structuredErrorFixture(readChoice(view, 'scenario', ERROR_SCENARIOS, 'command_failed')), {
          ...(allowRetry ? { onRetry: (errorId) => say(`The host runs ${errorId} again.`) } : {}),
        }) as RichTranscriptView<unknown>;
      },
      update: (instance, view) =>
        instance.update(structuredErrorFixture(readChoice(view, 'scenario', ERROR_SCENARIOS, 'command_failed'))),
      snippet: `import { renderStructuredError } from '@ergondev/agent-surfaces/web';

const error = renderStructuredError(errorData, {
  onRetry: (errorId) => rerun(errorId),
});
feed.append(error.element);`,
    }),
  ];
}
