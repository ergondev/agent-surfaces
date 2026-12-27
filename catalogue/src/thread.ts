// A thread at its real size: one feed, and the composer below it. The model in delivery.ts decides the order, and this file only draws it.
//
// There is one scroll area and one list. A message that steers the run is a normal row of that list, directly below the live
// reply. When the agent reads it, the same element becomes the final message, so it does not move. Only a message that waits
// for its own turn stands outside the feed, in the tray above the composer.
//
// Another surface, for example a list of findings or a draft, is a row of the same list. It is drawn only when it changed, so a
// word of the live reply never touches a field or a menu that a person uses.
//
// Why nothing jumps: the window keeps a free zone below the live reply. New messages, the tray and an approval use that zone
// first. When they need more, the view glides in small steps. No row ever changes its place in the feed. While a person uses a
// surface in the feed, the view holds still, and what the person uses stays at its place when the surface changes its height.
import type { ToneV1 } from '../../src/contracts/index.js';
import { askKey, type ApprovalState } from './approval.js';
import type { BottomPill } from './bottom-pill.js';
import { composer, fitFields, modelSelector, withFiles } from './composer.js';
import { activeReply, pendingOf, placeInLine, zoneOf, type DeliveryEvent, type DeliveryState, type Thread, type UserMessage, type Way } from './delivery.js';
import { h, render, type Child } from './dom.js';
import { MEASURE, followsAfter, measureTokens, showsLead, tail, type MeasureName } from './measure.js';
import { icon, mark, p } from './preview/draw.js';
import type { StatusShape } from './preview/statuses.js';

interface StateMeta {
  readonly name: string;
  /** What stands beside the mark. */
  readonly word: string;
  readonly shape: StatusShape;
  readonly tone: ToneV1;
  readonly place: string;
  readonly meaning: string;
  readonly person: string;
}

export const MESSAGE_STATES: Readonly<Record<DeliveryState, StateMeta>> = {
  sending: { name: 'Sending', word: 'Sending', shape: 'ring', tone: 'neutral', place: 'Where it will wait', meaning: 'It is on its way. The host does not have it yet.', person: 'Nothing to do. It keeps its place.' },
  queued: { name: 'Queued', word: 'Queued', shape: 'half', tone: 'neutral', place: 'Tray above the composer', meaning: 'The host has it. The agent reads it in its own turn, after the active run.', person: 'Steer the run with it, or remove it.' },
  steering_waiting: { name: 'Steering, waiting', word: 'Waits for this reply to end', shape: 'warning', tone: 'warning', place: 'In the feed, below the live reply', meaning: 'It steers the active run. The run reads it when the reply that it writes now is finished.', person: 'Remove it before the reply ends.' },
  steering: { name: 'Steering', word: 'The run reads it now', shape: 'ring', tone: 'progress', place: 'In the feed, below the live reply', meaning: 'The active run took it, and works it into the same turn.', person: 'Wait a moment. The answer comes next.' },
  committed: { name: 'In turn', word: 'Read in turn', shape: 'check', tone: 'neutral', place: 'In the feed, for ever', meaning: 'It is bound to a turn, and its place is final.', person: 'Reply to it, or quote it.' },
  failed: { name: 'Not sent', word: 'Not sent', shape: 'cross', tone: 'danger', place: 'Tray above the composer', meaning: 'The host refused it, or the connection was lost. The agent does not have it, and its text is safe.', person: 'Send it again, or remove it.' },
};

export interface ThreadActions {
  readonly act: (event: DeliveryEvent) => void;
  readonly send: (text: string) => void;
  readonly way: () => Way;
  readonly setWay: (way: Way) => void;
}

const mini = (key: string, label: string, face: Child, press: () => void): HTMLElement =>
  h('button', { type: 'button', class: 'mini', 'data-k': key, title: label, 'aria-label': label, onclick: press }, face);

function actionsOf({ id, state }: UserMessage, { act }: ThreadActions): Child {
  return [
    state === 'queued' ? mini('steer', 'Steer the active run with this message', 'Steer', () => act({ type: 'steer', id })) : null,
    state === 'failed' ? mini('retry', 'Send this message again', icon('refresh'), () => act({ type: 'retry', id })) : null,
    state === 'committed' || state === 'sending' || state === 'steering' ? null : mini('discard', 'Remove this message', icon('close'), () => act({ type: 'discard', id })),
  ];
}

