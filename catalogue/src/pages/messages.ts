// Message delivery: every state of a message to a busy agent, in both layouts, with a live simulation that measures each move.
import { DELIVERY_STATES, type DeliveryEvent, type DeliveryState, type Thread, type Way } from '../delivery.js';
import { h, type Child } from '../dom.js';
import { FIRST, VERSION, type Ctx, type Page } from '../page.js';
import { mark, p } from '../preview/draw.js';
import { MESSAGE_STATES, Simulation, ThreadPane, frozen, type Layout } from '../thread.js';

export const LAYOUTS: Readonly<Record<Layout, { readonly title: string; readonly note: string }>> = {
  tray: { title: 'Tray above the composer', note: 'Always in view, also when you read further up. After four, the tray scrolls.' },
  anchored: { title: 'Anchored below the reply', note: 'A waiting message already stands where it will stay. After four, their own list scrolls.' },
};
const NAMES = Object.keys(LAYOUTS) as Layout[];

/** Where a thread starts. No events: the demo thread of the simulation. */
export interface Opening {
  readonly events?: readonly DeliveryEvent[];
  readonly start?: Thread;
}

/** A live thread on a page: the simulation, its panes, its buttons and what it measured. */
export class ThreadDemo {
  private ctx: Ctx | null = null;
  private sim: Simulation | null = null;
  private held: string | null = null;
  private readonly panes = new Map<Layout, ThreadPane>();

  constructor(
    private readonly open: (state: string) => Opening,
    private readonly part?: (id: string) => HTMLElement,
  ) {}

  get sent(): number {
    return this.sim?.sent ?? 0;
  }

  /** How far a row moved because of an event, in pixels. */
  moved(kind: 'transcript' | 'waiting', layout?: Layout): number {
    return Math.max(0, ...[...this.panes].filter(([name]) => layout === undefined || name === layout).map(([, pane]) => pane.jump[kind]));
  }

  /** Draws the panes again, for example when a surface in the transcript changed. */
  refresh = (): void => this.update(null);

  private update = (event: DeliveryEvent | null): void => {
    if (!this.sim) return;
    for (const pane of this.panes.values()) pane.update(this.sim.thread, event);
    // The stream changes ten times in a second, and nothing outside the panes depends on it.
    if (event?.type !== 'stream') this.ctx?.redraw();
  };

  /** A state from the address starts a new thread that stands still. Any press on it lets the time run. */
  private load(state: string): void {
    this.held = state;
    this.sim?.stop();
    for (const pane of this.panes.values()) pane.restart();
    const { events, start } = this.open(state);
    const { way } = this.sim ?? { way: 'queue' as Way };
    this.sim = new Simulation(this.update, events, start);
    this.sim.way = way;
    this.update(null);
  }

  private run(act: (sim: Simulation) => void): void {
    if (!this.sim) return;
    this.sim.play();
    act(this.sim);
  }

  private set(change: (sim: Simulation) => void): void {
    if (this.sim) change(this.sim);
    this.ctx?.redraw();
  }

  tools(): Child {
    const { way = 'queue', failNext = false, playing = false } = this.sim ?? {};
    return [
      p('button', { label: 'Send a follow-up', kind: 'primary', icon: 'send' }, { key: 'one', on: { press: () => this.run((sim) => sim.send()) } }),
      p('button', { label: 'Send 5 rapid follow-ups', icon: 'repeat' }, { key: 'five', on: { press: () => this.run((sim) => sim.burst(5)) } }),
      p(
        'select',
        { view: 'segments', options: [{ id: 'queue', label: 'Queue' }, { id: 'steer', label: 'Steer' }], value: [way] },
        { key: 'way', name: 'How to send', on: { change: (value) => this.set((sim) => (sim.way = (value as Way[])[0] ?? 'queue')) } },
      ),
      p('toggle', { on: failNext, label: 'Lose the next one' }, { key: 'lose', on: { change: (value) => this.set((sim) => (sim.failNext = value === true)) } }),
      p('button', { label: playing ? 'Hold' : 'Let it run', icon: playing ? 'pause' : 'play', kind: 'quiet' }, { key: 'play', on: { press: () => this.set((sim) => (sim.playing ? (sim.playing = false) : sim.play())) } }),
      p('button', { label: 'Start again', icon: 'undo', kind: 'quiet' }, { key: 'again', on: { press: () => this.load(this.held ?? 'normal') } }),
    ];
  }

