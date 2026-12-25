// A thread with a busy agent, in the two layouts for messages that wait. The model in delivery.ts decides the order, and this file only draws it.
//
// Why nothing jumps: the scroll area always has the same height, and it keeps a free zone of a fixed height below the live
// reply. The messages that wait use only that zone, so a new one changes no position and no length in the transcript.
import type { ToneV1 } from '../../src/contracts/index.js';
import { activeReply, deliver, emptyThread, pendingOf, placeInLine, type DeliveryEvent, type DeliveryState, type Thread, type UserMessage, type Way } from './delivery.js';
import { h, render, type Child } from './dom.js';
import { icon, mark, p } from './preview/draw.js';
import type { StatusShape } from './preview/statuses.js';

export type Layout = 'tray' | 'anchored';

export const MESSAGE_STATES: Readonly<Record<DeliveryState, { readonly word: string; readonly shape: StatusShape; readonly tone: ToneV1; readonly meaning: string; readonly person: string }>> = {
  sending: { word: 'Sending', shape: 'ring', tone: 'progress', meaning: 'The message is on its way. The host does not have it yet.', person: 'Nothing to do. It keeps its place in the line.' },
  queued: { word: 'Queued', shape: 'half', tone: 'info', meaning: 'The host has it. The agent reads it after the active reply.', person: 'Steer the run with it, or remove it.' },
  steering: { word: 'Steering', shape: 'diamond', tone: 'warning', meaning: 'The active run took it, and reads it at its next step.', person: 'Remove it before the next step.' },
  committed: { word: 'In turn', shape: 'check', tone: 'success', meaning: 'It is bound to a turn, and its place in the transcript is final.', person: 'Reply to it, or quote it.' },
  failed: { word: 'Not sent', shape: 'cross', tone: 'danger', meaning: 'The host refused it, or the connection was lost. It keeps its text and its place.', person: 'Send it again, or remove it.' },
};

export interface ThreadActions {
  readonly act: (event: DeliveryEvent) => void;
  readonly send: (text: string) => void;
}

const miniButton = (key: string, label: string, face: Child, press: () => void): HTMLElement =>
  h('button', { type: 'button', class: 'mini', 'data-k': key, title: label, 'aria-label': label, onclick: press }, face);

function actionsOf(message: UserMessage, { act }: ThreadActions): Child {
  const { id, state } = message;
  return [
    state === 'queued' ? miniButton('steer', 'Steer the active run with this message', 'Steer', () => act({ type: 'steer', id })) : null,
    state === 'failed' ? miniButton('retry', 'Send this message again', icon('refresh'), () => act({ type: 'retry', id })) : null,
    state === 'committed' || state === 'sending' ? null : miniButton('discard', 'Remove this message', icon('close'), () => act({ type: 'discard', id })),
  ];
}

function detailOf(message: UserMessage, place: number | null): string {
  if (message.state === 'committed') return '';
  if (message.state === 'failed') return message.error ?? '';
  if (message.state === 'steering') return 'read at the next step';
  if (message.state === 'sending') return 'the host does not have it yet';
  return place === 1 ? 'waiting for the reply' : `number ${place ?? '?'} in the line`;
}

const word = (message: UserMessage): string =>
  message.state === 'committed' ? `${MESSAGE_STATES.committed.word} ${message.turn ?? ''}` : MESSAGE_STATES[message.state].word;

/** A message in the transcript column. A grey bubble waits, and a bubble in the accent colour has its final place. Both have the same size. */
export function bubble(message: UserMessage, place: number | null, actions: ThreadActions): HTMLElement {
  const { shape, tone } = MESSAGE_STATES[message.state],
    detail = detailOf(message, place);
  return h(
    'li',
    { class: 'msg', 'data-k': message.id, 'data-state': message.state, 'data-place': `${message.state === 'committed' ? 't' : 'w'}:${message.id}` },
    h('div', { class: 'bubble' }, message.text),
    h('div', { class: 'msg-line' }, mark(shape, tone), h('span', { class: 'msg-word' }, word(message)), detail ? h('span', { class: 'msg-detail' }, detail) : null, actionsOf(message, actions)),
  );
}