const word = ({ state, turn }: UserMessage): string => (state === 'committed' ? `${MESSAGE_STATES.committed.word} ${turn ?? ''}` : MESSAGE_STATES[state].word);

/** A message of the person in the feed. It has the same size in each state, and it gets its ground when the agent reads it. */
export function bubble(message: UserMessage, actions: ThreadActions): HTMLElement {
  const { shape, tone } = MESSAGE_STATES[message.state];
  return h(
    'li',
    { class: 'msg', 'data-k': `m-${message.id}`, 'data-state': message.state, 'data-zone': zoneOf(message) },
    h('div', { class: 'bubble' }, message.text),
    h('div', { class: 'msg-line' }, mark(shape, tone), h('span', { class: 'msg-word' }, word(message)), actionsOf(message, actions)),
  );
}

/** A message that waits for its own turn, or that did not arrive, as one clean icon-left row above the composer. */
export function trayRow(message: UserMessage, place: number | null, actions: ThreadActions): HTMLElement {
  const { word: state } = MESSAGE_STATES[message.state];
  const leftIcon =
    message.state === 'failed'
      ? h('span', { class: 'pending-icon', 'data-tone': 'danger', title: message.error ?? 'Not sent' }, icon('error'))
      : message.state === 'sending'
        ? h('span', { class: 'pending-icon', title: 'Sending' }, mark('ring', 'neutral'))
        : h('span', { class: 'pending-icon', title: 'Queued for next turn' }, icon('clock'));
  return h(
    'li',
    { class: 'pending-row', 'data-k': `m-${message.id}`, 'data-state': message.state },
    leftIcon,
    h('span', { class: 'pending-text', title: message.text }, message.text),
    message.state === 'queued' ? h('span', { class: 'sr' }, `Queued for next turn, number ${place ?? ''}`) : h('span', { class: 'pending-state', title: message.error }, state),
    h('span', { class: 'pending-actions' }, actionsOf(message, actions)),
  );
}

/** What the tray holds. A message that was not sent is not in the line, so the title never calls it queued. */
export function trayTitle(line: readonly UserMessage[]): string {
  const lost = line.filter((message) => message.state === 'failed').length,
    waits = line.length - lost;
  if (waits === 0) return lost === 1 ? 'This message was not sent' : `${lost} messages were not sent`;
  if (lost > 0) return `${waits} queued, ${lost} not sent`;
  return waits === 1 ? 'Queued for the next turn' : `${waits} queued for the next turns`;
}

export interface Jump {
  /** The largest move of a row of the transcript because of one event, in pixels. */
  transcript: number;
  /** The same for a message that waits in the feed, when a new one came. */
  waiting: number;
  /** The number of events that were measured. */
  events: number;
}

/** Another surface in the feed. */
export interface Part {
  /** It runs when the surface comes, and then only when the surface changed. */
  readonly draw: () => HTMLElement;
  /** It can be wider than the text. */
  readonly wide?: boolean;
}

export type ViewMode = 'rich' | 'raw' | 'split';

export interface WindowOptions {
  readonly title: () => string;
  readonly part?: (name: string) => Part;
  /** Initial display mode: rich (default), raw text, or side-by-side split. */
  readonly mode?: ViewMode;
  /** The part that waits for the person. The thread opens there, and one press goes to the live reply. */
  readonly start?: () => string | null;
  /** The approval that stands in the bottom pill sheet. */
  readonly ask?: () => HTMLElement | null;
  /** Approval state for the bottom pill badge. */
  readonly approvalState?: () => ApprovalState | null;
  /** Unified bottom pill docked with the composer (running status, approval, ask_user, voice). */
  readonly pill?: BottomPill;
  /** The right end of the header, for example the people who are here. */
  readonly side?: () => Child;
}

/** The part of the window below the end of the live reply. */
const ZONE = 0.44;
/** From this distance in pixels, a button goes to the live reply. */
const AWAY = 48;
/** What can take the focus when the control that had it goes away. */
const STOPS = 'button, input, select, textarea, a[href], [tabindex]';

