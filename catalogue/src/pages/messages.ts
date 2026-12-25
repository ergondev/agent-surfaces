// The thread on three pages: a complete conversation, how a message is delivered, and an approval inside the composer.
import { APPROVAL_LABELS, APPROVAL_STATES, approvalDocument, isApprovalState, type ApprovalState } from '../approval.js';
import { DELIVERY_STATES, pendingOf, type DeliveryEvent, type DeliveryState, type Way } from '../delivery.js';
import { h, type Child } from '../dom.js';
import { MEASURE, MEASURES, measureTokens, type MeasureName } from '../measure.js';
import { FIRST, history, type Ctx, type Page } from '../page.js';
import { ThreadSurfaces } from '../parts.js';
import { mark, p } from '../preview/draw.js';
import { Simulation, WORKING, preset, type Added } from '../simulation.js';
import type { Control } from '../specs.js';
import { mainStory } from '../story.js';
import { MESSAGE_STATES, ThreadWindow, type WindowOptions } from '../thread.js';
import type { View } from '../view.js';

const base = { area: 'live', group: 'Conversation', label: 'review' } as const;

export const MEASURE_CONTROL: Control = { kind: 'choice', options: Object.keys(MEASURES) };
export const measureOf = (view: View): MeasureName => (view.props['measure'] === 'standard' ? 'standard' : 'breakout');

const TITLE = 'Large files stop on a slow network';

export const press = (key: string, label: string, act: () => void, more: { readonly icon?: 'undo' | 'play' | 'pause' | 'repeat' | 'check' | 'close' | 'arrow-up' | 'agent'; readonly kind?: 'primary' | 'quiet'; readonly locked?: boolean } = {}): HTMLElement =>
  p('button', { label, ...more }, { key, on: { press: act } });
const group = (title: string, ...children: Child[]): HTMLElement => h('div', { class: 'bench-group', role: 'group', 'aria-label': title, 'data-k': title }, h('h3', null, title), h('div', { class: 'bench-row' }, children));

const ADD: readonly (readonly [Added, string])[] = [
  ['committed', 'Your message, read'],
  ['agent', 'Agent message'],
  ['sending', 'Sending'],
  ['queued', 'Queued'],
  ['steering_waiting', 'Steering, waiting'],
  ['steering', 'Steering'],
  ['failed', 'Not sent'],
];

export interface DemoOptions extends Omit<WindowOptions, 'part'> {
  /** A new value starts the thread again. Without it, the state of the page does that. */
  readonly key?: (view: View) => string;
  /** The time stands still until a person lets it run, also after a new message. */
  readonly still?: boolean;
  /** Brings the surfaces into the state of the page, each time that the thread starts. */
  readonly prepare?: (parts: ThreadSurfaces, view: View) => void;
  /** The approval in the composer has another state. */
  readonly answered?: () => void;
}

/** A live thread on a page: the simulated agent, its window, the surfaces in its feed, its buttons and what it measured. */
export class ThreadDemo {
  readonly parts: ThreadSurfaces;
  private ctx: Ctx | null = null;
  private sim: Simulation | null = null;
  private window: ThreadWindow | null = null;
  private held: string | null = null;

  constructor(
    readonly id: string,
    /** The start of the thread for one view of the page. */
    private readonly opening: (view: View) => readonly DeliveryEvent[],
    private readonly options: DemoOptions,
  ) {
    this.parts = new ThreadSurfaces(id, { changed: (part) => this.refresh(part), compose: (text) => this.window?.compose(text), answered: options.answered });
  }

  /** The place of the window in a drawing. The window itself stays when the page draws again. */
  place(): HTMLElement {
    return h('div', { class: 'thread as-root', 'data-own': true, 'data-k': 'window', 'data-window': this.id });
  }

  /** Draws the window again, for example when a surface in the feed changed. */
  refresh = (part?: string): void => {
    this.window?.refresh(part);
    this.ctx?.redraw();
  };