/** The same message as one row of the tray. */
export function trayRow(message: UserMessage, place: number | null, actions: ThreadActions): HTMLElement {
  const { shape, tone } = MESSAGE_STATES[message.state];
  return h(
    'li',
    { class: 'tray-row', 'data-k': message.id, 'data-state': message.state, 'data-place': `w:${message.id}` },
    h('span', { class: 'tray-state' }, mark(shape, tone), h('span', null, word(message))),
    h('span', { class: 'tray-text' }, h('span', { title: message.text }, message.text), message.state === 'failed' ? h('span', { class: 'tray-why' }, detailOf(message, place)) : null),
    h('span', { class: 'tray-actions' }, actionsOf(message, actions)),
  );
}

/** The edge of a list shows that there is more above it. */
const showMore = (event: Event): void => {
  const list = event.currentTarget as HTMLElement;
  list.toggleAttribute('data-more', list.scrollTop > 4);
};

export interface Jump {
  transcript: number;
  waiting: number;
}

export class ThreadPane {
  readonly jump: Jump = { transcript: 0, waiting: 0 };
  private readonly scroller = h('div', { class: 'thread-scroll', tabindex: 0, role: 'log', 'aria-label': 'Transcript' });
  private readonly rows = h('ol', { class: 'thread-rows' });
  private readonly after = h('ol', { class: 'thread-after', tabindex: -1, 'aria-label': 'Messages that wait' });
  private readonly dock = h('div', { class: 'thread-dock' });
  private follow = true;
  private top = 0;
  private frame = 0;
  private last: Thread | null = null;

  constructor(
    private readonly root: HTMLElement,
    readonly layout: Layout,
    private readonly actions: ThreadActions,
    private readonly part: (id: string) => HTMLElement = () => h('div'),
  ) {
    root.dataset['layout'] = layout;
    this.scroller.append(this.rows, this.after);
    root.append(this.scroller, this.dock);
    this.scroller.addEventListener('scroll', () => {
      const now = this.scroller.scrollTop;
      if (now < this.top - 1) this.setFollow(false);
      else if (now >= this.target() - 4) this.setFollow(true);
      this.top = now;
    });
    this.after.addEventListener('scroll', showMore);
  }

  /** Draws a new state, and measures how far each row moved because of it. A row of the transcript never moves. */
  update(thread: Thread, event: DeliveryEvent | null): void {
    const before = this.places(),
      waited = this.list()?.childElementCount ?? 0;
    this.last = thread;
    this.draw(thread);
    // The newest message comes into view. This is before the measurement, because it can move the others.
    const list = this.list();
    if (list && list.childElementCount > waited) list.scrollTop = list.scrollHeight;
    const arrives = event !== null && ['send', 'accept', 'refuse'].includes(event.type);
    for (const [id, top] of event ? this.places() : []) {
      const was = before.get(id),
        kind = id.startsWith('t:') ? 'transcript' : 'waiting';
      // The line may move when a message leaves it, or when a person changes the order.
      if (was === undefined || (kind === 'waiting' && !arrives)) continue;
      this.jump[kind] = Math.max(this.jump[kind], Math.round(Math.abs(top - was)));
    }
    this.glide();
  }

  restart(): void {
    this.jump.transcript = 0;
    this.jump.waiting = 0;
    this.follow = true;
    this.top = this.scroller.scrollTop = 0;
    this.rows.replaceChildren();
    this.after.replaceChildren();
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
  }

  /** The list of the messages that wait. */
  private list(): HTMLElement | null {
    return this.layout === 'anchored' ? this.after : this.dock.querySelector<HTMLElement>('.tray-list');
  }

  private setFollow(on: boolean): void {
    if (on === this.follow) return;
    this.follow = on;
    if (this.last) this.draw(this.last);
    if (on) this.glide();
  }