export class ThreadWindow {
  readonly jump: Jump = { transcript: 0, waiting: 0, events: 0 };
  private readonly head = h('header', { class: 'thread-head' });
  private readonly scroller = h('div', { class: 'thread-scroll', tabindex: 0, role: 'log', 'aria-live': 'off', 'aria-label': 'Transcript' });
  private readonly list = h('ol', { class: 'thread-rows' });
  private readonly dock = h('div', { class: 'thread-dock' });
  private readonly sizes: ResizeObserver;
  private follow = true;
  private top = 0;
  private frame = 0;
  private last: Thread | null = null;
  /** The surfaces in the feed that changed since the last drawing. */
  private readonly stale = new Set<string>();
  /** Nothing is drawn yet, so the thread can open at the part that waits. */
  private fresh = true;
  /** The view stands at this part until the person moves it, also when the window gets another size. */
  private opened: string | null = null;
  /** What the person used last in a surface of the feed. */
  private used: Element | null = null;
  /** Until this time, a scroll comes from the focus and not from the person. */
  private focusing = 0;
  /** The person uses the keyboard now, and not a pointer. */
  private keys = false;
  /** The names of the files that go with the next message. */
  private files: readonly string[] = [];
  private model = 'Core · Medium';
  private readonly ended = new AbortController();
  private mode: ViewMode;

  constructor(
    readonly root: HTMLElement,
    private readonly actions: ThreadActions,
    private readonly options: WindowOptions,
  ) {
    this.mode = options.mode ?? 'rich';
    root.dataset['mode'] = this.mode;
    this.scroller.append(this.list);
    root.append(this.head, this.scroller, this.dock);
    this.options.pill?.bindHost(this.dock);
    this.scroller.addEventListener('scroll', () => {
      const was = this.top,
        now = (this.top = this.scroller.scrollTop),
        { target } = this.extend();
      // The page moves the feed too, and then both numbers are equal.
      if (now === was) return;
      this.opened = null;
      if (performance.now() < this.focusing) return;
      this.used = null;
      this.setFollow(followsAfter(this.follow, { was, now, target }));
    });
    this.letGo();
    this.holdStill();
    // A row that made room softly has its last place now.
    this.list.addEventListener('transitionend', () => this.glide());
    root.addEventListener('keydown', (event) => {
      // The field took this key already, for example to send a text. A surface in the feed or any other editable field
      // (such as the custom answer box inside the pill) keeps its own editing shortcuts and never answers the approval.
      const target = event.target instanceof Element ? event.target : null;
      const box = this.box();
      if (
        event.defaultPrevented ||
        target?.closest('.part') ||
        (target !== null &&
          target !== box &&
          target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null)
      ) {
        return;
      }
      const name = askKey(event, (box !== null && box.value !== '') || this.files.length > 0);
      const button = name && this.dock.querySelector<HTMLElement>(`[data-ask="${name}"]`);
      if (!button) return;
      event.preventDefault();
      button.click();
    });
    // The first size and each new one place the view at once. The dock grows with its content, and there the view glides.
    let height = 0;
    this.sizes = new ResizeObserver(() => {
      const now = this.scroller.clientHeight + this.scroller.clientWidth;
      if (now !== height) this.arrive();
      else this.glide();
      height = now;
    });
    this.sizes.observe(this.scroller);
    this.sizes.observe(this.dock);
  }

  setMeasure(measure: MeasureName): void {
    if (this.root.dataset['measure'] === measure) return;
    this.root.dataset['measure'] = measure;
    for (const [name, value] of Object.entries(measureTokens(measure))) this.root.style.setProperty(name, value);
    this.arrive();
  }

  setMode(mode: ViewMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.root.dataset['mode'] = mode;
    this.stale.clear();
    this.list.replaceChildren();
    if (this.last) this.draw(this.last);
    this.extend();
    this.glide();
  }

  /** The widths on the screen now, in the pixels of the frame. */
  widths(): { readonly panel: number; readonly prose: number; readonly breakout: number } {
    const width = (selector: string): number => this.list.querySelector<HTMLElement>(selector)?.offsetWidth ?? 0;
    return { panel: this.scroller.clientWidth, prose: width('.reply'), breakout: width('.part[data-wide]') };
  }