  /** Connects the panes to the drawn page. */
  after(stage: HTMLElement, ctx: Ctx): void {
    this.ctx = ctx;
    for (const layout of NAMES) {
      const root = stage.querySelector<HTMLElement>(`[data-pane="${layout}"]`);
      if (!root) {
        this.panes.get(layout)?.stop();
        this.panes.delete(layout);
      } else if (!this.panes.has(layout)) {
        const actions = { act: (event: DeliveryEvent) => this.run((sim) => sim.act(event)), send: (text: string) => this.run((sim) => sim.send(text)) };
        const pane = new ThreadPane(root, layout, actions, this.part);
        this.panes.set(layout, pane);
        if (this.sim) pane.update(this.sim.thread, null);
      }
    }
    if (this.held !== ctx.view.state) this.load(ctx.view.state);
  }

  close(): void {
    this.sim?.stop();
    for (const pane of this.panes.values()) pane.stop();
    this.panes.clear();
    this.sim = null;
    this.held = null;
    this.ctx = null;
  }
}

export const pane = (layout: Layout): HTMLElement => h('div', { class: 'thread as-root', 'data-own': true, 'data-pane': layout });

export function deliveryPage(): Page {
  const demo = new ThreadDemo((state) => (DELIVERY_STATES.includes(state as DeliveryState) ? { events: [], start: frozen(state as DeliveryState) } : {}));
  return {
    path: 'messages/delivery',
    title: 'Message delivery',
    group: 'Messages',
    summary: 'What a person sees after they send a message to an agent that is still busy. Five states, two layouts and no jump.',
    version: VERSION,
    label: 'review',
    changes: FIRST,
    states: [{ id: 'normal', label: 'All states' }, ...DELIVERY_STATES.map((id) => ({ id, label: id.charAt(0).toUpperCase() + id.slice(1) }))],
    controls: { layout: { kind: 'choice', options: ['both', ...NAMES] } },
    value: (_name, view) => view.props['layout'] ?? 'both',
    tools: () => demo.tools(),

    stage({ view }) {
      const only = view.props['layout'],
        moved = demo.moved('transcript');
      return h(
        'div',
        { class: 'blocks' },
        h(
          'p',
          { class: 'meter on-canvas' },
          mark(moved === 0 ? 'check' : 'cross', moved === 0 ? 'success' : 'danger'),
          h('strong', null, `Transcript moved by ${moved} px`),
          h('span', null, demo.sent ? `after ${demo.sent} ${demo.sent === 1 ? 'message' : 'messages'}. Each row is measured before and after each event.` : 'Send a follow-up, and this line measures each row before and after it.'),
        ),
        h(
          'div',
          { class: 'threads' },
          NAMES.filter((layout) => only !== 'tray' && only !== 'anchored' ? true : only === layout).map((layout) =>
            h(
              'section',
              { class: 'thread-column', 'data-k': layout, 'aria-label': LAYOUTS[layout].title },
              h('h3', { class: 'as-heading on-canvas' }, LAYOUTS[layout].title),
              h('p', { class: 'as-caption on-canvas' }, LAYOUTS[layout].note),
              pane(layout),
              h('p', { class: 'as-caption on-canvas' }, demo.moved('waiting', layout) === 0 ? 'No waiting message moved when a new one came.' : `A new message moved the other waiting ones by one row, ${demo.moved('waiting', layout)} px.`),
            ),
          ),
        ),
      );
    },

    after: (stage, ctx) => demo.after(stage, ctx),

    below: () =>
      h(
        'section',
        { class: 'doc' },
        h('h2', null, 'The five states'),
        p(
          'table',
          { columns: [{ id: 'state', label: 'State' }, { id: 'meaning', label: 'What it means' }, { id: 'person', label: 'What a person can do' }] },
          {
            name: 'The five states',
            children: DELIVERY_STATES.map((id) => {
              const { shape, tone, word, meaning, person } = MESSAGE_STATES[id];
              return h('div', { 'data-row': id }, h('span', { class: 'as-status' }, mark(shape, tone), word), h('span', null, meaning), h('span', null, person));
            }),
          },
        ),
        h('h2', null, 'Why nothing jumps'),
        h(
          'ul',
          null,
          h('li', null, 'The transcript keeps a free zone of a fixed height below the live reply. A message that waits uses only that zone, so the length of the transcript does not change.'),
          h('li', null, 'The transcript grows only at its end. A message gets its final place when the agent starts to read it, and never before.'),
          h('li', null, 'The agent reads the messages in the order in which they stand on the screen. Only a person changes that order. A failed message keeps its place, and the agent reads the next one.'),
          h('li', null, 'The view follows the live reply in small steps. When a person scrolls up, it stops, and one press goes back.'),
        ),
      ),

    close: () => demo.close(),
  };
}