  private draw(thread: Thread): void {
    const waiting = pendingOf(thread),
      busy = activeReply(thread) !== null;
    render(
      this.rows,
      thread.rows.map((row) => {
        if (row.kind === 'user') {
          const message = thread.messages[row.message];
          return message ? bubble(message, null, this.actions) : null;
        }
        if (row.kind === 'part') return h('li', { class: 'part', 'data-k': row.id, 'data-place': `t:${row.id}` }, this.part(row.part));
        return h(
          'li',
          { class: 'reply', 'data-k': row.id, 'data-place': `t:${row.id}`, 'data-live': row.live },
          row.text ? p('markdown', { text: row.text, streaming: row.live }) : p('status', { kind: 'activity', value: 'working' }),
        );
      }),
    );
    render(this.after, this.layout === 'anchored' ? waiting.map((message) => bubble(message, placeInLine(thread, message.id), this.actions)) : null);
    const draft = this.dock.querySelector('textarea');
    const send = (): void => {
      const box = this.dock.querySelector('textarea');
      const text = box?.value.trim();
      if (!box || !text) return;
      box.value = '';
      this.actions.send(text);
      box.focus();
    };
    render(
      this.dock,
      this.follow ? null : h('button', { type: 'button', class: 'latest', onclick: () => this.setFollow(true) }, icon('arrow-down'), 'Go to the live reply'),
      h(
        'div',
        { class: 'dock-box' },
        this.layout === 'tray' && waiting.length > 0
          ? h(
              'section',
              { class: 'tray', 'aria-label': 'Messages that wait' },
              h('p', { class: 'tray-head' }, `${waiting.length} waiting`),
              h('ol', { class: 'tray-list', tabindex: 0, 'data-more': (this.list()?.scrollTop ?? 0) > 4, onscroll: showMore }, waiting.map((message) => trayRow(message, placeInLine(thread, message.id), this.actions))),
            )
          : null,
        h(
          'form',
          {
            class: 'composer',
            onsubmit: (event: Event) => {
              event.preventDefault();
              send();
            },
          },
          h('textarea', {
            rows: 1,
            value: draft?.value ?? '',
            'aria-label': 'Message to the agent',
            placeholder: busy ? 'Write a follow-up while it works' : 'Write to the agent',
            onkeydown: (event: Event) => {
              const e = event as KeyboardEvent;
              if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
              e.preventDefault();
              send();
            },
          }),
          h('button', { type: 'submit', class: 'send', title: 'Send', 'aria-label': 'Send' }, icon('arrow-up')),
        ),
      ),
    );
  }

  /** The place of each row in the frame of the thread, in its own pixels. */
  private places(): Map<string, number> {
    const base = this.root.getBoundingClientRect(),
      zoom = base.height / this.root.offsetHeight || 1;
    return new Map(
      [...this.root.querySelectorAll<HTMLElement>('[data-place]')].map((el) => [el.dataset['place'] ?? '', (el.getBoundingClientRect().top - base.top) / zoom]),
    );
  }

  /** The end of the scroll area: the end of the live reply, with the free zone below it. */
  private target(): number {
    return Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
  }

