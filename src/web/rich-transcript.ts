/**
 * The rich parts of a transcript: a trace of tool calls, the live thought of an agent, a diff with
 * its review, and an error with its stack.
 *
 * Each `render...` function gives a view with one element. `update` changes only what is different, so
 * a fold that moves, a focus and a selection stay. No part of a transcript asks for a permission: a
 * call that waits for one says so, and sends the person to the pill of the host.
 */
import { parseAnsi, stripAnsi } from './ansi.js';
import { createDiffLine, parseDiff, type DiffLine } from './diff.js';
import { getActiveElementInRoot, placeChildren, SVG_NS } from './dom.js';
import { formatDuration } from './format.js';
import { createSvgIcon } from './icons.js';
import { resolveSafeLinkUrl, revealBidiControls, setAttrIfChanged, setTextIfChanged } from './security.js';
import type { IconV1 } from '../contracts/primitives.v1.js';

// ---------------------------------------------------------------- the contract

export interface RichTranscriptView<T> {
  readonly element: HTMLElement;
  update(next: T): void;
  /** Stops the clocks. The element stays as it is. */
  destroy(): void;
}

export interface RichTranscriptOptions {
  readonly document?: Document;
  /** Puts a text on the clipboard. The default is the clipboard of the browser. A rejection shows "Copy failed". */
  readonly onCopy?: (text: string, what: string) => void | Promise<void>;
  /** `reduced`: nothing moves, also when the system of the person allows it. */
  readonly motion?: 'system' | 'reduced';
}

/** The words of the `tool` status, see `StatusV1`. */
export type ToolCallState =
  | 'drafting'
  | 'awaiting_approval'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'denied'
  | 'cancelled';

export interface ToolCall {
  readonly id: string;
  /** What the call did, for example `Read` or `Ran the tests`. */
  readonly label: string;
  /** What it does now, for example `Reading`. */
  readonly activeLabel?: string;
  /** A path, a command or an address. */
  readonly target?: string;
  readonly state: ToolCallState;
  /** The start in milliseconds since 1970. With it, a running call counts by itself. */
  readonly startedAt?: number;
  readonly durationMs?: number;
  /** Any JSON value, or a text. */
  readonly args?: unknown;
  /** The result, or the message of an error. It can hold colours of a terminal. */
  readonly output?: string;
}

export interface ToolCallTrace {
  readonly id: string;
  readonly calls: readonly ToolCall[];
  /** The agent can still add calls, so the group stays open between two of them. */
  readonly live?: boolean;
  /** The time of all calls together. The default is their sum, so give it when calls run side by side. */
  readonly durationMs?: number;
}

export interface ToolCallTraceOptions extends RichTranscriptOptions {
  /** Opens the pill of the host at this call. Without it, the row only says that it waits. */
  readonly onOpenPill?: (callId: string) => void;
}

export interface ThinkingStatus {
  readonly id: string;
  readonly state: 'thinking' | 'done' | 'stopped';
  /** What the agent does now, for example `Reading files`. */
  readonly phase: string;
  readonly startedAt?: number;
  readonly elapsedMs?: number;
  /** The thoughts, one paragraph for each. Without them, there is nothing to open. */
  readonly thoughts?: readonly string[];
}

export type FindingSeverity = 'critical' | 'warning' | 'note';

export interface DiffFinding {
  readonly id: string;
  readonly severity: FindingSeverity;
  readonly title: string;
  readonly detail?: string;
  /** The number of the line in the new file. */
  readonly line?: number;
}

export interface DiffReview {
  readonly id: string;
  readonly path: string;
  /** A unified diff. */
  readonly diff: string;
  readonly findings?: readonly DiffFinding[];
}

export interface StructuredError {
  readonly id: string;
  /** One line that says what went wrong. */
  readonly title: string;
  readonly detail?: string;
  readonly exitCode?: number;
  readonly command?: string;
  /** The stack or the log. It can hold colours of a terminal. */
  readonly stack?: string;
  /** An address of the host that tries again. `onRetry` goes first. */
  readonly retryHref?: string;
}

export interface StructuredErrorOptions extends RichTranscriptOptions {
  readonly onRetry?: (errorId: string) => void;
}

// ---------------------------------------------------------------- shared parts

const COPIED_MS = 1600;
const TICK_MS = 100;
/** When a page has no token for it. The values are the ones of the token source. */
const FALLBACK_MS = { '--as-motion-slow': 320, '--as-motion-tool-group-fold': 450 } as const;

let lastId = 0;
const newId = (part: string): string => `as-rt-${part}-${++lastId}`;

function documentOf(options: RichTranscriptOptions): Document {
  const doc = options.document ?? globalThis.document;
  if (!doc) throw new Error('A rich transcript part needs a document');
  return doc;
}