  private update = (event: DeliveryEvent | null): void => {
    if (!this.sim) return;
    this.window?.update(this.sim.thread, event);
    // The stream changes ten times in a second, and nothing outside the window depends on it.
    if (event?.type !== 'stream') this.ctx?.redraw();
  };

  private keyOf = (view: View): string => this.options.key?.(view) ?? view.state;

  /** Starts the thread of this view. It stands still until something happens. */
  private load(view: View): void {
    this.held = this.keyOf(view);
    const way = this.sim?.way ?? 'queue';
    this.sim?.stop();
    this.sim = null;
    this.window?.restart();
    this.parts.reset();
    this.options.prepare?.(this.parts, view);
    this.sim = new Simulation(this.update, this.opening(view));
    this.sim.way = way;
    this.update(null);
  }

  restart = (): void => {
    if (this.ctx) this.load(this.ctx.view);
  };

  private set(change: (sim: Simulation) => void): void {
    if (this.sim) change(this.sim);
    this.refresh();
  }

  /** The thread exists before its buttons are drawn. So no button is locked in the first picture and free in the next one. */
  ready(ctx: Ctx): void {
    this.ctx = ctx;
    if (this.held !== this.keyOf(ctx.view)) this.load(ctx.view);
  }

  /** Connects the window to the drawn page. */
  after(stage: HTMLElement, ctx: Ctx): void {
    this.ctx = ctx;
    const root = stage.querySelector<HTMLElement>(`[data-window="${this.id}"]`);
    if (root !== (this.window?.root ?? null)) {
      this.window?.stop();
      const actions = {
        act: (event: DeliveryEvent) => this.sim?.act(event),
        send: (text: string) => {
          if (!this.options.still) this.sim?.play();
          this.sim?.send(text);
        },
        way: () => this.sim?.way ?? 'queue',
        setWay: (way: Way) => this.set((sim) => (sim.way = way)),
      };
      this.window = root ? new ThreadWindow(root, actions, { ...this.options, part: (name) => this.parts.part(name) }) : null;
      if (this.sim) this.window?.update(this.sim.thread, null);
    }
    this.window?.setMeasure(measureOf(ctx.view));
    this.ready(ctx);
  }

  close(): void {
    this.sim?.stop();
    this.parts.stop();
    this.window?.stop();
    this.window = this.sim = this.held = this.ctx = null;
  }

  // -------------------------------------------------------------- the buttons around the window

  private count(state: Added): number {
    return Object.values(this.sim?.thread.messages ?? {}).filter((message) => message.state === state).length;
  }

  /** One button for each state. The message appears where a real one would stand. */
  adders(): HTMLElement {
    return group(
      'Add a message',
      ADD.map(([what, label]) => {
        const count = what === 'agent' ? 0 : this.count(what),
          { shape, tone } = what === 'agent' ? ({ shape: 'square', tone: 'neutral' } as const) : MESSAGE_STATES[what];
        return h('button', { type: 'button', class: 'as-button adder', 'data-kind': 'normal', 'data-k': what, 'data-add': what, onclick: () => this.set((sim) => sim.add(what)) }, mark(shape, tone), h('span', null, label), count > 0 ? h('span', { class: 'as-count' }, count) : null);
      }),
    );
  }

  movers(): HTMLElement {
    const waits = this.sim ? pendingOf(this.sim.thread).length : 0;
    return group(
      'Then',
      press('promote', 'Promote the next one', () => this.set((sim) => sim.promote()), { icon: 'arrow-up', locked: waits === 0 }),
      press('resolve', 'Resolve all', () => this.set((sim) => sim.resolve()), { icon: 'check' }),
      press('clear', 'Clear what waits', () => this.set((sim) => sim.act({ type: 'clear' })), { icon: 'close', locked: waits === 0 }),
      press('again', 'Start again', this.restart, { icon: 'undo' }),
    );
  }

  /** Time stands still at the start, so a person can look at each state. A person who starts it wants to see what the agent writes. */
  clock(): HTMLElement {
    const playing = this.sim?.playing === true;
    return press('play', playing ? 'Hold' : 'Let it run', () => this.set((sim) => (sim.playing ? sim.hold() : this.run(sim))), { icon: playing ? 'pause' : 'play', ...(playing ? {} : { kind: 'primary' }) });
  }