  /** Follows the reply in small steps, so new lines never arrive as a jump. */
  private glide(): void {
    if (!this.follow || this.frame) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const step = (): void => {
      this.frame = 0;
      const rest = this.target() - this.scroller.scrollTop;
      if (!this.follow || rest < 1) return;
      this.top = this.scroller.scrollTop += calm ? rest : Math.max(1, rest * 0.16);
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
}

// ---------------------------------------------------------------- the simulated agent

const FOLLOW_UPS: readonly (readonly [string, string])[] = [
  ['Also check the retry limit for large files.', 'The limit is eight tries for each part. For files above 2 GB I raised it to twelve, because they have more parts.'],
  ['Use the short error text from the design notes.', 'Done. The text is now "The file did not arrive. Try again." It is the same in all three clients.'],
  ['Leave the settings page as it is.', 'Understood. I changed nothing in the settings, and no test there runs again.'],
  ['Add a test with an empty file.', 'The test is there. An empty file now gives a clear reason and no retry.'],
  ['How long does a full run take?', 'About four minutes. The slow network test takes half of that time.'],
  ['Write the release note when you finish.', 'The note has two lines: uploads continue after a lost connection, and a refused file shows its reason.'],
];

const FIRST_REPLY =
  'I started with the upload queue. A part that is lost on a slow network was sent from the beginning each time, so large files never arrived.\n\nThe client now asks the server for the last part that it has, and continues from there. I ran the slow network test ten times, and each file arrived.\n\nNext I look at the text that a person sees while a file waits. Today it only says "Error", and that is wrong, because the file is not lost. It is still in the line, and it continues without help.\n\nAfter that I check the same case on a phone, where the connection changes more often.';

export class Simulation {
  thread: Thread = emptyThread();
  playing = false;
  way: Way = 'queue';
  failNext = false;
  sent = 0;
  private script: string[] = [];
  private timer = 0;
  private readonly waits = new Set<number>();
  /** Messages that move to the host now. */
  private readonly moving = new Set<string>();

  constructor(
    private readonly changed: (event: DeliveryEvent | null) => void,
    private readonly opening: readonly DeliveryEvent[] = SEED,
    private readonly start: Thread = emptyThread(3),
  ) {
    this.reset();
  }

  reset(): void {
    this.stop();
    this.thread = this.opening.reduce(deliver, this.start);
    this.script = FIRST_REPLY.slice(120).split(/(?<=\s)/);
    this.sent = 0;
    this.timer = window.setInterval(() => this.playing && this.stream(), 110);
    this.changed(null);
  }

  /** Lets the time run. A message that was on its way when the time stood still continues. */
  play(): void {
    this.playing = true;
    for (const { id, state } of Object.values(this.thread.messages)) if (state === 'sending' && !this.moving.has(id)) this.travel(id, false);
  }

  stop(): void {
    clearInterval(this.timer);
    for (const wait of this.waits) clearTimeout(wait);
    this.waits.clear();
    this.moving.clear();
  }

  act(event: DeliveryEvent): void {
    const before = activeReply(this.thread)?.id;
    this.thread = deliver(this.thread, event);
    if (event.type === 'retry') this.travel(event.id, false);
    const live = activeReply(this.thread);
    if (live && live.id !== before && (event.type !== 'step' || this.script.length === 0)) this.script = this.answer().split(/(?<=\s)/);
    this.changed(event);
  }

  send(text?: string): void {
    const id = `m${++this.sent}`;
    this.act({ type: 'send', id, text: text ?? FOLLOW_UPS[(this.sent - 1) % FOLLOW_UPS.length]?.[0] ?? '', way: this.way });
    this.travel(id, this.failNext);
    this.failNext = false;
  }

  /** Follow-ups as fast as a person can press the key. */
  burst(count: number): void {
    for (let i = 0; i < count; i++) this.later(() => this.send(), i * 180);
  }

  /** The time that a message needs to reach the host. */
  private travel(id: string, lost: boolean): void {
    this.moving.add(id);
    this.later(() => {
      this.moving.delete(id);
      this.act(lost ? { type: 'refuse', id, error: 'The connection was lost.' } : { type: 'accept', id });
    }, 900);
  }

  private later(fn: () => void, ms: number): void {
    const wait = window.setTimeout(() => {
      this.waits.delete(wait);
      fn();
    }, ms);
    this.waits.add(wait);
  }

  private stream(): void {
    if (!activeReply(this.thread)) return;
    const text = this.script.shift();
    if (text === undefined) this.act({ type: 'finish' });
    else {
      this.act({ type: 'stream', text });
      // The end of a paragraph is the end of a step, and there the run reads what steers it.
      if (text.includes('\n\n')) this.act({ type: 'step' });
    }
  }

  private answer(): string {
    const row = this.thread.rows.filter((x) => x.kind === 'user').at(-1);
    const text = row ? (this.thread.messages[row.message]?.text ?? '') : '';
    return FOLLOW_UPS.find(([question]) => question === text)?.[1] ?? 'I read your message in its own turn, after the last reply. Nothing above it moved.';
  }
}

/** A thread in the middle of its work: a live reply, and one message in each state. */
export const SEED: readonly DeliveryEvent[] = [
  { type: 'send', id: 's0', text: 'Large files stop on a slow network. Find out why, and repair it.', way: 'queue' },
  { type: 'accept', id: 's0' },
  { type: 'stream', text: FIRST_REPLY.slice(0, 120) },
  { type: 'send', id: 's1', text: 'Test it with a file above 2 GB too.', way: 'steer' },
  { type: 'accept', id: 's1' },
  { type: 'send', id: 's2', text: 'Then update the help page.', way: 'queue' },
  { type: 'accept', id: 's2' },
  { type: 'send', id: 's3', text: 'Tell Jonas when it is ready.', way: 'queue' },
  { type: 'refuse', id: 's3', error: 'The connection was lost.' },
  { type: 'send', id: 's4', text: 'Show me the numbers from before the repair, too.', way: 'queue' },
];

/** One frozen thread in which the last message has the given state. */
export function frozen(state: DeliveryState): Thread {
  const way: Way = state === 'steering' ? 'steer' : 'queue';
  const events: DeliveryEvent[] = [...SEED.slice(0, 3), { type: 'send', id: 'one', text: 'Test it with a file above 2 GB too.', way }];
  if (state === 'failed') events.push({ type: 'refuse', id: 'one', error: 'The connection was lost.' });
  else if (state !== 'sending') events.push({ type: 'accept', id: 'one' });
  if (state === 'committed') events.push({ type: 'finish' }, { type: 'stream', text: 'The file of 2.4 GB arrived in the first try. ' });
  return events.reduce(deliver, emptyThread(3));
}