  /** Draws a new state, and measures how far each row moved because of it. */
  update(thread: Thread, event: DeliveryEvent | null): void {
    const before = event ? this.places() : null,
      tray = this.dock.querySelector('.pending-rows'),
      waited = tray?.childElementCount ?? 0;
    this.last = thread;
    this.draw(thread);
    if (this.fresh) {
      this.fresh = false;
      const start = this.options.start?.() ?? null;
      this.opened = start !== null && this.startOf(start) !== null ? start : null;
      this.follow = this.opened === null;
      this.arrive();
    }
    const list = this.dock.querySelector('.pending-rows');
    if (list && list.childElementCount > waited) list.scrollTop = list.scrollHeight;
    if (before && event) {
      this.jump.events++;
      const comes = ['send', 'accept', 'refuse', 'place'].includes(event.type);
      for (const [id, { top, zone }] of this.places()) {
        const was = before.get(id);
        if (was === undefined) continue;
        const move = Math.round(Math.abs(top - was.top));
        if (zone === 'transcript') this.jump.transcript = Math.max(this.jump.transcript, move);
        else if (comes) this.jump.waiting = Math.max(this.jump.waiting, move);
      }
    }
    this.extend();
    this.glide();
  }

  /** Draws again after a change that is not an event of a message. `part`: the surface in the feed that changed. */
  refresh(part?: string): void {
    const hold = part === undefined ? null : this.keep();
    if (part !== undefined) this.stale.add(part);
    if (this.last) this.draw(this.last);
    hold?.();
    this.extend();
    this.glide();
  }

  /** Goes to the live reply and follows it. */
  goLive(): void {
    this.opened = this.used = null;
    this.setFollow(true);
  }

  /** Puts a text into the field, where the person can change it before it goes. */
  compose(text: string): void {
    const box = this.box();
    if (!box) return;
    box.value = box.value.trim() ? `${box.value.trimEnd()}\n${text}` : text;
    if (this.last) this.draw(this.last);
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }

  restart(): void {
    Object.assign(this.jump, { transcript: 0, waiting: 0, events: 0 });
    this.fresh = this.follow = true;
    this.opened = this.used = this.last = null;
    this.files = [];
    const box = this.box();
    if (box) {
      box.value = '';
      box.style.height = '';
    }
    this.list.replaceChildren();
    this.list.style.minHeight = '';
    this.arrive();
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
    this.sizes.disconnect();
    this.ended.abort();
  }

  /** A person who wants to go up wins at once. Without this, the view glides on and takes the first turns of the wheel back. */
  private letGo(): void {
    const { scroller } = this,
      stop = (): void => {
        this.focusing = 0;
        if (scroller.scrollTop > 0) this.setFollow(false);
      };
    let finger = 0;
    scroller.addEventListener('wheel', (event) => event.deltaY < 0 && stop(), { passive: true });
    scroller.addEventListener('touchstart', (event) => (finger = event.touches[0]?.clientY ?? 0), { passive: true });
    scroller.addEventListener('touchmove', (event) => (event.touches[0]?.clientY ?? 0) > finger + 4 && stop(), { passive: true });
    // Only the feed itself. In a field of an artefact, these keys move the cursor.
    scroller.addEventListener('keydown', (event) => event.target === scroller && ['ArrowUp', 'PageUp', 'Home'].includes(event.key) && stop());
    // The scroll bar stands beside the content.
    scroller.addEventListener('pointerdown', (event) => event.target === scroller && event.offsetX >= scroller.clientWidth && stop());
  }