  private run(sim: Simulation): void {
    sim.play();
    this.window?.goLive();
  }

  again(): HTMLElement {
    return press('again', 'Start again', this.restart, { icon: 'undo', kind: 'quiet' });
  }

  times(): HTMLElement {
    return group(
      'Time',
      this.clock(),
      press('five', 'Send 5 rapid follow-ups', () => this.set((sim) => (this.run(sim), sim.burst(5))), { icon: 'repeat' }),
      p('toggle', { on: this.sim?.failNext === true, label: 'Lose the next one' }, { key: 'lose', on: { change: (value) => this.set((sim) => (sim.failNext = value === true)) } }),
    );
  }

  /** What the window measured: how far a row moved because of an event. */
  meter(): HTMLElement {
    const { transcript = 0, events = 0 } = this.window?.jump ?? {};
    return h(
      'p',
      { class: 'meter on-canvas', role: 'status' },
      mark(transcript === 0 ? 'check' : 'cross', transcript === 0 ? 'success' : 'danger'),
      h('strong', null, `Transcript moved by ${transcript} px`),
      h('span', null, events > 0 ? `in ${events} ${events === 1 ? 'event' : 'events'}, measured on each row.` : 'Add a message to measure it.'),
    );
  }

  widths(): { readonly panel: number; readonly prose: number; readonly breakout: number } {
    return this.window?.widths() ?? { panel: 0, prose: 0, breakout: 0 };
  }
}

// ---------------------------------------------------------------- delivery

const STATE_TABLE = (): HTMLElement =>
  p(
    'table',
    { columns: [{ id: 'state', label: 'State' }, { id: 'place', label: 'Where it stands' }, { id: 'meaning', label: 'What it means' }, { id: 'person', label: 'What a person can do' }] },
    {
      name: 'The six states',
      children: DELIVERY_STATES.map((id) => {
        const { shape, tone, name, place, meaning, person } = MESSAGE_STATES[id];
        return h('div', { 'data-row': id }, h('span', { class: 'as-status' }, mark(shape, tone), name), h('span', null, place), h('span', null, meaning), h('span', null, person));
      }),
    },
  );

const DELIVERY_CODE = `type DeliveryState = 'sending' | 'queued' | 'steering_waiting' | 'steering' | 'committed' | 'failed';
type Way = 'queue' | 'steer';

/** A message that waits stands at exactly one place. */
const placeOf = ({ state, way }: { state: DeliveryState; way: Way }) =>
  state === 'committed' ? 'feed'
  : way === 'steer' && state !== 'failed' ? 'feed, directly below the live reply'
  : 'tray above the composer';`;