function make<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  ...children: readonly (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

function button(doc: Document, className: string, ...children: readonly (Node | string)[]): HTMLButtonElement {
  const el = make(doc, 'button', className, ...children);
  el.type = 'button';
  return el;
}

function icon(doc: Document, name: IconV1, className = 'as-rt-icon'): HTMLElement {
  const el = make(doc, 'span', className, createSvgIcon(doc, name).svg);
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function createRoot(doc: Document, tag: 'section' | 'div', className: string, options: RichTranscriptOptions): HTMLElement {
  const el = make(doc, tag, `as-rt ${className}`);
  if (options.motion === 'reduced') el.setAttribute('data-as-motion', 'reduced');
  return el;
}

/** A text that only a screen reader finds. It speaks when it changes. */
function createSpeaker(doc: Document): HTMLElement {
  const el = make(doc, 'span', 'as-sr');
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  return el;
}

/**
 * How long a motion takes for this person. The token is zero for a person who wants less motion, so
 * the script and the stylesheet always agree, also inside a shadow root.
 */
function motionMs(el: HTMLElement, token: keyof typeof FALLBACK_MS): number {
  if (el.closest('[data-as-motion="reduced"]')) return 0;
  const view = el.ownerDocument.defaultView;
  const value = view && el.isConnected ? view.getComputedStyle(el).getPropertyValue(token).trim() : '';
  const match = /^([\d.]+)(ms|s)$/.exec(value);
  if (match) return Number(match[1]) * (match[2] === 's' ? 1000 : 1);
  return view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : FALLBACK_MS[token];
}

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** `0.4s`, `12.8s` or `1m 5s`. The tenths show that a call still runs. */
function formatElapsed(ms: number): string {
  return ms < 59_950 ? `${(ms / 1000).toFixed(1)}s` : formatDuration(ms);
}

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/** The keys of a list from the data. Two entries with one id stay two entries. */
function uniqueKeys(items: readonly { readonly id: string }[]): string[] {
  const seen = new Map<string, number>();
  return items.map(({ id }) => {
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return count === 0 ? `0:${id}` : `${count}:${id}`;
  });
}

type LiveMark = 'idle' | 'live' | 'done' | 'failed' | 'waiting' | 'stopped';

/**
 * Eight rays that turn while the work runs. At the end the rays go away and a check draws itself in
 * the same place. All shapes are always there, so the change can turn around at any moment.
 */
function createLiveMark(doc: Document): { readonly el: HTMLElement; set(mark: LiveMark): void } {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const add = (parent: Element, className: string, d: string): Element => {
    const path = doc.createElementNS(SVG_NS, 'path');
    if (className) path.setAttribute('class', className);
    path.setAttribute('d', d);
    parent.appendChild(path);
    return path;
  };
  const rays = doc.createElementNS(SVG_NS, 'g');
  rays.setAttribute('class', 'as-live-rays');
  for (let ray = 0; ray < 8; ray++) {
    const path = add(rays, '', 'M8 2.25v2.5');
    path.setAttribute('transform', `rotate(${ray * 45} 8 8)`);
    path.setAttribute('stroke-opacity', String((ray + 1) / 8));
  }
  svg.appendChild(rays);
  for (const [name, d] of [
    ['done', 'M3.5 8.5l3 3 6-6.5'],
    ['failed', 'M4.5 4.5l7 7M11.5 4.5l-7 7'],
    ['waiting', 'M8 2.6L14 13H2zM8 6.6v2.9M8 11.2h.01'],
    ['stopped', 'M4.5 8h7'],
    ['idle', 'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z'],
  ] as const) {
    add(svg, `as-live-shape as-live-${name}`, d).setAttribute('pathLength', '1');
  }
  const el = make(doc, 'span', 'as-live-mark', svg);
  el.setAttribute('aria-hidden', 'true');
  return { el, set: (mark) => setAttrIfChanged(el, 'data-as-mark', mark) };
}

/** A part that opens below its button. The stylesheet moves it, so no script measures a height. */
interface Fold {
  readonly panel: HTMLElement;
  readonly body: HTMLElement;
  isOpen(): boolean;
  set(open: boolean): void;
}

function createFold(doc: Document, toggle: HTMLElement, open: boolean, onToggle?: (open: boolean) => void): Fold {
  const body = make(doc, 'div', 'as-fold-body');
  const panel = make(doc, 'div', 'as-fold', body);
  panel.id = newId('fold');
  toggle.setAttribute('aria-controls', panel.id);
  const fold: Fold = {
    panel,
    body,
    isOpen: () => panel.getAttribute('data-as-open') === 'true',
    set(next) {
      setAttrIfChanged(panel, 'data-as-open', String(next));
      setAttrIfChanged(toggle, 'aria-expanded', String(next));
    },
  };
  fold.set(open);
  toggle.addEventListener('click', () => {
    fold.set(!fold.isOpen());
    onToggle?.(fold.isOpen());
  });
  return fold;
}

/** Runs while `isLive` and the element is on the page. An element that a host threw away stops its own clock. */
function createClock(el: HTMLElement, tick: () => void): { run(isLive: boolean): void } {
  let timer: ReturnType<typeof setInterval> | undefined;
  let wasThere = false;
  const stop = (): void => {
    clearInterval(timer);
    timer = undefined;
  };
  return {
    run(isLive) {
      if (!isLive) return stop();
      wasThere ||= el.isConnected;
      timer ??= setInterval(() => {
        if (el.isConnected) wasThere = true;
        else if (wasThere) return stop();
        tick();
      }, TICK_MS);
    },
  };
}

type Speak = (text: string) => void;

function createCopyButton(
  doc: Document,
  what: string,
  read: () => string,
  speak: Speak,
  options: RichTranscriptOptions,
): HTMLButtonElement {
  const swap = make(doc, 'span', 'as-rt-swap', icon(doc, 'copy'), icon(doc, 'check'));
  const el = button(doc, 'as-rt-action as-press', swap);
  const name = (text: string): void => {
    el.setAttribute('aria-label', text);
    el.title = text;
  };
  name(`Copy ${what}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const say = (state: 'copied' | 'failed', text: string): void => {
    el.setAttribute('data-as-copy', state);
    name(text);
    speak(text);
    clearTimeout(timer);
    timer = setTimeout(() => {
      el.removeAttribute('data-as-copy');
      name(`Copy ${what}`);
      speak('');
    }, COPIED_MS);
  };
  el.addEventListener('click', () => {
    const write = async (): Promise<void> => {
      const text = read();
      if (options.onCopy) return options.onCopy(text, what);
      const clipboard = doc.defaultView?.navigator.clipboard;
      if (!clipboard) throw new Error('No clipboard');
      return clipboard.writeText(text);
    };
    write().then(
      () => say('copied', 'Copied'),
      () => say('failed', 'Copy failed'),
    );
  });
  return el;
}

/** A soft block, with a small head when it has a copy button of its own. Nothing inside it has a ground. */
function createTextBlock(
  doc: Document,
  title: string,
  what: string | null,
  speak: Speak,
  options: RichTranscriptOptions,
): { readonly el: HTMLElement; readonly text: HTMLElement; set(source: string): void } {
  let source: string | null = null;
  const text = make(doc, 'pre', 'as-rt-code');
  text.tabIndex = 0;
  text.setAttribute('role', 'region');
  text.setAttribute('aria-label', title);
  text.dir = 'ltr';
  const el = make(doc, 'div', 'as-rt-object', text);
  if (what !== null) {
    const copy = createCopyButton(doc, what, () => stripAnsi(source ?? ''), speak, options);
    el.prepend(make(doc, 'div', 'as-rt-object-head', make(doc, 'span', 'as-rt-object-title', title), copy));
  }
  return {
    el,
    text,
    set(next) {
      if (next === source) return;
      source = next;
      text.replaceChildren(
        ...parseAnsi(next).map((part) => {
          if (!part.ink && !part.strong) return doc.createTextNode(part.text);
          const span = make(doc, 'span', 'as-rt-ink', part.text);
          if (part.ink) span.setAttribute('data-as-ink', part.ink);
          if (part.strong) span.setAttribute('data-as-strong', 'true');
          return span;
        }),
      );
    },
  };
}

// ---------------------------------------------------------------- 1. the trace of tool calls

interface CallWords {
  readonly mark: LiveMark;
  /** Beside the row. Null: the mark and the time say enough. */
  readonly note: string | null;
  /** For a screen reader, when there is no note. */
  readonly spoken: string;
}

const CALL_WORDS: Readonly<Record<ToolCallState, CallWords>> = {
  drafting: { mark: 'idle', note: null, spoken: 'Preparing' },
  awaiting_approval: { mark: 'waiting', note: 'Waiting for approval', spoken: '' },
  running: { mark: 'live', note: null, spoken: 'Running' },
  succeeded: { mark: 'done', note: null, spoken: 'Done' },
  failed: { mark: 'failed', note: 'Failed', spoken: '' },
  denied: { mark: 'stopped', note: 'Denied', spoken: '' },
  cancelled: { mark: 'stopped', note: 'Cancelled', spoken: '' },
};

/** A state that this version does not know never looks like a success. */
const wordsOf = (state: unknown): CallWords =>
  typeof state === 'string' && Object.hasOwn(CALL_WORDS, state)
    ? CALL_WORDS[state as ToolCallState]
    : { mark: 'idle', note: 'Unknown state', spoken: '' };

function formatArgs(args: unknown): string {
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args, null, 2) ?? '';
  } catch {
    return 'These arguments cannot be shown as JSON.';
  }
}

const elapsedOf = (call: ToolCall): number | null => {
  if (call.state === 'running' && isTime(call.startedAt)) return Math.max(0, Date.now() - call.startedAt);
  return isTime(call.durationMs) ? call.durationMs : null;
};

interface CallRow {
  readonly el: HTMLElement;
  update(call: ToolCall): void;
  tick(): void;
}

function createCallRow(doc: Document, speak: Speak, options: ToolCallTraceOptions): CallRow {
  let call: ToolCall;
  const mark = createLiveMark(doc);
  const label = make(doc, 'span', 'as-rt-label');
  const target = make(doc, 'span', 'as-rt-target');
  target.dir = 'ltr';
  const time = make(doc, 'span', 'as-rt-time');
  const spoken = make(doc, 'span', 'as-sr');
  const toggle = button(doc, 'as-rt-row', mark.el, label, target, spoken, time, icon(doc, 'chevron-right', 'as-rt-chevron'));
  const note = make(doc, 'span', 'as-rt-note');
  const pill = button(doc, 'as-rt-link as-press', 'Open in pill');
  pill.addEventListener('click', () => options.onOpenPill?.(call.id));
  const aside = make(doc, 'span', 'as-rt-aside', note);
  const line = make(doc, 'div', 'as-rt-line', toggle, aside);
  const fold = createFold(doc, toggle, false);
  fold.body.classList.add('as-rt-detail');
  const args = createTextBlock(doc, 'Arguments', 'the arguments', speak, options);
  const output = createTextBlock(doc, 'Output', 'the output', speak, options);
  const el = make(doc, 'li', 'as-rt-call', line, fold.panel);

  const tick = (): void => {
    const elapsed = elapsedOf(call);
    setTextIfChanged(time, elapsed === null ? '' : formatElapsed(elapsed));
  };
  return {
    el,
    tick,
    update(next) {
      call = next;
      const words = wordsOf(next.state);
      const isRunning = next.state === 'running';
      setAttrIfChanged(el, 'data-as-state', next.state);
      mark.set(words.mark);
      setTextIfChanged(label, revealBidiControls(isRunning ? (next.activeLabel ?? next.label) : next.label));
      label.classList.toggle('as-shimmer', isRunning);
      setTextIfChanged(target, revealBidiControls(next.target ?? ''));
      setAttrIfChanged(target, 'title', next.target ? revealBidiControls(next.target) : null);
      setTextIfChanged(spoken, words.spoken ? `, ${words.spoken}` : '');
      setTextIfChanged(note, words.note ?? '');
      tick();

      aside.hidden = words.note === null;
      const canOpen = next.state === 'awaiting_approval' && options.onOpenPill !== undefined;
      placeChildren(aside, canOpen ? [note, pill] : [note], getActiveElementInRoot(aside, doc));

      const blocks: Node[] = [];
      if (next.args !== undefined && next.args !== null) {
        args.set(formatArgs(next.args));
        blocks.push(args.el);
      }
      if (next.output) {
        output.set(next.output);
        blocks.push(output.el);
      }
      placeChildren(fold.body, blocks, getActiveElementInRoot(fold.body, doc));
      toggle.disabled = blocks.length === 0;
      if (blocks.length === 0) fold.set(false);
    },
  };
}

/** One row for each tool call, below one line that says how many there were. The rows fold away after the last one. */
export function renderToolCallTrace(trace: ToolCallTrace, options: ToolCallTraceOptions = {}): RichTranscriptView<ToolCallTrace> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-trace', options);
  root.setAttribute('aria-label', 'Tool calls');
  const speaker = createSpeaker(doc);
  const speak: Speak = (text) => setTextIfChanged(speaker, text);

  const mark = createLiveMark(doc);
  const label = make(doc, 'span', 'as-rt-label');
  const time = make(doc, 'span', 'as-rt-time');
  const toggle = button(doc, 'as-rt-row as-rt-summary', mark.el, label, time, icon(doc, 'chevron-right', 'as-rt-chevron'));
  const line = make(doc, 'div', 'as-rt-line', toggle);
  const list = make(doc, 'ol', 'as-rt-calls');
  /** What the person chose. Null: the trace decides. */
  let chosen: boolean | null = null;
  const fold = createFold(doc, toggle, true, (open) => {
    chosen = open;
    drawSummary();
  });
  fold.body.append(list);
  root.append(line, fold.panel, speaker);

  let rows = new Map<string, CallRow>();
  let data = trace;
  let isGroup = false;
  let folding: ReturnType<typeof setTimeout> | undefined;

  const isRunning = (): boolean => data.calls.some(({ state }) => state === 'running');
  const waiting = (): ToolCall | undefined => data.calls.find(({ state }) => state === 'awaiting_approval');
  const isOpenEnded = (): boolean =>
    data.live === true || data.calls.some(({ state }) => state === 'running' || state === 'drafting' || state === 'awaiting_approval');

  const total = (): number | null => {
    if (isTime(data.durationMs)) return data.durationMs;
    const times = data.calls.map(elapsedOf).filter(isTime);
    return times.length > 0 ? times.reduce((sum, ms) => sum + ms, 0) : null;
  };

  function drawTime(): void {
    const ms = total();
    setTextIfChanged(time, ms === null ? '' : formatElapsed(ms));
  }

  /** While the rows are visible, they say what happens. When they are folded, this line does. */
  function drawSummary(): void {
    const count = data.calls.length;
    const failed = data.calls.filter(({ state }) => state === 'failed').length;
    const running = data.calls.filter(({ state }) => state === 'running').at(-1);
    const isLive = isOpenEnded();
    const isFolded = !fold.isOpen();
    let text = `${isLive ? 'Using' : 'Used'} ${plural(count, 'tool')}`;
    let sign: LiveMark = failed > 0 ? 'failed' : data.calls.every(({ state }) => state === 'succeeded') ? 'done' : 'stopped';
    if (isLive) {
      sign = 'idle';
      if (isFolded && waiting()) {
        text = 'Waiting for approval';
        sign = 'waiting';
      } else if (isFolded && running) {
        text = [running.activeLabel ?? running.label, running.target].filter(Boolean).join(' ');
        sign = 'live';
      }
    }
    if (failed > 0) text += `, ${failed} failed`;
    mark.set(sign);
    label.classList.toggle('as-shimmer', sign === 'live');
    setTextIfChanged(label, revealBidiControls(text));
    drawTime();
  }

  const clock = createClock(root, () => {
    for (const row of rows.values()) row.tick();
    drawTime();
  });

  /** A person who reads a row keeps it. */
  const isInUse = (): boolean => {
    const active = getActiveElementInRoot(root, doc);
    return (active !== null && fold.panel.contains(active)) || list.querySelector('[aria-expanded="true"]') !== null;
  };

  function settle(): void {
    clearTimeout(folding);
    folding = undefined;
    if (chosen !== null) return;
    if (isOpenEnded()) return fold.set(true);
    if (!fold.isOpen()) return;
    folding = setTimeout(() => {
      if (chosen !== null || isOpenEnded() || isInUse()) return;
      fold.set(false);
      drawSummary();
    }, motionMs(root, '--as-motion-tool-group-fold'));
  }

  function update(next: ToolCallTrace): void {
    if (next.id !== data.id) {
      chosen = null;
      isGroup = false;
      rows = new Map();
      fold.set(true);
    }
    data = next;
    // One call that is over needs no line above it. A group that began keeps its line, so nothing jumps.
    isGroup ||= next.calls.length > 1 || next.live === true;
    line.hidden = !isGroup;
    root.toggleAttribute('data-as-single', !isGroup);

    const keys = uniqueKeys(next.calls);
    const known = rows;
    rows = new Map(keys.map((key) => [key, known.get(key) ?? createCallRow(doc, speak, options)]));
    next.calls.forEach((call, index) => rows.get(keys[index]!)!.update(call));
    placeChildren(list, Array.from(rows.values(), ({ el }) => el), getActiveElementInRoot(list, doc));

    if (isGroup) settle();
    drawSummary();
    setAttrIfChanged(root, 'data-as-state', waiting() ? 'waiting' : isOpenEnded() ? 'live' : 'settled');
    // Only the turning points speak. A word for each call would never end.
    const asks = waiting();
    speak(asks ? `Waiting for approval: ${[asks.label, asks.target].filter(Boolean).join(' ')}` : isOpenEnded() ? 'The agent uses tools' : (label.textContent ?? ''));
    clock.run(isRunning());
  }

  update(trace);
  // A trace from the history is over already, so it opens folded and nothing moves.
  if (isGroup && !isOpenEnded()) {
    clearTimeout(folding);
    fold.set(false);
    drawSummary();
  }
  return {
    element: root,
    update,
    destroy() {
      clearTimeout(folding);
      clock.run(false);
    },
  };
}

// ---------------------------------------------------------------- 2. the live thought

/** A label that rolls to its next text, while its width follows. */
function createRollingLabel(doc: Document): { readonly el: HTMLElement; set(text: string, isLive: boolean): void } {
  const el = make(doc, 'span', 'as-roll');
  let now: HTMLElement | null = null;
  let end: ReturnType<typeof setTimeout> | undefined;
  /** The last text leaves the page, and the width follows the text again. */
  const finish = (): void => {
    clearTimeout(end);
    for (const old of Array.from(el.children)) if (old !== now) old.remove();
    now?.removeAttribute('data-as-roll');
    el.style.removeProperty('width');
  };
  return {
    el,
    set(text, isLive) {
      const before = now;
      if (before?.textContent !== text) {
        const from = el.offsetWidth;
        finish();
        now = make(doc, 'span', 'as-roll-text', text);
        el.append(now);
        const ms = before && from > 0 ? motionMs(el, '--as-motion-slow') : 0;
        if (before && ms > 0) {
          before.setAttribute('data-as-roll', 'out');
          before.setAttribute('aria-hidden', 'true');
          const to = el.offsetWidth;
          now.setAttribute('data-as-roll', 'in');
          el.style.width = `${from}px`;
          void el.offsetWidth; // The transition starts at this width.
          el.style.width = `${to}px`;
          end = setTimeout(finish, ms);
        } else {
          before?.remove();
        }
      }
      now!.classList.toggle('as-shimmer', isLive);
    },
  };
}

/** What the agent thinks about, in one line. At the end it says how long that took, and the thoughts stay behind it. */
export function renderThinkingStatus(status: ThinkingStatus, options: RichTranscriptOptions = {}): RichTranscriptView<ThinkingStatus> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'div', 'as-rt-thinking', options);
  const speaker = createSpeaker(doc);
  const mark = createLiveMark(doc);
  const label = createRollingLabel(doc);
  const time = make(doc, 'span', 'as-rt-time');
  const toggle = button(doc, 'as-rt-row', mark.el, label.el, time, icon(doc, 'chevron-right', 'as-rt-chevron'));
  const fold = createFold(doc, toggle, false);
  fold.body.classList.add('as-rt-thoughts');
  root.append(make(doc, 'div', 'as-rt-line', toggle), fold.panel, speaker);

  let data = status;
  const elapsed = (): number | null => {
    if (data.state === 'thinking' && isTime(data.startedAt)) return Math.max(0, Date.now() - data.startedAt);
    return isTime(data.elapsedMs) ? data.elapsedMs : null;
  };
  const drawTime = (): void => {
    const ms = data.state === 'thinking' ? elapsed() : null;
    setTextIfChanged(time, ms === null ? '' : formatElapsed(ms));
  };
  const clock = createClock(root, drawTime);

  const labelText = (): string => {
    if (data.state === 'thinking') return revealBidiControls(data.phase) || 'Thinking';
    const ms = elapsed();
    const word = data.state === 'done' ? 'Thought' : 'Stopped';
    if (ms === null) return word;
    return `${word} ${data.state === 'done' ? 'for' : 'after'} ${ms < 1000 ? 'a moment' : formatDuration(ms)}`;
  };

  function update(next: ThinkingStatus): void {
    if (next.id !== data.id) fold.set(false);
    data = next;
    const isLive = next.state === 'thinking';
    const text = labelText();
    setAttrIfChanged(root, 'data-as-state', next.state);
    mark.set(isLive ? 'live' : next.state === 'done' ? 'done' : 'stopped');
    label.set(text, isLive);
    drawTime();
    setTextIfChanged(speaker, text);

    const thoughts = next.thoughts ?? [];
    thoughts.forEach((thought, index) => {
      const line = fold.body.children[index] ?? fold.body.appendChild(make(doc, 'p', 'as-rt-thought'));
      setTextIfChanged(line, revealBidiControls(thought));
    });
    while (fold.body.children.length > thoughts.length) fold.body.lastElementChild!.remove();
    toggle.disabled = thoughts.length === 0;
    if (thoughts.length === 0) fold.set(false);
    clock.run(isLive && isTime(next.startedAt));
  }

  update(status);
  return { element: root, update, destroy: () => clock.run(false) };
}

// ---------------------------------------------------------------- 3. a diff with its review

interface Hunk {
  /** The `@@` line. Empty for lines with no header. */
  readonly head: string;
  readonly file: string | null;
  readonly lines: readonly DiffLine[];
}

/** The parts of a diff between two `@@` lines. The names of the files stand in the head of the block. */
function splitHunks(source: string): readonly Hunk[] {
  const hunks: { head: string; file: string | null; lines: DiffLine[] }[] = [];
  const files = new Set<string>();
  let file: string | null = null;
  let isBetween = true;
  for (const line of parseDiff(source.replace(/\r?\n$/, ''))) {
    if (line.kind === 'header') {
      if (line.text.startsWith('@@')) {
        hunks.push({ head: line.text, file, lines: [] });
        isBetween = false;
      } else {
        isBetween = true;
        if (line.text.startsWith('+++ ')) {
          file = line.text.slice(4).replace(/^b\//, '').trim();
          files.add(file);
        }
      }
    } else if (!isBetween || hunks.length === 0) {
      if (hunks.length === 0) {
        hunks.push({ head: '', file, lines: [] });
        isBetween = false;
      }
      hunks.at(-1)!.lines.push(line);
    }
  }
  return files.size > 1 ? hunks : hunks.map((hunk) => ({ ...hunk, file: null }));
}

function hunkTitle({ head, lines }: Hunk): { readonly place: string; readonly context: string } {
  const numbers = lines.flatMap(({ newNumber, oldNumber }) => newNumber ?? oldNumber ?? []);
  const context = /^@@.*?@@\s*(.*)$/.exec(head)?.[1] ?? '';
  if (numbers.length === 0) return { place: 'Changes', context };
  const from = Math.min(numbers[0]!, numbers.at(-1)!);
  const to = Math.max(numbers[0]!, numbers.at(-1)!);
  return { place: from === to ? `Line ${from}` : `Lines ${from} to ${to}`, context };
}

/** Above this part of a line, the change is the line itself, and its words need no mark of their own. */
const REWRITTEN = 0.6;

function calmWords(line: DiffLine): DiffLine {
  if (!line.changed) return line;
  const [start, end] = line.changed;
  return end - start > line.text.trim().length * REWRITTEN ? { ...line, changed: null } : line;
}

const countKind = (hunks: readonly Hunk[], kind: DiffLine['kind']): number =>
  hunks.reduce((sum, { lines }) => sum + lines.filter((line) => line.kind === kind).length, 0);

const SEVERITY_WORDS: Readonly<Record<FindingSeverity, string>> = { critical: 'Critical', warning: 'Warning', note: 'Note' };
const severityOf = (value: unknown): FindingSeverity =>
  typeof value === 'string' && Object.hasOwn(SEVERITY_WORDS, value) ? (value as FindingSeverity) : 'note';

/** The change of one file, and below it what a reviewer found. An open finding marks its line in the diff. */
export function renderDiffReviewBlock(review: DiffReview, options: RichTranscriptOptions = {}): RichTranscriptView<DiffReview> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-diff', options);
  const speaker = createSpeaker(doc);
  const speak: Speak = (text) => setTextIfChanged(speaker, text);

  const folder = make(doc, 'span', 'as-rt-path-folder');
  const file = make(doc, 'span', 'as-rt-path-file');
  const path = make(doc, 'span', 'as-rt-path', folder, file);
  path.dir = 'ltr';
  const counts = make(doc, 'span', 'as-rt-counts');
  const copy = createCopyButton(doc, 'the diff', () => data.diff, speak, options);
  const hunkList = make(doc, 'div', 'as-rt-hunks');
  const block = make(doc, 'div', 'as-rt-object', make(doc, 'div', 'as-rt-object-head', icon(doc, 'diff'), path, counts, copy), hunkList);

  const findingsLabel = make(doc, 'span', 'as-rt-label');
  const findingsToggle = button(doc, 'as-rt-row', findingsLabel, icon(doc, 'chevron-right', 'as-rt-chevron'));
  const findingsLine = make(doc, 'div', 'as-rt-line', findingsToggle);
  const findingsFold = createFold(doc, findingsToggle, true, () => markLines());
  const findingList = make(doc, 'ul', 'as-rt-findings');
  findingsFold.body.append(findingList);
  root.append(block, findingsLine, findingsFold.panel, speaker);

  let data = review;
  let drawnDiff: string | null = null;
  let hunkFolds: Fold[] = [];
  let lineOf = new Map<number, { readonly el: HTMLElement; readonly fold: Fold }>();
  const findingRows = new Map<string, { readonly el: HTMLElement; readonly fold: Fold; update(finding: DiffFinding): void; line(): number | undefined }>();

  function drawHunk(hunk: Hunk, isOpen: boolean): HTMLElement {
    const { place, context } = hunkTitle(hunk);
    const title = [hunk.file, context].filter(Boolean).join('  ');
    const toggle = button(doc, 'as-rt-row as-rt-hunk-head', make(doc, 'span', 'as-rt-hunk-place', place), icon(doc, 'chevron-right', 'as-rt-chevron'));
    if (title) toggle.insertBefore(make(doc, 'span', 'as-rt-target', title), toggle.lastChild);
    const fold = createFold(doc, toggle, isOpen);
    hunkFolds.push(fold);
    const code = make(doc, 'code', 'as-rt-lines');
    hunk.lines.forEach((line, index) => {
      const el = make(doc, 'span', 'as-rt-diff-row', createDiffLine(doc, calmWords(line), index < hunk.lines.length - 1 ? `${line.text}\n` : line.text));
      el.setAttribute('data-as-diff', line.kind);
      // The stylesheet draws the numbers, so a copied selection holds only the code.
      el.setAttribute('data-as-old', String(line.oldNumber ?? ''));
      el.setAttribute('data-as-new', String(line.newNumber ?? ''));
      if (line.newNumber !== null && !hunk.file) lineOf.set(line.newNumber, { el, fold });
      code.append(el);
    });
    const digits = String(hunk.lines.reduce((most, { oldNumber, newNumber }) => Math.max(most, oldNumber ?? 0, newNumber ?? 0), 0)).length;
    code.style.setProperty('--as-rt-digits', String(digits));
    const pre = make(doc, 'pre', 'as-rt-code as-rt-diff-code', code);
    pre.tabIndex = 0;
    pre.dir = 'ltr';
    pre.setAttribute('role', 'region');
    pre.setAttribute('aria-label', `Changes, ${place.toLowerCase()}`);
    fold.body.append(pre);
    return make(doc, 'div', 'as-rt-hunk', toggle, fold.panel);
  }

  /** An open finding shows its line, and opens the part of the diff that holds it. */
  function markLines(): void {
    const open = findingsFold.isOpen()
      ? Array.from(findingRows.values()).filter(({ fold }) => fold.isOpen()).map(({ line }) => line())
      : [];
    for (const [number, { el }] of lineOf) el.toggleAttribute('data-as-marked', open.includes(number));
  }

  function createFindingRow(): { el: HTMLElement; fold: Fold; update(finding: DiffFinding): void; line(): number | undefined } {
    let line: number | undefined;
    const sign = make(doc, 'span', 'as-rt-severity');
    sign.setAttribute('aria-hidden', 'true');
    const title = make(doc, 'span', 'as-rt-label');
    const facts = make(doc, 'span', 'as-rt-time');
    const toggle = button(doc, 'as-rt-row as-rt-finding-head', sign, title, facts, icon(doc, 'chevron-right', 'as-rt-chevron'));
    const fold = createFold(doc, toggle, false, (open) => {
      if (open && line !== undefined) lineOf.get(line)?.fold.set(true);
      markLines();
    });
    const detail = make(doc, 'p', 'as-rt-finding-detail');
    fold.body.append(detail);
    return {
      el: make(doc, 'li', 'as-rt-finding', toggle, fold.panel),
      fold,
      line: () => line,
      update(finding) {
        const severity = severityOf(finding.severity);
        line = finding.line;
        setAttrIfChanged(sign, 'data-as-severity', severity);
        setTextIfChanged(title, revealBidiControls(finding.title));
        setTextIfChanged(facts, [SEVERITY_WORDS[severity], line === undefined ? null : `line ${line}`].filter(Boolean).join(', '));
        setTextIfChanged(detail, revealBidiControls(finding.detail ?? ''));
        toggle.disabled = !finding.detail;
        if (!finding.detail) fold.set(false);
      },
    };
  }

  function update(next: DiffReview): void {
    data = next;
    const shown = revealBidiControls(next.path);
    const cut = shown.lastIndexOf('/') + 1;
    root.setAttribute('aria-label', `Changes in ${shown}`);
    setTextIfChanged(folder, shown.slice(0, cut));
    setTextIfChanged(file, shown.slice(cut));
    setAttrIfChanged(path, 'title', shown);

    if (next.diff !== drawnDiff) {
      drawnDiff = next.diff;
      const hunks = splitHunks(next.diff);
      const wasOpen = hunkFolds.map((fold) => fold.isOpen());
      hunkFolds = [];
      lineOf = new Map();
      hunkList.replaceChildren(...hunks.map((hunk, index) => drawHunk(hunk, wasOpen[index] ?? true)));
      const [added, removed] = [countKind(hunks, 'added'), countKind(hunks, 'removed')];
      setTextIfChanged(counts, `+${added} \u2212${removed}`);
      counts.setAttribute('role', 'img');
      counts.setAttribute('aria-label', `${plural(added, 'line')} added, ${removed} removed`);
    }

    const findings = next.findings ?? [];
    const keys = uniqueKeys(findings);
    for (const key of Array.from(findingRows.keys())) if (!keys.includes(key)) findingRows.delete(key);
    findings.forEach((finding, index) => {
      const key = keys[index]!;
      if (!findingRows.has(key)) findingRows.set(key, createFindingRow());
      findingRows.get(key)!.update(finding);
    });
    placeChildren(findingList, keys.map((key) => findingRows.get(key)!.el), getActiveElementInRoot(findingList, doc));
    setTextIfChanged(findingsLabel, plural(findings.length, 'finding'));
    findingsLine.hidden = findings.length === 0;
    findingsFold.panel.hidden = findings.length === 0;
    markLines();
  }

  update(review);
  return { element: root, update, destroy: () => undefined };
}

// ---------------------------------------------------------------- 4. an error with its stack

/** What failed in one or two lines, with its command. The stack waits behind a button. */
export function renderStructuredError(error: StructuredError, options: StructuredErrorOptions = {}): RichTranscriptView<StructuredError> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-error', options);
  const speaker = createSpeaker(doc);
  const speak: Speak = (text) => setTextIfChanged(speaker, text);
  let data = error;

  const mark = createLiveMark(doc);
  mark.set('failed');
  const title = make(doc, 'p', 'as-rt-error-title');
  const detail = make(doc, 'p', 'as-rt-error-detail');
  const code = make(doc, 'span', 'as-rt-error-code');
  const command = make(doc, 'code', 'as-rt-target');
  command.dir = 'ltr';
  const facts = make(doc, 'div', 'as-rt-error-facts');

  const report = (): string =>
    [data.title, data.detail, data.command && `$ ${data.command}`, isExit(data.exitCode) && `Exit code ${data.exitCode}`, data.stack && `\n${stripAnsi(data.stack)}`]
      .filter(Boolean)
      .join('\n');
  const copy = createCopyButton(doc, 'the error', report, speak, options);
  const retry = button(doc, 'as-rt-link as-press', 'Try again');
  retry.addEventListener('click', () => options.onRetry?.(data.id));
  const retryLink = make(doc, 'a', 'as-rt-link as-press', 'Try again');
  retryLink.rel = 'noopener noreferrer';
  const actions = make(doc, 'div', 'as-rt-actions');

  const stackLabel = make(doc, 'span', 'as-rt-label');
  const toggle = button(doc, 'as-rt-row', stackLabel, icon(doc, 'chevron-right', 'as-rt-chevron'));
  const stackLine = make(doc, 'div', 'as-rt-line', toggle);
  const fold = createFold(doc, toggle, false);
  const block = createTextBlock(doc, 'Stack trace', null, speak, options);
  fold.body.classList.add('as-rt-detail');
  fold.body.append(block.el);

  const text = make(doc, 'div', 'as-rt-error-text', title);
  root.append(make(doc, 'div', 'as-rt-error-head', mark.el, text, actions), stackLine, fold.panel, speaker);

  function update(next: StructuredError): void {
    data = next;
    const shown = revealBidiControls(next.title);
    root.setAttribute('aria-label', `Error: ${shown}`);
    setTextIfChanged(title, shown);
    setTextIfChanged(detail, revealBidiControls(next.detail ?? ''));
    setTextIfChanged(code, isExit(next.exitCode) ? `Exit code ${next.exitCode}` : '');
    setTextIfChanged(command, revealBidiControls(next.command ?? ''));
    setAttrIfChanged(command, 'title', next.command ? revealBidiControls(next.command) : null);
    facts.replaceChildren(...(next.command ? [command] : []), ...(isExit(next.exitCode) ? [code] : []));
    text.replaceChildren(title, ...(next.detail ? [detail] : []), ...(facts.hasChildNodes() ? [facts] : []));

    const href = resolveSafeLinkUrl(next.retryHref);
    if (href) retryLink.href = href;
    placeChildren(actions, [...(options.onRetry ? [retry] : href ? [retryLink] : []), copy], getActiveElementInRoot(actions, doc));

    block.set(next.stack ?? '');
    const lines = next.stack ? stripAnsi(next.stack).trimEnd().split('\n').length : 0;
    setTextIfChanged(stackLabel, `Stack trace, ${plural(lines, 'line')}`);
    stackLine.hidden = lines === 0;
    fold.panel.hidden = lines === 0;
  }

  update(error);
  return { element: root, update, destroy: () => undefined };
}

const isExit = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