  /** A person who uses a surface in the feed holds the view. The reply goes on below it, and nothing moves away under the pointer. */
  private holdStill(): void {
    const use = ({ target }: Event): void => {
      if (!(target instanceof Element) || !target.closest('.part')) return;
      this.used = target;
      this.opened = null;
      this.setFollow(false);
    };
    this.list.addEventListener('pointerdown', use, { passive: true });
    this.list.addEventListener('keydown', use);
    // On the document, because the first Tab into the feed starts outside of it.
    const how = { capture: true, passive: true, signal: this.ended.signal };
    document.addEventListener('keydown', () => (this.keys = true), how);
    document.addEventListener('pointerdown', () => (this.keys = false), how);
    this.list.addEventListener('focusin', (event) => {
      this.focusing = performance.now() + 150;
      use(event);
      // A browser can leave it half below the composer. A pointer is already there, so then nothing moves.
      if (this.keys && event.target instanceof Element) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  private box = (): HTMLTextAreaElement | null => this.dock.querySelector('[data-composer="main"] textarea');

  private setFollow(on: boolean): void {
    if (on === this.follow) return;
    this.follow = on;
    if (on) this.glide();
    else this.extend();
  }

  private send = (): void => {
    const box = this.box(),
      text = withFiles(box?.value ?? '', this.files);
    if (!box || !text) return;
    box.value = '';
    this.files = [];
    this.actions.send(text);
    this.goLive();
    box.focus({ preventScroll: true });
  };

  /** Draws the surfaces in the feed that are new or that changed. */
  private fill(): void {
    if (this.mode === 'raw') {
      this.stale.clear();
      return;
    }
    for (const row of this.list.querySelectorAll<HTMLElement>(':scope > .part')) {
      const name = row.dataset['part'] ?? '';
      const target = this.mode === 'split' ? row.querySelector<HTMLElement>('.split-rich') ?? row : row;
      if (target.childElementCount > 0 && !this.stale.has(name)) continue;
      const at = document.activeElement,
        chain: Element[] = [];
      for (let el = at; el !== null && el !== target && target.contains(el); el = el.parentElement) chain.push(el);
      const part = this.options.part?.(name);
      if (part) {
        try {
          render(target, part.draw());
        } catch {
          render(
            target,
            h(
              'div',
              { class: 'as-surface-error', role: 'status', 'data-part-error': name },
              h('p', { class: 'as-caption' }, `Surface "${name}" could not be rendered.`),
            ),
          );
        }
      }
      if (chain.length === 0 || chain[0]?.isConnected) continue;
      // The control that the person pressed is gone. The focus stays as near as possible, so the next key works there.
      const home = chain.filter((el) => el.isConnected),
        next = home.find((el) => el.matches(STOPS)) ?? (home[0] ?? target).querySelector(STOPS);
      if (next instanceof HTMLElement) next.focus({ preventScroll: true });
    }
    this.stale.clear();
  }

  private draw(thread: Thread): void {
    const busy = activeReply(thread) !== null,
      line = pendingOf(thread, 'tray'),
      asked = this.dock.querySelector('.ask')?.contains(document.activeElement) === true;
    render(
      this.head,
      h('h3', { class: 'thread-title' }, this.options.title()),
      p('status', { kind: 'activity', value: busy ? 'working' : 'idle' }),
      h('div', { class: 'thread-side' }, this.options.side?.()),
    );
    render(
      this.list,
      thread.rows.map((row) => {
        if (row.kind === 'user') {
          const message = thread.messages[row.message];
          return message ? bubble(message, this.actions) : null;
        }
        // The row is empty in rich mode here, and `fill` draws what is inside.
        if (row.kind === 'part') {
          const rawLabel = row.raw ?? `[Structured surface: ${row.part}]`;
          if (this.mode === 'raw') {
            return h('li', { class: 'part part-raw', 'data-k': row.id, 'data-own': true, 'data-part': row.part, 'data-zone': 'transcript', 'data-wide': true }, h('pre', { class: 'raw-block', tabindex: 0 }, rawLabel));
          }
          if (this.mode === 'split') {
            return h(
              'li',
              { class: 'part part-split', 'data-k': row.id, 'data-own': true, 'data-part': row.part, 'data-zone': 'transcript', 'data-wide': true },
              h(
                'div',
                { class: 'split-view' },
                h('div', { class: 'split-pane split-raw' }, h('span', { class: 'split-label' }, 'Raw before'), h('pre', { class: 'raw-block', tabindex: 0 }, rawLabel)),
                h('div', { class: 'split-pane split-rich-wrap' }, h('span', { class: 'split-label' }, 'Rich after'), h('div', { class: 'split-rich' })),
              ),
            );
          }
          return h('li', { class: 'part', 'data-k': row.id, 'data-own': true, 'data-part': row.part, 'data-zone': 'transcript', 'data-wide': this.options.part?.(row.part)?.wide });
        }
        const rawText = row.raw ?? row.text;
        const richBody = row.text ? p('markdown', { text: row.text, streaming: row.live }) : row.live ? p('status', { kind: 'activity', value: 'working' }) : h('p', { class: 'as-caption' }, 'Stopped here, to read the next message.');
        if (this.mode === 'raw') {
          return h('li', { class: 'reply reply-raw', 'data-k': row.id, 'data-zone': 'transcript', 'data-live': row.live, 'data-wide': true }, h('pre', { class: 'raw-block', tabindex: 0 }, rawText || (row.live ? '…' : '')));
        }
        if (this.mode === 'split') {
          return h(
            'li',
            { class: 'reply reply-split', 'data-k': row.id, 'data-zone': 'transcript', 'data-live': row.live, 'data-wide': true },
            h(
              'div',
              { class: 'split-view' },
              h('div', { class: 'split-pane split-raw' }, h('span', { class: 'split-label' }, 'Raw before'), h('pre', { class: 'raw-block', tabindex: 0 }, rawText || (row.live ? '…' : ''))),
              h('div', { class: 'split-pane split-rich-wrap' }, h('span', { class: 'split-label' }, 'Rich after'), richBody),
            ),
          );
        }
        return h('li', { class: 'reply', 'data-k': row.id, 'data-zone': 'transcript', 'data-live': row.live }, richBody);
      }),
      // The same list, directly below the live reply. These rows stay when they are read.
      pendingOf(thread, 'anchor').map((message) => bubble(message, this.actions)),
    );
    this.fill();
    const steers = this.actions.way() === 'steer';
    render(
      this.dock,
      h(
        'button',
        {
          type: 'button',
          class: 'latest',
          'data-k': 'latest',
          title: 'Go to the live reply',
          'aria-label': 'Go to the live reply',
          onclick: () => {
            this.goLive();
            this.scroller.focus({ preventScroll: true });
          },
        },
        icon('arrow-down'),
      ),
      line.length > 0
        ? h(
            'section',
            { class: 'pending-list', 'data-k': 'tray', 'aria-label': trayTitle(line) },
            h('ol', { class: 'pending-rows', tabindex: line.length > 3 ? 0 : null }, line.map((message) => trayRow(message, placeInLine(thread, message.id), this.actions))),
          )
        : null,
      this.options.pill ? this.options.pill.draw(this.options.ask?.() ?? null, this.options.approvalState?.() ?? null, busy) : null,
      composer({
        name: 'main',
        label: 'Message to the agent',
        placeholder: busy ? 'Message thread, or type / for commands' : 'Write to the agent',
        value: this.box()?.value ?? '',
        files: this.files,
        setFiles: (files) => {
          this.files = files;
          if (this.last) this.draw(this.last);
          this.box()?.focus({ preventScroll: true });
        },
        send: this.send,
        // An empty field with no attached files leaves Ctrl and Enter to the approval.
        leaves: (e, text) => (e.ctrlKey || e.metaKey) && !text.trim() && this.files.length === 0,
        extra: [busy
          ? h(
              'button',
              {
                type: 'button',
                class: 'way',
                'data-k': 'way',
                'aria-pressed': steers,
                title: steers ? 'The active run reads your next message' : 'Your next message waits for its own turn',
                onclick: () => this.actions.setWay(steers ? 'queue' : 'steer'),
              },
              h('span', null, 'Steer'),
            )
          : null,
          modelSelector(this.model, (value) => {
            this.model = value;
            this.refresh();
          }),
        ],
        voice: this.options.pill ? { on: this.options.pill.panel === 'voice', label: 'Voice dictation', key: 'pill-voice', press: () => this.options.pill?.toggle('voice') } : null,
      }),
    );
    fitFields(this.dock);
    // An answered approval takes its buttons away, and the focus goes to the field.
    if (asked && !this.dock.contains(document.activeElement)) this.box()?.focus({ preventScroll: true });
  }

  /** Where an element of the window stands on the screen, in the pixels of the frame. */
  private ruler(): (el: Element) => number {
    const base = this.root.getBoundingClientRect(),
      zoom = base.height / this.root.offsetHeight || 1;
    return (el) => (el.getBoundingClientRect().top - base.top) / zoom;
  }

  /** The place of each row of the feed on the screen. */
  private places(): Map<string, { readonly top: number; readonly zone: string }> {
    const topOf = this.ruler();
    return new Map([...this.list.children].map((el) => [el.getAttribute('data-k') ?? '', { top: topOf(el), zone: el.getAttribute('data-zone') ?? '' }]));
  }

  private rows = (): HTMLElement[] => [...this.list.children] as HTMLElement[];

  /** Remembers what the person uses, or else reads, and puts it back to its place on the screen after a surface changed its height. */
  private keep(): () => void {
    const topOf = this.ruler(),
      edge = this.scroller.scrollTop,
      rows = this.rows();
    const reads = this.follow ? rows.filter((row) => row.dataset['zone'] === 'transcript').at(-1) : rows.find((row) => row.offsetTop + row.offsetHeight > edge),
      from = !this.follow && this.used && this.list.contains(this.used) ? this.used : reads;
    // The control itself can go away with its press, and then the next thing around it stays.
    const chain: (readonly [Element, number])[] = [];
    for (let el: Element | null = from ?? null; el !== null && el !== this.list; el = el.parentElement) chain.push([el, topOf(el)]);
    return () => {
      const still = chain.find(([el]) => el.isConnected);
      if (still) this.jumpTo(this.scroller.scrollTop + this.ruler()(still[0]) - still[1]);
    };
  }

  /** A new place with no way in between. The feed is always long enough for it. */
  private jumpTo(place: number): void {
    const { scroller, list } = this,
      to = Math.max(0, place);
    if (Math.abs(to - scroller.scrollTop) >= 1) {
      const need = Math.ceil(to + scroller.clientHeight);
      if (need > list.offsetHeight) list.style.minHeight = `${need}px`;
      scroller.scrollTop = to;
    }
    this.top = scroller.scrollTop;
  }

  /** The place where a part stands at the upper edge, with the sentence that explains it when there is room. Null: the thread has no such part. */
  private startOf(name: string): number | null {
    const rows = this.rows(),
      at = rows.map((row) => row.dataset['part']).lastIndexOf(name),
      part = rows[at],
      lead = rows[at - 1];
    if (!part) return null;
    const first = lead?.classList.contains('reply') && showsLead(lead.offsetHeight, this.scroller.clientHeight, this.dock.offsetHeight) ? lead : part;
    return first.offsetTop - MEASURE.edge;
  }

  private tail(): ReturnType<typeof tail> {
    const rows = this.rows(),
      end = (row: HTMLElement | undefined): number => (row ? row.offsetTop + row.offsetHeight : 0),
      reply = rows.filter((row) => row.dataset['zone'] === 'transcript').at(-1),
      view = this.scroller.clientHeight;
    return tail({
      replyEnd: end(reply),
      lastEnd: end(rows.at(-1)),
      zone: view * ZONE,
      cover: this.dock.offsetHeight + MEASURE.edge,
      line: reply ? parseFloat(getComputedStyle(reply).lineHeight) : 0,
      view,
      top: this.scroller.scrollTop,
    });
  }

  private extend(): ReturnType<typeof tail> {
    const now = this.tail(),
      height = `${Math.ceil(now.length)}px`,
      covered = `${this.dock.offsetHeight}px`;
    if (this.list.style.minHeight !== height) this.list.style.minHeight = height;
    // A control that gets the focus with a key never stands below the composer.
    if (this.scroller.style.scrollPaddingBlockEnd !== covered) this.scroller.style.scrollPaddingBlockEnd = covered;
    this.root.toggleAttribute('data-away', !this.follow && now.target - this.scroller.scrollTop > AWAY);
    return now;
  }

  /** Goes to its place with no way in between, for the first picture and for a new size. */
  private arrive(): void {
    const { target } = this.extend(),
      place = this.follow ? target : this.opened === null ? null : this.startOf(this.opened);
    if (place === null) return;
    this.jumpTo(place);
    this.extend();
  }

  /** Follows the reply in small steps, so new lines never arrive as a jump. */
  private glide(): void {
    this.extend();
    if (!this.follow || this.frame) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const step = (): void => {
      this.frame = 0;
      const rest = this.tail().target - this.scroller.scrollTop;
      if (!this.follow || rest < 1) return;
      this.top += calm ? rest : Math.max(1, rest * 0.16);
      this.scroller.scrollTop = this.top;
      this.top = this.scroller.scrollTop;
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
}