export function deliveryPage(): Page {
  let asks = false;
  const demo: ThreadDemo = new ThreadDemo('delivery', (view) => preset(view.state), { title: () => TITLE, still: true, ask: () => (asks ? demo.parts.ask() : null) });
  return {
    ...base,
    path: 'messages/delivery',
    title: 'Message delivery',
    summary: 'Put a message into any state, and look where it stands. No row of the transcript moves.',
    ...history({ '0.2.0': 'One large window, six states with their own place, and buttons to build any combination.', '0.1.0': FIRST }),
    rules: [
      'A queued message waits for its own turn. It stands in the quiet tray above the composer.',
      'A message that steers the run stands in the feed, directly below the live reply. It waits there until that reply ends.',
      'A state is a small mark and a few quiet words. It is never a large coloured box.',
      'When the agent reads a message, the same element becomes final. It keeps its place and its size.',
    ],
    states: [{ id: 'normal', label: 'Both that wait' }, { id: 'all', label: 'All six' }, ...DELIVERY_STATES.map((id) => ({ id, label: MESSAGE_STATES[id].name }))],
    controls: { approval: { kind: 'toggle' } },
    value: (_name, view) => view.props['approval'] === 'true',
    panel(ctx) {
      demo.ready(ctx);
      return [demo.adders(), h('div', { class: 'bench-pair', 'data-k': 'pair' }, demo.movers(), demo.times())];
    },
    stage({ view }) {
      asks = view.props['approval'] === 'true';
      return h('div', { class: 'shown' }, demo.meter(), demo.place());
    },
    after(stage, ctx) {
      const was = stage.querySelector('.ask') !== null;
      demo.after(stage, ctx);
      if (was !== asks) demo.refresh();
    },
    below: () =>
      h(
        'section',
        { class: 'doc' },
        h('h2', null, 'The six states'),
        STATE_TABLE(),
        h('h2', null, 'Why nothing jumps'),
        h(
          'ul',
          null,
          h('li', null, 'There is one scroll area with one list. A message that steers the run is a normal row of it, so it needs no second place later.'),
          h('li', null, 'A free zone stands below the live reply. New messages, the tray and an approval use that zone first.'),
          h('li', null, 'While the run reads a message, the next reply already has its line below it. So a message that comes now does not move later.'),
          h('li', null, 'The composer and the tray lie over the end of the feed. When they grow, the feed keeps its size.'),
          h('li', null, 'The view follows the live reply in small steps. When a person scrolls up, it stops, and one press goes back.'),
        ),
      ),
    snippets: () => [
      { title: 'Where a message stands', language: 'ts', text: DELIVERY_CODE },
      { title: 'A waiting message in the feed', language: 'json', text: JSON.stringify({ type: 'stack', props: { gap: 'none', align: 'end' }, children: [{ type: 'text', props: { text: 'Test it with a file above 2 GB too.', tone: 'muted' } }, { type: 'status', props: { kind: 'delivery', value: 'delivered', text: MESSAGE_STATES.steering_waiting.word, tone: 'info' } }] }, null, 2) },
    ],
    close: () => demo.close(),
  };
}

// ---------------------------------------------------------------- the feed and its measure

const measureCss = (): string => {
  const { '--prose': prose, '--breakout': breakout } = measureTokens('breakout');
  return `.feed { container-type: inline-size; }
.feed > * { width: ${prose}; margin-inline: auto; }

/* An artefact, a picture, a table or a chart. */
.feed > [data-wide] { width: ${breakout}; }

@container (max-width: ${MEASURE.narrow}px) {
  .feed > * { width: calc(100cqi - ${MEASURE.edge * 2}px); }
  .feed > [data-wide] { width: calc(100cqi - ${MEASURE.narrowEdge * 2}px); }
}
`;
};

export function transcriptPage(): Page {
  const demo: ThreadDemo = new ThreadDemo('transcript', () => mainStory({ picture: true }), { title: () => TITLE });
  return {
    ...base,
    path: 'surfaces/thread',
    title: 'Thread transcript',
    summary: 'One complete conversation, with every surface where the agent needs it.',
    ...history({
      '0.3.0': 'The findings and the draft stand in the conversation too. The view holds still while a person uses a surface.',
      '0.2.0': 'Artefacts break out of the text column. A switch compares both measures.',
      '0.1.0': FIRST,
    }),
    rules: [
      `The text has ${MEASURE.prose} px, or ${MEASURE.part * 100}% of a smaller panel. That is about 75 letters in a line.`,
      `An artefact, a picture, a table and a chart take ${MEASURE.breakout * 100}% of the panel. The rest stays free on both sides.`,
      'Both columns have one centre line, so the eye does not search for the next row.',
      'While a person uses a surface in the feed, the view holds still. The live reply goes on below it, and one press goes there.',
      'A surface is drawn again only when it changed. So a word of the live reply never touches a field or a menu that is in use.',
      'A surface keeps its height while a person writes, turns to another view or sends. Only a filter or an opened list changes it.',
      'The width follows the panel, never the browser. A narrow panel gives nearly all of its width to both.',
    ],
    controls: { measure: MEASURE_CONTROL },
    value: (_name, view) => measureOf(view),
    tools: (ctx) => [
      p(
        'select',
        { view: 'segments', options: Object.entries(MEASURES).map(([id, label]) => ({ id, label })), value: [measureOf(ctx.view)] },
        { key: 'measure', scope: 'transcript', name: 'Measure', on: { change: (ids) => ctx.go({ props: { ...ctx.view.props, measure: (ids as string[])[0] ?? 'breakout' } }) } },
      ),
      demo.clock(),
      demo.again(),
    ],
    stage() {
      const { panel, prose, breakout } = demo.widths(),
        part = (width: number): string => `${width} px, ${Math.round((width / panel) * 100)}%`;
      return h(
        'div',
        { class: 'shown' },
        h('p', { class: 'meter on-canvas' }, h('strong', null, 'Measured now'), h('span', null, panel ? `Panel ${panel} px. Text ${part(prose)}. Artefact ${part(breakout)}.` : 'The panel is not drawn yet.')),
        demo.place(),
      );
    },
    after: (stage, ctx) => demo.after(stage, ctx),
    below: () => demo.parts.wire.draw(),
    snippets: () => [{ title: 'The two columns of the feed', language: 'css', text: measureCss() }],
    close: () => demo.close(),
  };
}

// ---------------------------------------------------------------- an approval inside the composer

const ASKING: readonly DeliveryEvent[] = [
  ...WORKING.slice(0, 3),
  { type: 'say', text: 'The test storage still holds 14 parts of old uploads. I want to remove them before the next test, and I need your permission for that.' },
  { type: 'stream', text: 'While you decide, I test the repair on a slow network. The first four files arrived, and none of them started again.' },
];

const stateOf = (state: ApprovalState): string => (state === 'pending' ? 'normal' : state);
const askedIn = ({ state }: View): ApprovalState => (isApprovalState(state) ? state : 'pending');

export function approvalPage(): Page {
  let ctx: Ctx | null = null;
  const demo: ThreadDemo = new ThreadDemo('approval', () => ASKING, {
    title: () => TITLE,
    // Another state changes only the pill. The thread stays as it is.
    key: () => 'one',
    prepare: ({ approval }, view) => void (approval.state = askedIn(view)),
    ask: () => demo.parts.ask(),
    // The state row and the approval are one thing, so an answer in the pill also moves the row.
    answered: () => ctx?.go({ state: stateOf(demo.parts.approval.state) }),
  });
  return {
    ...base,
    path: 'surfaces/approval',
    title: 'Composer approval',
    summary: 'A question that needs an answer stands inside the composer pill, where the person writes. It is not a card in the feed.',
    ...history({
      '0.3.0': 'The question and the agent that asks share one line, so more of the conversation stays visible. A key that a person presses in a surface of the feed never answers.',
      '0.2.0': 'The approval moved from a separate card into the composer, with keys and an inspect button.',
      '0.1.0': FIRST,
    }),
    rules: [
      'One action, its exact effect and two answers. The words come from the host, never from the agent that asks.',
      'Inspect shows the exact command before a person decides.',
      'The keys answer only while the field is empty, and never from a surface in the feed. Nobody approves by accident.',
      'The answer stays as one quiet line. The field below it is always free for a message.',
    ],
    states: APPROVAL_STATES.map((id) => ({ id: stateOf(id), label: APPROVAL_LABELS[id] })),
    tools: () => [demo.clock(), press('again', 'Ask again', () => (demo.restart(), demo.parts.approval.set('pending')), { icon: 'undo', kind: 'quiet' })],
    stage: () => demo.place(),
    after(stage, next) {
      ctx = next;
      demo.after(stage, next);
      const state = askedIn(next.view);
      if (state === demo.parts.approval.state) return;
      demo.parts.approval.state = state;
      demo.refresh();
    },
    below: () => demo.parts.wire.draw(),
    snippets: () => [{ title: 'The surface document of the approval', language: 'json', text: JSON.stringify(approvalDocument, null, 2) }],
    close: () => {
      demo.close();
      ctx = null;
    },
  };
}

export type { DeliveryState };
