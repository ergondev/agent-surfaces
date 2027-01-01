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
import {
  boundDiagnosticReasonV1,
  isFailureOriginV1,
  isNonNegotiableDisplayCategoryV1,
  resolveFailureOriginBadgeV1,
  resolveVendorExtensionDisplayV1,
  type FailureCategoryV1,
  type FailureOriginV1,
  type FailureStageV1,
  type VendorExtensionDisplayModeV1,
  type VendorExtensionItemCategoryV1,
} from '../contracts/vendor-extension-display.v1.js';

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
  /** Structured failure provenance origin (`host`, `runtime`, `launcher`, `transport`, `protocol`, `provider`, `agent`, `tool`). */
  readonly origin?: FailureOriginV1;
  /** Failure lifecycle stage (for example `pre_start`, `mid_stream`, `post_output`). */
  readonly stage?: FailureStageV1;
  /** Normalised failure category (for example `launch_failure`, `sqlite_busy`, `rate_limit`). */
  readonly category?: FailureCategoryV1;
  /** Whether the turn was accepted before failing. */
  readonly turnAccepted?: boolean;
  /** Whether the failure may be retried safely. */
  readonly retryable?: boolean;
  /** Optional upstream HTTP status code. */
  readonly httpStatus?: number;
  /** Optional ISO timestamp when a limit or quota resets. */
  readonly resetAt?: string;
  /** Optional bounded diagnostic reason text. */
  readonly reason?: string;
  /** Optional display category; defaults to `'terminal_failure'` when provenance is set. */
  readonly displayCategory?: VendorExtensionItemCategoryV1;
  /** Optional raw payload shown in the debug inspector when mode is `'expanded'`. */
  readonly rawPayload?: unknown;
  /** Optional validation diagnostic shown when mode is `'expanded'`. */
  readonly validationDiagnostic?: string;
}

export interface StructuredErrorOptions extends RichTranscriptOptions {
  readonly onRetry?: (errorId: string) => void;
  /** Controls visibility and inspector disclosure. Terminal failures and pending questions are never hidden. */
  readonly vendorExtensionDisplayMode?: VendorExtensionDisplayModeV1;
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
  const originBadge = make(doc, 'span', 'as-rt-origin-badge');
  originBadge.setAttribute('role', 'status');
  const title = make(doc, 'p', 'as-rt-error-title');
  const detail = make(doc, 'p', 'as-rt-error-detail');
  const reasonEl = make(doc, 'p', 'as-rt-error-reason');
  const code = make(doc, 'span', 'as-rt-error-code');
  const command = make(doc, 'code', 'as-rt-target');
  command.dir = 'ltr';
  const provenanceMeta = make(doc, 'div', 'as-rt-error-provenance');
  const facts = make(doc, 'div', 'as-rt-error-facts');

  const inspectorBlock = createTextBlock(doc, 'Raw JSON & diagnostics', 'the raw diagnostics', speak, options);
  const inspectorWrap = make(doc, 'div', 'as-rt-error-inspector', inspectorBlock.el);

  const report = (): string =>
    [
      data.origin && isFailureOriginV1(data.origin)
        ? `Origin: ${resolveFailureOriginBadgeV1(data.origin).label}`
        : null,
      data.stage && `Stage: ${data.stage}`,
      data.category && `Category: ${data.category}`,
      typeof data.turnAccepted === 'boolean' && `Turn accepted: ${data.turnAccepted ? 'yes' : 'no'}`,
      typeof data.retryable === 'boolean' && `Retryable: ${data.retryable ? 'yes' : 'no'}`,
      isHttpStatus(data.httpStatus) && `HTTP ${data.httpStatus}`,
      data.resetAt && `Resets at: ${data.resetAt}`,
      data.title,
      data.detail,
      data.reason && boundDiagnosticReasonV1(data.reason),
      data.command && `$ ${data.command}`,
      isExit(data.exitCode) && `Exit code ${data.exitCode}`,
      data.stack && `\n${stripAnsi(data.stack)}`,
    ]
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

  function addMetaChip(parent: HTMLElement, textContent: string, kind: string): void {
    const chip = make(doc, 'span', 'as-rt-meta-chip', textContent);
    chip.setAttribute('data-as-meta', kind);
    parent.append(chip);
  }

  function update(next: StructuredError): void {
    data = next;
    // B5: structured failure envelopes and non-negotiable categories can never be hidden
    // by a caller-supplied displayCategory or display mode.
    const requestedCategory = next.displayCategory ?? 'terminal_failure';
    const category = isNonNegotiableDisplayCategoryV1(requestedCategory)
      ? requestedCategory
      : 'terminal_failure';
    const resolution = resolveVendorExtensionDisplayV1(options.vendorExtensionDisplayMode, category, false);
    root.hidden = !resolution.visible;
    root.setAttribute('data-as-display-mode', resolution.mode);
    root.setAttribute('data-as-presentation', resolution.presentation);
    if (resolution.forcedVisible) {
      root.setAttribute('data-as-forced-visible', 'true');
    } else {
      root.removeAttribute('data-as-forced-visible');
    }

    const shown = revealBidiControls(next.title);
    root.setAttribute('aria-label', `Error: ${shown}`);
    setTextIfChanged(title, shown);
    setTextIfChanged(detail, revealBidiControls(next.detail ?? ''));

    const boundedReason = next.reason ? revealBidiControls(boundDiagnosticReasonV1(next.reason)) : '';
    setTextIfChanged(reasonEl, boundedReason);

    provenanceMeta.replaceChildren();
    if (next.origin && isFailureOriginV1(next.origin)) {
      const badge = resolveFailureOriginBadgeV1(next.origin);
      setTextIfChanged(originBadge, badge.label);
      originBadge.setAttribute('aria-label', badge.ariaLabel);
      originBadge.setAttribute('data-as-origin', badge.origin);
      originBadge.setAttribute('data-as-tone', badge.tone);
      originBadge.setAttribute('data-as-highlighted', badge.highlighted ? 'true' : 'false');
      root.setAttribute('data-as-origin', badge.origin);
      provenanceMeta.append(originBadge);
    } else {
      root.removeAttribute('data-as-origin');
    }
    if (next.stage) addMetaChip(provenanceMeta, `Stage: ${revealBidiControls(next.stage)}`, 'stage');
    if (next.category) addMetaChip(provenanceMeta, `Category: ${revealBidiControls(next.category)}`, 'category');
    if (typeof next.turnAccepted === 'boolean') {
      addMetaChip(provenanceMeta, next.turnAccepted ? 'Turn accepted' : 'Turn not accepted', 'turn-accepted');
    }
    if (typeof next.retryable === 'boolean') {
      addMetaChip(provenanceMeta, next.retryable ? 'Retryable' : 'Non-retryable', 'retryable');
    }
    if (isHttpStatus(next.httpStatus)) {
      addMetaChip(provenanceMeta, `HTTP ${next.httpStatus}`, 'http-status');
    }
    if (next.resetAt) {
      addMetaChip(provenanceMeta, `Resets at ${revealBidiControls(next.resetAt)}`, 'reset-at');
    }

    setTextIfChanged(code, isExit(next.exitCode) ? `Exit code ${next.exitCode}` : '');
    setTextIfChanged(command, revealBidiControls(next.command ?? ''));
    setAttrIfChanged(command, 'title', next.command ? revealBidiControls(next.command) : null);
    facts.replaceChildren(...(next.command ? [command] : []), ...(isExit(next.exitCode) ? [code] : []));
    text.replaceChildren(
      ...(provenanceMeta.hasChildNodes() ? [provenanceMeta] : []),
      title,
      ...(next.detail ? [detail] : []),
      ...(boundedReason ? [reasonEl] : []),
      ...(facts.hasChildNodes() ? [facts] : []),
    );

    const href = resolveSafeLinkUrl(next.retryHref);
    if (href) retryLink.href = href;
    placeChildren(actions, [...(options.onRetry ? [retry] : href ? [retryLink] : []), copy], getActiveElementInRoot(actions, doc));

    const showInspector =
      resolution.includeInspector && (next.rawPayload !== undefined || next.validationDiagnostic !== undefined);
    inspectorWrap.hidden = !showInspector;
    if (showInspector) {
      const inspectorLines: string[] = [];
      if (next.validationDiagnostic) {
        inspectorLines.push(`Validation: ${revealBidiControls(next.validationDiagnostic)}`);
      }
      if (next.rawPayload !== undefined) {
        inspectorLines.push(formatArgs(next.rawPayload));
      }
      inspectorBlock.set(inspectorLines.join('\n\n'));
      if (!inspectorWrap.isConnected) {
        root.insertBefore(inspectorWrap, stackLine);
      }
    } else if (inspectorWrap.parentElement === root) {
      inspectorWrap.remove();
    }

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
const isHttpStatus = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;

// ---------------------------------------------------------------- 5. multi-agent delegation tree & swimlane run

export type DelegationAgentState = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'blocked' | 'cancelled';

export interface DelegationSpan {
  readonly id: string;
  readonly kind: 'think' | 'work' | 'wait';
  readonly startMs: number;
  readonly durationMs: number;
  readonly label?: string;
}

export interface DelegationHandoff {
  readonly id: string;
  readonly fromAgentId: string;
  readonly toAgentId: string;
  readonly atMs: number;
  readonly label?: string;
}

export interface DelegationAgent {
  readonly id: string;
  readonly name: string;
  readonly role?: string;
  readonly state: DelegationAgentState;
  readonly slot?: number;
  readonly summary?: string;
  readonly startedAt?: number;
  readonly durationMs?: number;
  readonly spans: readonly DelegationSpan[];
}

export interface DelegationRun {
  readonly id: string;
  readonly title: string;
  readonly plan?: string;
  readonly totalMs?: number;
  readonly playheadMs?: number;
  readonly live?: boolean;
  readonly agents: readonly DelegationAgent[];
  readonly handoffs?: readonly DelegationHandoff[];
}

export interface DelegationRunOptions extends RichTranscriptOptions {
  /** Opens the host attention pill for a waiting or blocked agent. */
  readonly onOpenPill?: (agentId: string) => void;
  /** Called whenever the user scrubs, steps, or plays the replay playhead. */
  readonly onPlayheadChange?: (ms: number) => void;
  /** Step increment in milliseconds for Step Back / Step Forward. */
  readonly replayStepMs?: number;
}

const DELEGATION_STATE_WORDS: Readonly<Record<DelegationAgentState, { readonly mark: LiveMark; readonly label: string }>> = {
  queued: { mark: 'idle', label: 'Queued' },
  running: { mark: 'live', label: 'Running' },
  waiting: { mark: 'waiting', label: 'Waiting for approval' },
  succeeded: { mark: 'done', label: 'Done' },
  failed: { mark: 'failed', label: 'Failed' },
  blocked: { mark: 'waiting', label: 'Blocked' },
  cancelled: { mark: 'stopped', label: 'Cancelled' },
};

const delegationWordsOf = (state: unknown): { readonly mark: LiveMark; readonly label: string } =>
  typeof state === 'string' && Object.hasOwn(DELEGATION_STATE_WORDS, state)
    ? DELEGATION_STATE_WORDS[state as DelegationAgentState]
    : { mark: 'idle', label: 'Unknown' };

const participantVar = (slot: number): string => `var(--as-participant-${((Math.max(1, Math.floor(slot)) - 1) % 8) + 1})`;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function computeDelegationTotalMs(run: DelegationRun): number {
  if (isTime(run.totalMs) && run.totalMs > 0) return run.totalMs;
  let max = 0;
  for (const agent of run.agents) {
    for (const span of agent.spans) {
      const end = (isTime(span.startMs) ? span.startMs : 0) + (isTime(span.durationMs) ? span.durationMs : 0);
      if (end > max) max = end;
    }
    if (isTime(agent.durationMs) && agent.durationMs > max) max = agent.durationMs;
  }
  for (const handoff of run.handoffs ?? []) {
    if (isTime(handoff.atMs) && handoff.atMs > max) max = handoff.atMs;
  }
  return max > 0 ? max : 1000;
}

/** Parallel agent lane cards with shared-axis swimlanes, handoff connectors, and interactive replay controls. */
export function renderDelegationRun(run: DelegationRun, options: DelegationRunOptions = {}): RichTranscriptView<DelegationRun> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-delegation', options);
  const speaker = createSpeaker(doc);

  const titleEl = make(doc, 'h3', 'as-rt-delegation-title');
  const planEl = make(doc, 'p', 'as-rt-delegation-plan');
  const metaEl = make(doc, 'span', 'as-rt-time');
  const head = make(doc, 'div', 'as-rt-delegation-head', make(doc, 'div', 'as-rt-delegation-heading', titleEl, planEl), metaEl);

  const topRail = make(doc, 'div', 'as-rt-rail as-rt-rail-top');
  topRail.setAttribute('aria-hidden', 'true');
  const lanes = make(doc, 'div', 'as-rt-lanes');
  lanes.setAttribute('role', 'list');
  lanes.setAttribute('aria-label', 'Parallel agent lanes');
  const bottomRail = make(doc, 'div', 'as-rt-rail as-rt-rail-bottom');
  bottomRail.setAttribute('aria-hidden', 'true');

  const swimHeader = make(doc, 'div', 'as-rt-swim-header');
  const swimAxis = make(doc, 'div', 'as-rt-swim-axis');
  const tickStart = make(doc, 'span', 'as-rt-time', '0.0s');
  const tickMid = make(doc, 'span', 'as-rt-time');
  const tickEnd = make(doc, 'span', 'as-rt-time');
  swimAxis.append(tickStart, tickMid, tickEnd);
  swimHeader.append(make(doc, 'span', 'as-rt-swim-axis-label', 'Timeline'), swimAxis);
  const swimRows = make(doc, 'div', 'as-rt-swim-rows');
  const swimWrap = make(doc, 'div', 'as-rt-swimlanes', swimHeader, swimRows);

  // Interactive replay controls
  const playBtn = button(doc, 'as-rt-action as-press as-rt-replay-btn', icon(doc, 'play'));
  playBtn.setAttribute('aria-label', 'Play timeline replay');
  playBtn.setAttribute('aria-pressed', 'false');
  const stepBackBtn = button(doc, 'as-rt-action as-press as-rt-replay-btn', icon(doc, 'chevron-right', 'as-rt-icon as-rt-icon-flip'));
  stepBackBtn.setAttribute('aria-label', 'Step back');
  const stepFwdBtn = button(doc, 'as-rt-action as-press as-rt-replay-btn', icon(doc, 'chevron-right'));
  stepFwdBtn.setAttribute('aria-label', 'Step forward');
  const scrub = doc.createElement('input');
  scrub.type = 'range';
  scrub.className = 'as-rt-scrub';
  scrub.min = '0';
  scrub.setAttribute('aria-label', 'Replay timeline position');
  const readout = make(doc, 'span', 'as-rt-time as-rt-playhead-readout');
  const replayBar = make(doc, 'div', 'as-rt-replay', stepBackBtn, playBtn, stepFwdBtn, scrub, readout);
  replayBar.setAttribute('role', 'group');
  replayBar.setAttribute('aria-label', 'Timeline replay controls');

  root.append(head, topRail, lanes, bottomRail, swimWrap, replayBar, speaker);

  let data = run;
  let totalMs = computeDelegationTotalMs(run);
  let playheadMs = isTime(run.playheadMs) ? clamp(run.playheadMs, 0, totalMs) : run.live ? totalMs : 0;
  let playing = false;
  let replayTimer: ReturnType<typeof setInterval> | undefined;
  let laneMap = new Map<string, ReturnType<typeof createLaneCard>>();
  const playheadEls: HTMLElement[] = [];

  const stepSize = (): number => (isTime(options.replayStepMs) && options.replayStepMs > 0 ? options.replayStepMs : Math.max(100, Math.round(totalMs / 10)));

  const updatePlayheadVisuals = (notify: boolean): void => {
    const pct = totalMs > 0 ? clamp((playheadMs / totalMs) * 100, 0, 100) : 0;
    scrub.max = String(totalMs);
    scrub.step = String(Math.max(50, Math.round(totalMs / 100)));
    scrub.value = String(Math.round(playheadMs));
    setTextIfChanged(readout, `${formatElapsed(playheadMs)} / ${formatElapsed(totalMs)}`);
    scrub.setAttribute('aria-valuetext', `${formatElapsed(playheadMs)} of ${formatElapsed(totalMs)}`);
    for (const el of playheadEls) {
      el.style.insetInlineStart = `${pct}%`;
    }
    if (notify) options.onPlayheadChange?.(playheadMs);
  };

  const stopReplay = (): void => {
    if (replayTimer !== undefined) {
      clearInterval(replayTimer);
      replayTimer = undefined;
    }
    playing = false;
    playBtn.setAttribute('aria-pressed', 'false');
    playBtn.setAttribute('aria-label', 'Play timeline replay');
    playBtn.replaceChildren(icon(doc, 'play'));
  };

  const startReplay = (): void => {
    if (playheadMs >= totalMs) playheadMs = 0;
    playing = true;
    playBtn.setAttribute('aria-pressed', 'true');
    playBtn.setAttribute('aria-label', 'Pause timeline replay');
    playBtn.replaceChildren(icon(doc, 'pause'));
    const isReduced = root.closest('[data-as-motion="reduced"]') !== null || doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const intervalMs = isReduced ? 450 : 100;
    const delta = isReduced ? stepSize() : Math.max(50, Math.round(totalMs / 60));
    clearInterval(replayTimer);
    replayTimer = setInterval(() => {
      playheadMs = clamp(playheadMs + delta, 0, totalMs);
      updatePlayheadVisuals(true);
      if (playheadMs >= totalMs) stopReplay();
    }, intervalMs);
    updatePlayheadVisuals(true);
  };

  playBtn.addEventListener('click', () => {
    if (playing) stopReplay();
    else startReplay();
  });
  stepBackBtn.addEventListener('click', () => {
    stopReplay();
    playheadMs = clamp(playheadMs - stepSize(), 0, totalMs);
    updatePlayheadVisuals(true);
  });
  stepFwdBtn.addEventListener('click', () => {
    stopReplay();
    playheadMs = clamp(playheadMs + stepSize(), 0, totalMs);
    updatePlayheadVisuals(true);
  });
  scrub.addEventListener('input', () => {
    stopReplay();
    const val = Number(scrub.value);
    if (Number.isFinite(val)) {
      playheadMs = clamp(val, 0, totalMs);
      updatePlayheadVisuals(true);
    }
  });

  const clock = createClock(root, () => {
    const keys = uniqueKeys(data.agents);
    for (let i = 0; i < data.agents.length; i++) {
      const agent = data.agents[i]!;
      if (agent.state === 'running' && isTime(agent.startedAt)) {
        const entry = laneMap.get(keys[i]!);
        if (entry) setTextIfChanged(entry.time, formatElapsed(Math.max(0, Date.now() - agent.startedAt)));
      }
    }
  });

  function createLaneCard(agentId: string) {
    const dot = make(doc, 'span', 'as-rt-join-dot');
    dot.setAttribute('aria-hidden', 'true');
    const mark = createLiveMark(doc);
    const name = make(doc, 'span', 'as-rt-lane-name');
    const role = make(doc, 'span', 'as-rt-lane-role');
    const stateText = make(doc, 'span', 'as-rt-note');
    const summary = make(doc, 'p', 'as-rt-lane-summary');
    const time = make(doc, 'span', 'as-rt-time');
    const pill = button(doc, 'as-rt-link as-press', 'Open in pill');
    pill.addEventListener('click', () => options.onOpenPill?.(agentId));
    const aside = make(doc, 'div', 'as-rt-lane-foot', stateText);
    const top = make(doc, 'div', 'as-rt-lane-head', dot, make(doc, 'div', 'as-rt-lane-id', name, role), mark.el);
    const el = make(doc, 'article', 'as-rt-lane as-rt-object', top, summary, aside);
    el.setAttribute('role', 'listitem');
    return { el, dot, mark, name, role, stateText, summary, time, pill, aside };
  }

  function update(next: DelegationRun): void {
    const idChanged = next.id !== data.id;
    data = next;
    totalMs = computeDelegationTotalMs(next);
    if (isTime(next.playheadMs)) playheadMs = clamp(next.playheadMs, 0, totalMs);
    else if (idChanged) playheadMs = next.live ? totalMs : 0;
    else playheadMs = clamp(playheadMs, 0, totalMs);

    const shownTitle = revealBidiControls(next.title);
    root.setAttribute('aria-label', `Delegation run: ${shownTitle}`);
    setTextIfChanged(titleEl, shownTitle);
    setTextIfChanged(planEl, revealBidiControls(next.plan ?? ''));
    planEl.hidden = !next.plan;

    const doneCount = next.agents.filter((a) => a.state === 'succeeded').length;
    setTextIfChanged(metaEl, `${doneCount} of ${next.agents.length} done \u00b7 ${formatElapsed(totalMs)}`);
    setTextIfChanged(tickMid, formatElapsed(totalMs / 2));
    setTextIfChanged(tickEnd, formatElapsed(totalMs));

    const keys = uniqueKeys(next.agents);
    const nextMap = new Map<string, ReturnType<typeof createLaneCard>>();
    const laneIndexById = new Map<string, number>();

    next.agents.forEach((agent, index) => {
      const key = keys[index]!;
      laneIndexById.set(agent.id, index);
      const entry = laneMap.get(key) ?? createLaneCard(agent.id);
      nextMap.set(key, entry);
      const color = participantVar(agent.slot ?? index + 1);
      const words = delegationWordsOf(agent.state);
      entry.el.style.setProperty('--as-rt-lane-color', color);
      setAttrIfChanged(entry.el, 'data-as-state', agent.state);
      entry.mark.set(words.mark);
      setTextIfChanged(entry.name, revealBidiControls(agent.name));
      setTextIfChanged(entry.role, revealBidiControls(agent.role ?? ''));
      entry.role.hidden = !agent.role;
      setTextIfChanged(entry.stateText, words.label);
      setTextIfChanged(entry.summary, revealBidiControls(agent.summary ?? ''));
      entry.summary.hidden = !agent.summary;
      const elapsed = agent.state === 'running' && isTime(agent.startedAt) ? Math.max(0, Date.now() - agent.startedAt) : isTime(agent.durationMs) ? agent.durationMs : null;
      setTextIfChanged(entry.time, elapsed === null ? '' : formatElapsed(elapsed));
      const canOpen = (agent.state === 'waiting' || agent.state === 'blocked') && options.onOpenPill !== undefined;
      placeChildren(entry.aside, canOpen ? [entry.stateText, entry.time, entry.pill] : [entry.stateText, entry.time], getActiveElementInRoot(entry.aside, doc));
    });
    laneMap = nextMap;
    placeChildren(lanes, Array.from(laneMap.values(), (entry) => entry.el), getActiveElementInRoot(lanes, doc));

    // Draw top and bottom rail join dots
    const makeDots = (): HTMLElement[] =>
      next.agents.map((agent, index) => {
        const dot = make(doc, 'span', 'as-rt-join-dot');
        dot.style.setProperty('--as-rt-lane-color', participantVar(agent.slot ?? index + 1));
        return dot;
      });
    topRail.replaceChildren(...makeDots());
    bottomRail.replaceChildren(...makeDots());

    // Draw shared-axis swimlanes
    playheadEls.length = 0;
    const rowNodes: HTMLElement[] = [];
    const handoffs = next.handoffs ?? [];

    next.agents.forEach((agent, index) => {
      const color = participantVar(agent.slot ?? index + 1);
      const label = make(doc, 'span', 'as-rt-swim-label', revealBidiControls(agent.name));
      const track = make(doc, 'div', 'as-rt-swim-track');
      track.style.setProperty('--as-rt-lane-color', color);
      track.setAttribute('role', 'img');
      const trackParts: string[] = [];

      for (const span of agent.spans) {
        const start = clamp(isTime(span.startMs) ? span.startMs : 0, 0, totalMs);
        const width = clamp(isTime(span.durationMs) ? span.durationMs : 0, 0, totalMs - start);
        const bar = make(doc, 'span', 'as-rt-span');
        bar.setAttribute('data-as-kind', span.kind);
        bar.setAttribute('aria-hidden', 'true');
        bar.style.insetInlineStart = `${(start / totalMs) * 100}%`;
        bar.style.width = `${Math.max(1.5, (width / totalMs) * 100)}%`;
        const spanText = span.label ? revealBidiControls(span.label) : span.kind;
        if (span.label) bar.title = spanText;
        trackParts.push(`${spanText} ${formatElapsed(start)} to ${formatElapsed(start + width)}`);
        track.append(bar);
      }

      for (const h of handoffs) {
        if (h.fromAgentId === agent.id || h.toAgentId === agent.id) {
          const fromIdx = laneIndexById.get(h.fromAgentId);
          const toIdx = laneIndexById.get(h.toAgentId);
          if (fromIdx !== undefined && toIdx !== undefined) {
            const connector = make(doc, 'span', 'as-rt-handoff');
            connector.style.insetInlineStart = `${clamp((h.atMs / totalMs) * 100, 0, 100)}%`;
            connector.setAttribute('data-as-edge', h.fromAgentId === agent.id ? 'from' : 'to');
            connector.setAttribute('aria-hidden', 'true');
            const handoffText = h.label ? revealBidiControls(h.label) : 'handoff';
            if (h.label) connector.title = handoffText;
            trackParts.push(`${handoffText} at ${formatElapsed(clamp(h.atMs, 0, totalMs))}`);
            track.append(connector);
          }
        }
      }
      track.setAttribute(
        'aria-label',
        trackParts.length > 0
          ? `${revealBidiControls(agent.name)} timeline: ${trackParts.join(', ')}`
          : `${revealBidiControls(agent.name)} timeline: no activity`,
      );

      const playhead = make(doc, 'span', 'as-rt-playhead');
      playhead.setAttribute('aria-hidden', 'true');
      playheadEls.push(playhead);
      track.append(playhead);

      const row = make(doc, 'div', 'as-rt-swim-row', label, track);
      setAttrIfChanged(row, 'data-as-state', agent.state);
      rowNodes.push(row);
    });
    swimRows.replaceChildren(...rowNodes);
    updatePlayheadVisuals(false);

    const anyWaiting = next.agents.find((a) => a.state === 'waiting' || a.state === 'blocked');
    setTextIfChanged(
      speaker,
      anyWaiting ? `${revealBidiControls(anyWaiting.name)}: ${delegationWordsOf(anyWaiting.state).label}` : `${doneCount} of ${next.agents.length} agents done`,
    );
    clock.run(next.agents.some((a) => a.state === 'running' && isTime(a.startedAt)));
  }

  update(run);
  return {
    element: root,
    update,
    destroy() {
      stopReplay();
      clock.run(false);
    },
  };
}

// ---------------------------------------------------------------- 6. run plan & step timeline

export type RunPlanStepState = 'done' | 'active' | 'pending' | 'failed' | 'needs_approval' | 'skipped';

export interface RunPlanStep {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly state: RunPlanStepState;
  readonly startedAt?: number;
  readonly durationMs?: number;
  readonly isGate?: boolean;
}

export interface RunPlan {
  readonly id: string;
  readonly title?: string;
  readonly steps: readonly RunPlanStep[];
}

export interface RunPlanOptions extends RichTranscriptOptions {
  /** Opens the host attention pill at a gate step that needs approval. */
  readonly onOpenPill?: (stepId: string) => void;
}

const PLAN_STATE_WORDS: Readonly<Record<RunPlanStepState, { readonly mark: LiveMark; readonly label: string }>> = {
  done: { mark: 'done', label: 'Done' },
  active: { mark: 'live', label: 'In progress' },
  pending: { mark: 'idle', label: 'Pending' },
  failed: { mark: 'failed', label: 'Failed' },
  needs_approval: { mark: 'waiting', label: 'Needs approval' },
  skipped: { mark: 'stopped', label: 'Skipped' },
};

const planWordsOf = (state: unknown): { readonly mark: LiveMark; readonly label: string } =>
  typeof state === 'string' && Object.hasOwn(PLAN_STATE_WORDS, state)
    ? PLAN_STATE_WORDS[state as RunPlanStepState]
    : { mark: 'idle', label: 'Pending' };

/** Horizontal step hairline rail (wide) collapsing to vertical list (narrow via `@container`). */
export function renderRunPlan(plan: RunPlan, options: RunPlanOptions = {}): RichTranscriptView<RunPlan> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-plan', options);
  const speaker = createSpeaker(doc);

  const titleEl = make(doc, 'h3', 'as-rt-plan-title');
  const countEl = make(doc, 'span', 'as-rt-time');
  const head = make(doc, 'div', 'as-rt-plan-head', titleEl, countEl);
  const fill = make(doc, 'span', 'as-rt-plan-fill');
  const progressTrack = make(doc, 'div', 'as-rt-plan-track', fill);
  progressTrack.setAttribute('aria-hidden', 'true');
  const list = make(doc, 'ol', 'as-rt-steps');
  root.append(head, progressTrack, list, speaker);

  let data = plan;
  let stepRows = new Map<string, ReturnType<typeof createStepRow>>();

  const tickTimers = (): void => {
    for (let i = 0; i < data.steps.length; i++) {
      const step = data.steps[i]!;
      if (step.state === 'active' && isTime(step.startedAt)) {
        const key = uniqueKeys(data.steps)[i]!;
        const row = stepRows.get(key);
        if (row) setTextIfChanged(row.time, formatElapsed(Math.max(0, Date.now() - step.startedAt)));
      }
    }
  };
  const clock = createClock(root, tickTimers);

  function createStepRow(stepId: string) {
    const mark = createLiveMark(doc);
    const label = make(doc, 'span', 'as-rt-step-label');
    const srState = make(doc, 'span', 'as-sr');
    const detail = make(doc, 'span', 'as-rt-step-detail');
    const stateNote = make(doc, 'span', 'as-rt-note');
    const time = make(doc, 'span', 'as-rt-time');
    const pill = button(doc, 'as-rt-link as-press', 'Open in pill');
    pill.addEventListener('click', () => options.onOpenPill?.(stepId));
    const meta = make(doc, 'div', 'as-rt-step-meta', stateNote, time);
    const node = make(doc, 'div', 'as-rt-step-node', mark.el);
    const body = make(doc, 'div', 'as-rt-step-body', label, srState, detail, meta);
    const el = make(doc, 'li', 'as-rt-step', node, body);
    return { el, mark, label, srState, detail, stateNote, time, pill, meta };
  }

  function update(next: RunPlan): void {
    data = next;
    const shownTitle = revealBidiControls(next.title ?? 'Run plan');
    root.setAttribute('aria-label', shownTitle);
    setTextIfChanged(titleEl, shownTitle);

    const total = next.steps.length;
    const done = next.steps.filter((s) => s.state === 'done' || s.state === 'skipped').length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    fill.style.width = `${pct}%`;
    setTextIfChanged(countEl, `${done} of ${total} steps`);

    const keys = uniqueKeys(next.steps);
    const nextMap = new Map<string, ReturnType<typeof createStepRow>>();
    next.steps.forEach((step, index) => {
      const key = keys[index]!;
      const row = stepRows.get(key) ?? createStepRow(step.id);
      nextMap.set(key, row);
      const words = planWordsOf(step.state);
      setAttrIfChanged(row.el, 'data-as-state', step.state);
      setAttrIfChanged(row.el, 'data-as-gate', step.isGate ? 'true' : null);
      setAttrIfChanged(row.el, 'aria-current', step.state === 'active' ? 'step' : null);
      row.mark.set(words.mark);
      setTextIfChanged(row.label, revealBidiControls(step.label));
      row.label.classList.toggle('as-shimmer', step.state === 'active');
      setTextIfChanged(row.detail, revealBidiControls(step.detail ?? ''));
      row.detail.hidden = !step.detail;
      const showVisibleState = step.state === 'needs_approval' || step.state === 'failed' || step.state === 'skipped';
      setTextIfChanged(row.stateNote, showVisibleState ? words.label : '');
      setTextIfChanged(row.srState, showVisibleState ? '' : ` (${words.label})`);
      const elapsed = step.state === 'active' && isTime(step.startedAt) ? Math.max(0, Date.now() - step.startedAt) : isTime(step.durationMs) ? step.durationMs : null;
      setTextIfChanged(row.time, elapsed === null ? '' : formatElapsed(elapsed));
      const canOpen = step.state === 'needs_approval' && options.onOpenPill !== undefined;
      placeChildren(row.meta, canOpen ? [row.stateNote, row.time, row.pill] : [row.stateNote, row.time], getActiveElementInRoot(row.meta, doc));
    });
    stepRows = nextMap;
    placeChildren(list, Array.from(stepRows.values(), (row) => row.el), getActiveElementInRoot(list, doc));

    const waiting = next.steps.find((s) => s.state === 'needs_approval');
    setTextIfChanged(speaker, waiting ? `${revealBidiControls(waiting.label)}: Needs approval` : `${done} of ${total} steps done`);
    clock.run(next.steps.some((s) => s.state === 'active' && isTime(s.startedAt)));
  }

  update(plan);
  return { element: root, update, destroy: () => clock.run(false) };
}

// ---------------------------------------------------------------- 7. cost, token & context window meter

export interface UsageSegment {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly slot?: number;
  readonly costUsd?: number;
}

export interface UsageMeter {
  readonly id: string;
  readonly label?: string;
  readonly segments: readonly UsageSegment[];
  readonly limitTokens: number;
  readonly compactAtTokens?: number;
  readonly cachedTokens?: number;
  readonly totalCostUsd?: number;
}

function formatTokens(value: number): string {
  const safe = Number.isFinite(value) && value >= 0 ? value : 0;
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(safe >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(safe));
}

function formatUsd(value: number): string {
  const safe = Number.isFinite(value) && value >= 0 ? value : 0;
  return safe < 0.01 && safe > 0 ? `<$0.01` : `$${safe.toFixed(2)}`;
}

/** Read-only segmented proportional context window meter with compaction threshold hairline and expandable breakdown. */
export function renderUsageMeter(meter: UsageMeter, options: RichTranscriptOptions = {}): RichTranscriptView<UsageMeter> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-usage', options);

  const labelEl = make(doc, 'span', 'as-rt-label');
  const summaryEl = make(doc, 'span', 'as-rt-time as-rt-usage-summary');
  const costEl = make(doc, 'span', 'as-rt-time as-rt-usage-cost');
  const toggle = button(doc, 'as-rt-row as-rt-usage-head', labelEl, summaryEl, costEl, icon(doc, 'chevron-right', 'as-rt-chevron'));
  const bar = make(doc, 'div', 'as-rt-usage-bar');
  bar.setAttribute('role', 'img');
  const compactLine = make(doc, 'span', 'as-rt-usage-compact');
  compactLine.setAttribute('aria-hidden', 'true');
  const fold = createFold(doc, toggle, false);
  const partsList = make(doc, 'ul', 'as-rt-usage-parts');
  const cacheNote = make(doc, 'p', 'as-rt-usage-cache');
  fold.body.classList.add('as-rt-usage-detail');
  fold.body.append(partsList, cacheNote);
  root.append(make(doc, 'div', 'as-rt-line', toggle), bar, fold.panel);

  let data = meter;

  function update(next: UsageMeter): void {
    const idChanged = next.id !== data.id;
    data = next;
    if (idChanged) fold.set(false);
    const title = revealBidiControls(next.label ?? 'Context window');
    const limit = Number.isFinite(next.limitTokens) && next.limitTokens > 0 ? next.limitTokens : 1;
    const totalUsed = next.segments.reduce((sum, s) => sum + (Number.isFinite(s.tokens) && s.tokens > 0 ? s.tokens : 0), 0);
    const pct = Math.min(100, Math.round((totalUsed / limit) * 100));

    root.setAttribute('aria-label', `${title}: ${formatTokens(totalUsed)} of ${formatTokens(limit)} tokens (${pct}%)`);
    setTextIfChanged(labelEl, title);
    setTextIfChanged(summaryEl, `${formatTokens(totalUsed)} / ${formatTokens(limit)} \u00b7 ${pct}%`);
    const cost = typeof next.totalCostUsd === 'number' && Number.isFinite(next.totalCostUsd)
      ? next.totalCostUsd
      : next.segments.some((s) => typeof s.costUsd === 'number')
        ? next.segments.reduce((sum, s) => sum + (typeof s.costUsd === 'number' && Number.isFinite(s.costUsd) ? s.costUsd : 0), 0)
        : null;
    setTextIfChanged(costEl, cost === null ? '' : formatUsd(cost));
    costEl.hidden = cost === null;

    // Segmented bar
    const segNodes: HTMLElement[] = next.segments.map((seg, index) => {
      const safeTokens = Number.isFinite(seg.tokens) && seg.tokens > 0 ? seg.tokens : 0;
      const segPct = Math.min(100, (safeTokens / limit) * 100);
      const node = make(doc, 'span', 'as-rt-usage-seg');
      node.style.width = `${segPct}%`;
      node.style.backgroundColor = participantVar(seg.slot ?? index + 1);
      node.title = `${revealBidiControls(seg.label)}: ${formatTokens(safeTokens)}`;
      return node;
    });
    if (typeof next.compactAtTokens === 'number' && Number.isFinite(next.compactAtTokens) && next.compactAtTokens > 0) {
      compactLine.style.insetInlineStart = `${clamp((next.compactAtTokens / limit) * 100, 0, 100)}%`;
      compactLine.title = `Compaction threshold: ${formatTokens(next.compactAtTokens)}`;
      segNodes.push(compactLine);
    }
    bar.replaceChildren(...segNodes);
    bar.setAttribute('aria-label', `${formatTokens(totalUsed)} of ${formatTokens(limit)} tokens used (${pct}%)`);

    // Per-part breakdown
    const rowNodes = next.segments.map((seg, index) => {
      const safeTokens = Number.isFinite(seg.tokens) && seg.tokens > 0 ? seg.tokens : 0;
      const share = Math.round((safeTokens / limit) * 100);
      const swatch = make(doc, 'span', 'as-rt-usage-swatch');
      swatch.style.backgroundColor = participantVar(seg.slot ?? index + 1);
      swatch.setAttribute('aria-hidden', 'true');
      const name = make(doc, 'span', 'as-rt-usage-part-label', revealBidiControls(seg.label));
      const nums = make(doc, 'span', 'as-rt-time', `${formatTokens(safeTokens)} \u00b7 ${share}%`);
      const row = make(doc, 'li', 'as-rt-usage-part', swatch, name, nums);
      if (typeof seg.costUsd === 'number' && Number.isFinite(seg.costUsd)) {
        row.append(make(doc, 'span', 'as-rt-time', formatUsd(seg.costUsd)));
      }
      return row;
    });
    partsList.replaceChildren(...rowNodes);

    if (typeof next.cachedTokens === 'number' && Number.isFinite(next.cachedTokens) && next.cachedTokens > 0) {
      setTextIfChanged(cacheNote, `Prompt cache hit: ${formatTokens(next.cachedTokens)} tokens`);
      cacheNote.hidden = false;
    } else {
      cacheNote.hidden = true;
    }
  }

  update(meter);
  return { element: root, update, destroy: () => undefined };
}

// ---------------------------------------------------------------- 8. citation & source strip

export interface CitationSource {
  readonly id: string;
  readonly index?: number;
  readonly title: string;
  readonly domain?: string;
  readonly url?: string;
  readonly quote?: string;
  readonly matchedSpan?: string;
}

export interface ExtractionField {
  readonly id: string;
  readonly field: string;
  readonly value: string;
  readonly sourceId: string;
  readonly confidence?: number;
}

export interface CitationStrip {
  readonly id: string;
  readonly sources: readonly CitationSource[];
  readonly maxVisible?: number;
  readonly extractions?: readonly ExtractionField[];
}

function buildHighlightedQuote(doc: Document, quote: string, matchedSpan?: string): Node[] {
  const safeQuote = revealBidiControls(quote);
  if (!matchedSpan) return [doc.createTextNode(safeQuote)];
  const safeSpan = revealBidiControls(matchedSpan);
  const idx = safeQuote.indexOf(safeSpan);
  if (idx < 0 || safeSpan.length === 0) return [doc.createTextNode(safeQuote)];
  const parts: Node[] = [];
  if (idx > 0) parts.push(doc.createTextNode(safeQuote.slice(0, idx)));
  parts.push(make(doc, 'mark', 'as-rt-cite-match', safeQuote.slice(idx, idx + safeSpan.length)));
  if (idx + safeSpan.length < safeQuote.length) parts.push(doc.createTextNode(safeQuote.slice(idx + safeSpan.length)));
  return parts;
}

/** Inline `[n]` citation chips, overflow chip, click/focus quote reveal, and optional field extraction rows. */
export function renderCitationStrip(strip: CitationStrip, options: RichTranscriptOptions = {}): RichTranscriptView<CitationStrip> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-citations', options);
  const speaker = createSpeaker(doc);

  const chipRow = make(doc, 'ul', 'as-rt-cite-strip');
  chipRow.setAttribute('aria-label', 'Sources');
  const overflowBtn = button(doc, 'as-rt-cite-overflow as-press');
  const overflowItem = make(doc, 'li', 'as-rt-cite-item', overflowBtn);
  const revealBody = make(doc, 'div', 'as-fold-body as-rt-cite-reveal-body');
  const revealPanel = make(doc, 'div', 'as-fold', revealBody);
  revealPanel.setAttribute('data-as-open', 'false');
  revealPanel.toggleAttribute('inert', true);
  const extractionsList = make(doc, 'ul', 'as-rt-extractions');

  root.append(chipRow, revealPanel, extractionsList, speaker);

  let data = strip;
  let activeId: string | null = null;
  let expanded = false;
  let chipMap = new Map<string, ReturnType<typeof createChipEntry>>();
  let extMap = new Map<string, ReturnType<typeof createExtEntry>>();

  // Persistent source card elements so hover/update never drops focus inside the open card.
  const cardBadge = make(doc, 'span', 'as-rt-cite-num');
  const cardDomain = make(doc, 'span', 'as-rt-time');
  const cardClose = button(doc, 'as-rt-action as-press', icon(doc, 'close'));
  cardClose.setAttribute('aria-label', 'Close source passage');
  let suppressNextChipFocus = false;
  cardClose.addEventListener('click', () => {
    const prevId = activeId;
    activeId = null;
    drawHighlight();
    if (prevId) {
      suppressNextChipFocus = true;
      try {
        root.querySelector<HTMLElement>(`.as-rt-cite-chip[data-as-source-id="${CSS.escape(prevId)}"]`)?.focus({ preventScroll: true });
      } finally {
        suppressNextChipFocus = false;
      }
    }
  });
  const cardLink = Object.assign(make(doc, 'a', 'as-rt-link'), {
    target: '_blank',
    rel: 'noopener noreferrer',
  });
  const cardTitleSpan = make(doc, 'span', 'as-rt-cite-title');
  const cardHead = make(doc, 'div', 'as-rt-cite-card-head');
  const cardQuote = make(doc, 'blockquote', 'as-rt-cite-quote');
  const card = make(doc, 'div', 'as-rt-cite-card as-rt-object', cardHead, cardQuote);
  revealBody.append(card);
  let lastQuoteKey = '';

  const drawHighlight = (): void => {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-as-source-id]'))) {
      const isMatch = activeId !== null && el.getAttribute('data-as-source-id') === activeId;
      el.toggleAttribute('data-as-active', isMatch);
      if (el.classList.contains('as-rt-cite-chip')) {
        setAttrIfChanged(el, 'aria-pressed', String(isMatch));
      }
    }
    const active = activeId ? data.sources.find((s) => s.id === activeId) : undefined;
    if (!active) {
      revealPanel.setAttribute('data-as-open', 'false');
      revealPanel.toggleAttribute('inert', true);
      return;
    }
    const num = data.sources.indexOf(active);
    setTextIfChanged(cardBadge, `[${active.index ?? num + 1}]`);
    const safeUrl = resolveSafeLinkUrl(active.url);
    const shownTitle = revealBidiControls(active.title);
    let titleNode: HTMLElement;
    if (safeUrl) {
      setAttrIfChanged(cardLink, 'href', safeUrl);
      setTextIfChanged(cardLink, shownTitle);
      titleNode = cardLink;
    } else {
      cardLink.removeAttribute('href');
      setTextIfChanged(cardTitleSpan, shownTitle);
      titleNode = cardTitleSpan;
    }
    const headChildren: HTMLElement[] = [cardBadge, titleNode];
    if (active.domain) {
      setTextIfChanged(cardDomain, revealBidiControls(active.domain));
      headChildren.push(cardDomain);
    }
    headChildren.push(cardClose);
    placeChildren(cardHead, headChildren, getActiveElementInRoot(cardHead, doc));

    if (active.quote) {
      const nextQuoteKey = `${active.quote}\u0000${active.matchedSpan ?? ''}`;
      if (nextQuoteKey !== lastQuoteKey) {
        lastQuoteKey = nextQuoteKey;
        cardQuote.replaceChildren(...buildHighlightedQuote(doc, active.quote, active.matchedSpan));
      }
      cardQuote.hidden = false;
    } else {
      lastQuoteKey = '';
      cardQuote.hidden = true;
    }
    revealPanel.setAttribute('data-as-open', 'true');
    revealPanel.toggleAttribute('inert', false);
    setTextIfChanged(speaker, `Source ${active.index ?? num + 1}: ${shownTitle}`);
  };

  function createChipEntry(sourceId: string) {
    const numEl = make(doc, 'span', 'as-rt-cite-num');
    const labelEl = make(doc, 'span', 'as-rt-cite-chip-label');
    const chip = button(doc, 'as-rt-cite-chip as-press', numEl, labelEl);
    chip.setAttribute('data-as-source-id', sourceId);
    let openedByPointerFocus = false;
    chip.addEventListener('pointerdown', () => {
      openedByPointerFocus = activeId !== sourceId;
    });
    chip.addEventListener('mousedown', () => {
      if (activeId !== sourceId) openedByPointerFocus = true;
    });
    chip.addEventListener('focus', () => {
      if (suppressNextChipFocus) return;
      if (activeId !== sourceId) {
        activeId = sourceId;
        drawHighlight();
      }
    });
    chip.addEventListener('blur', () => {
      openedByPointerFocus = false;
    });
    chip.addEventListener('click', () => {
      if (openedByPointerFocus) {
        openedByPointerFocus = false;
        if (activeId !== sourceId) {
          activeId = sourceId;
          drawHighlight();
        }
        return;
      }
      activeId = activeId === sourceId ? null : sourceId;
      drawHighlight();
    });
    chip.addEventListener('mouseenter', () => {
      chip.setAttribute('data-as-hover', 'true');
      for (const row of Array.from(extractionsList.querySelectorAll<HTMLElement>(`[data-as-source-id]`))) {
        row.toggleAttribute('data-as-active', row.getAttribute('data-as-source-id') === sourceId || row.getAttribute('data-as-source-id') === activeId);
      }
    });
    chip.addEventListener('mouseleave', () => {
      chip.removeAttribute('data-as-hover');
      drawHighlight();
    });
    const item = make(doc, 'li', 'as-rt-cite-item', chip);
    return { item, chip, numEl, labelEl };
  }

  function createExtEntry() {
    let currentSourceId = '';
    const fieldEl = make(doc, 'span', 'as-rt-extraction-field');
    const valueEl = make(doc, 'span', 'as-rt-extraction-value');
    const refBtn = button(doc, 'as-rt-cite-ref as-press');
    const confEl = make(doc, 'span', 'as-rt-time as-rt-confidence');
    refBtn.addEventListener('click', () => {
      if (!currentSourceId || !data.sources.some((s) => s.id === currentSourceId)) return;
      activeId = currentSourceId;
      drawHighlight();
    });
    const row = make(doc, 'li', 'as-rt-extraction', fieldEl, valueEl, refBtn, confEl);
    return {
      row,
      fieldEl,
      valueEl,
      refBtn,
      confEl,
      setSourceId(id: string) {
        currentSourceId = id;
        setAttrIfChanged(row, 'data-as-source-id', id);
      },
    };
  }

  overflowBtn.addEventListener('click', () => {
    expanded = !expanded;
    update(data);
  });

  function update(next: CitationStrip): void {
    if (next.id !== data.id) {
      activeId = null;
      expanded = false;
    }
    data = next;
    root.setAttribute('aria-label', `Citations (${next.sources.length})`);
    const maxVisible = typeof next.maxVisible === 'number' && next.maxVisible > 0 ? Math.floor(next.maxVisible) : 4;
    const visibleSources = expanded ? next.sources : next.sources.slice(0, maxVisible);
    const hiddenCount = Math.max(0, next.sources.length - visibleSources.length);

    const chipKeys = uniqueKeys(visibleSources);
    const nextChipMap = new Map<string, ReturnType<typeof createChipEntry>>();
    const chipItems: HTMLElement[] = visibleSources.map((source, idx) => {
      const key = chipKeys[idx]!;
      const entry = chipMap.get(key) ?? createChipEntry(source.id);
      nextChipMap.set(key, entry);
      const num = source.index ?? idx + 1;
      setTextIfChanged(entry.numEl, `[${num}]`);
      setTextIfChanged(entry.labelEl, revealBidiControls(source.domain ?? source.title));
      setAttrIfChanged(entry.chip, 'aria-pressed', String(activeId === source.id));
      return entry.item;
    });
    chipMap = nextChipMap;

    if (hiddenCount > 0) {
      setTextIfChanged(overflowBtn, `+${hiddenCount} more`);
      overflowBtn.setAttribute('aria-expanded', 'false');
      chipItems.push(overflowItem);
    } else if (expanded && next.sources.length > maxVisible) {
      setTextIfChanged(overflowBtn, 'Show fewer');
      overflowBtn.setAttribute('aria-expanded', 'true');
      chipItems.push(overflowItem);
    }
    placeChildren(chipRow, chipItems, getActiveElementInRoot(chipRow, doc));

    const extractions = next.extractions ?? [];
    extractionsList.hidden = extractions.length === 0;
    const extKeys = uniqueKeys(extractions);
    const nextExtMap = new Map<string, ReturnType<typeof createExtEntry>>();
    const extRows = extractions.map((ext, idx) => {
      const key = extKeys[idx]!;
      const entry = extMap.get(key) ?? createExtEntry();
      nextExtMap.set(key, entry);
      const sourceIdx = next.sources.findIndex((s) => s.id === ext.sourceId);
      const source = sourceIdx >= 0 ? next.sources[sourceIdx] : undefined;
      const numLabel = source ? `[${source.index ?? sourceIdx + 1}]` : '[\u2014]';
      setTextIfChanged(entry.fieldEl, revealBidiControls(ext.field));
      setTextIfChanged(entry.valueEl, revealBidiControls(ext.value));
      setTextIfChanged(entry.refBtn, numLabel);
      setAttrIfChanged(
        entry.refBtn,
        'aria-label',
        source ? `Open source ${source.index ?? sourceIdx + 1}: ${revealBidiControls(source.title)}` : 'Source unavailable',
      );
      entry.setSourceId(ext.sourceId);
      if (typeof ext.confidence === 'number' && Number.isFinite(ext.confidence)) {
        const pct = Math.round(clamp(ext.confidence, 0, 1) * 100);
        setTextIfChanged(entry.confEl, `${pct}%`);
        entry.confEl.hidden = false;
      } else {
        setTextIfChanged(entry.confEl, '');
        entry.confEl.hidden = true;
      }
      return entry.row;
    });
    extMap = nextExtMap;
    placeChildren(extractionsList, extRows, getActiveElementInRoot(extractionsList, doc));
    if (activeId && !next.sources.some((s) => s.id === activeId)) activeId = null;
    drawHighlight();
  }

  update(strip);
  return { element: root, update, destroy: () => undefined };
}

// ---------------------------------------------------------------- 9. release / CI gate pipeline

export type PipelineGateState =
  | 'passed'
  | 'running'
  | 'failed'
  | 'waiting'
  | 'skipped'
  | 'cancelled';

export interface PipelineGate {
  readonly id: string;
  readonly name: string;
  readonly state: PipelineGateState;
  /** Optional short commit SHA (shown in mono tabular chip). */
  readonly sha?: string;
  /** Start time in ms since epoch for live elapsed timer on running gates. */
  readonly startedAt?: number;
  readonly durationMs?: number;
  /** Optional external link (sanitised with `resolveSafeLinkUrl`). */
  readonly href?: string;
  readonly hrefLabel?: string;
  /** Optional concise status note or failure reason. */
  readonly note?: string;
}

export interface ReleasePipeline {
  readonly id: string;
  readonly title?: string;
  /** Optional short commit SHA for the pipeline run header. */
  readonly sha?: string;
  readonly gates: readonly PipelineGate[];
}

export interface ReleasePipelineOptions extends RichTranscriptOptions {
  /** Opens the host pill for a waiting/sign-off gate. Never renders inline Approve/Deny buttons. */
  readonly onOpenPill?: (gateId: string) => void;
}

const GATE_STATE_META: Readonly<Record<PipelineGateState, { readonly mark: LiveMark; readonly label: string }>> = {
  passed: { mark: 'done', label: 'Passed' },
  running: { mark: 'live', label: 'Running' },
  failed: { mark: 'failed', label: 'Failed' },
  waiting: { mark: 'waiting', label: 'Waiting for approval' },
  skipped: { mark: 'stopped', label: 'Skipped' },
  cancelled: { mark: 'stopped', label: 'Cancelled' },
};

const gateMetaOf = (state: unknown): { readonly mark: LiveMark; readonly label: string } =>
  typeof state === 'string' && Object.hasOwn(GATE_STATE_META, state)
    ? GATE_STATE_META[state as PipelineGateState]
    : { mark: 'idle', label: 'Pending' };

/**
 * Release / CI gate pipeline with hairline rows, proportional duration bars, commit SHA mono chip,
 * safe external links, and live check rollup. Passing gates fold into a summary line while failed,
 * running, or waiting gates remain visibly open. Zero inline approval buttons.
 */
export function renderReleasePipeline(
  pipeline: ReleasePipeline,
  options: ReleasePipelineOptions = {},
): RichTranscriptView<ReleasePipeline> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-pipeline', options);
  const speaker = createSpeaker(doc);

  const titleEl = make(doc, 'h3', 'as-rt-pipeline-title');
  const shaChip = make(doc, 'code', 'as-rt-sha');
  const rollupEl = make(doc, 'span', 'as-rt-time as-rt-pipeline-rollup');
  const headLeft = make(doc, 'div', 'as-rt-pipeline-heading', titleEl, shaChip);
  const head = make(doc, 'div', 'as-rt-pipeline-head', headLeft, rollupEl);

  const openList = make(doc, 'ul', 'as-rt-gate-list as-rt-gate-open');

  const greenLabel = make(doc, 'span', 'as-rt-label');
  const greenSummary = make(doc, 'span', 'as-rt-time');
  const greenToggle = button(
    doc,
    'as-rt-row as-rt-gate-fold-toggle',
    createLiveMark(doc).el,
    greenLabel,
    greenSummary,
    icon(doc, 'chevron-right', 'as-rt-chevron'),
  );
  const greenMark = greenToggle.querySelector<HTMLElement>('.as-live-mark')!;
  setAttrIfChanged(greenMark, 'data-as-mark', 'done');
  const greenFold = createFold(doc, greenToggle, false);
  const greenList = make(doc, 'ul', 'as-rt-gate-list as-rt-gate-passed');
  greenFold.body.append(greenList);
  const greenWrap = make(doc, 'div', 'as-rt-line as-rt-gate-fold-wrap', greenToggle, greenFold.panel);

  root.append(head, openList, greenWrap, speaker);

  let data = pipeline;
  let rowMap = new Map<string, ReturnType<typeof createGateRow>>();

  const syncFoldInert = (): void => {
    greenFold.panel.toggleAttribute('inert', !greenFold.isOpen());
  };
  syncFoldInert();
  greenToggle.addEventListener('click', syncFoldInert);

  const computeRollup = (gates: readonly PipelineGate[]): string => {
    const total = gates.length;
    const passed = gates.filter((g) => g.state === 'passed').length;
    const totalMs = gates.reduce((sum, g) => {
      if (g.state === 'running' && isTime(g.startedAt)) return sum + Math.max(0, Date.now() - g.startedAt);
      if (isTime(g.durationMs)) return sum + g.durationMs;
      return sum;
    }, 0);
    const parts = [`${passed}/${total} gates passed`];
    if (totalMs > 0) parts.push(formatElapsed(totalMs));
    return parts.join(' \u00b7 ');
  };

  const computeMaxDurationMs = (gates: readonly PipelineGate[]): number =>
    Math.max(
      1,
      ...gates.map((g) => {
        if (g.state === 'running' && isTime(g.startedAt)) return Math.max(0, Date.now() - g.startedAt);
        return isTime(g.durationMs) ? g.durationMs : 0;
      }),
    );

  const syncDurationBars = (gates: readonly PipelineGate[], keys: readonly string[]): void => {
    const maxDurationMs = computeMaxDurationMs(gates);
    gates.forEach((gate, index) => {
      const row = rowMap.get(keys[index]!);
      if (!row) return;
      const elapsed =
        gate.state === 'running' && isTime(gate.startedAt)
          ? Math.max(0, Date.now() - gate.startedAt)
          : isTime(gate.durationMs)
            ? gate.durationMs
            : null;
      const pct = elapsed !== null && elapsed > 0 ? Math.max(4, Math.min(100, Math.round((elapsed / maxDurationMs) * 100))) : 0;
      row.barFill.style.width = `${pct}%`;
      row.barTrack.hidden = elapsed === null;
    });
  };

  const tickTimers = (): void => {
    const keys = uniqueKeys(data.gates);
    let hasRunning = false;
    data.gates.forEach((gate, index) => {
      if (gate.state === 'running' && isTime(gate.startedAt)) {
        hasRunning = true;
        const row = rowMap.get(keys[index]!);
        if (row) setTextIfChanged(row.time, formatElapsed(Math.max(0, Date.now() - gate.startedAt)));
      }
    });
    if (hasRunning) {
      syncDurationBars(data.gates, keys);
      setTextIfChanged(rollupEl, computeRollup(data.gates));
    }
  };
  const clock = createClock(root, tickTimers);

  function createGateRow(gateId: string) {
    let currentGateId = gateId;
    const mark = createLiveMark(doc);
    const nameEl = make(doc, 'span', 'as-rt-gate-name');
    const srState = make(doc, 'span', 'as-sr');
    const noteEl = make(doc, 'span', 'as-rt-gate-note');
    const shaEl = make(doc, 'code', 'as-rt-sha');
    const barFill = make(doc, 'span', 'as-rt-gate-bar-fill');
    const barTrack = make(doc, 'span', 'as-rt-gate-bar', barFill);
    barTrack.setAttribute('aria-hidden', 'true');
    const time = make(doc, 'span', 'as-rt-time');
    const linkEl = Object.assign(make(doc, 'a', 'as-rt-link'), {
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    const pillBtn = button(doc, 'as-rt-link as-press', 'Open in pill');
    pillBtn.addEventListener('click', () => options.onOpenPill?.(currentGateId));

    const main = make(doc, 'div', 'as-rt-gate-main', mark.el, nameEl, srState, shaEl);
    const meta = make(doc, 'div', 'as-rt-gate-meta', barTrack, time);
    const actions = make(doc, 'div', 'as-rt-gate-actions');
    const el = make(doc, 'li', 'as-rt-gate', main, meta, noteEl, actions);

    return {
      el,
      mark,
      nameEl,
      srState,
      noteEl,
      shaEl,
      barFill,
      barTrack,
      time,
      linkEl,
      pillBtn,
      actions,
      setGateId(id: string) {
        currentGateId = id;
      },
    };
  }

  function update(next: ReleasePipeline): void {
    const idChanged = next.id !== data.id;
    data = next;
    if (idChanged) {
      greenFold.set(false);
      syncFoldInert();
    }

    const shownTitle = revealBidiControls(next.title ?? 'Release pipeline');
    root.setAttribute('aria-label', shownTitle);
    setTextIfChanged(titleEl, shownTitle);
    if (next.sha) {
      setTextIfChanged(shaChip, revealBidiControls(next.sha));
      shaChip.hidden = false;
    } else {
      setTextIfChanged(shaChip, '');
      shaChip.hidden = true;
    }
    setTextIfChanged(rollupEl, computeRollup(next.gates));

    const maxDurationMs = computeMaxDurationMs(next.gates);

    const activeInOpen = getActiveElementInRoot(openList, doc);
    const keys = uniqueKeys(next.gates);
    const nextMap = new Map<string, ReturnType<typeof createGateRow>>();
    const openRows: HTMLElement[] = [];
    const passedRows: HTMLElement[] = [];
    let focusedMovedToCollapsed = false;

    next.gates.forEach((gate, index) => {
      const key = keys[index]!;
      const row = rowMap.get(key) ?? createGateRow(gate.id);
      row.setGateId(gate.id);
      const hadFocus = activeInOpen !== null && row.el.contains(activeInOpen);
      nextMap.set(key, row);

      const meta = gateMetaOf(gate.state);
      setAttrIfChanged(row.el, 'data-as-state', gate.state);
      row.mark.set(meta.mark);
      setTextIfChanged(row.nameEl, revealBidiControls(gate.name));
      row.nameEl.classList.toggle('as-shimmer', gate.state === 'running');
      setTextIfChanged(row.srState, ` (${meta.label})`);

      if (gate.sha) {
        setTextIfChanged(row.shaEl, revealBidiControls(gate.sha));
        row.shaEl.hidden = false;
      } else {
        setTextIfChanged(row.shaEl, '');
        row.shaEl.hidden = true;
      }

      const elapsed =
        gate.state === 'running' && isTime(gate.startedAt)
          ? Math.max(0, Date.now() - gate.startedAt)
          : isTime(gate.durationMs)
            ? gate.durationMs
            : null;
      setTextIfChanged(row.time, elapsed === null ? '' : formatElapsed(elapsed));
      const pct = elapsed !== null && elapsed > 0 ? Math.max(4, Math.min(100, Math.round((elapsed / maxDurationMs) * 100))) : 0;
      row.barFill.style.width = `${pct}%`;
      row.barTrack.hidden = elapsed === null;

      const noteText =
        gate.state === 'waiting'
          ? gate.note
            ? `${meta.label} \u00b7 ${revealBidiControls(gate.note)}`
            : meta.label
          : gate.note
            ? revealBidiControls(gate.note)
            : '';
      setTextIfChanged(row.noteEl, noteText);
      row.noteEl.hidden = noteText.length === 0;

      const actionNodes: HTMLElement[] = [];
      const safeUrl = resolveSafeLinkUrl(gate.href);
      if (safeUrl) {
        setAttrIfChanged(row.linkEl, 'href', safeUrl);
        setTextIfChanged(row.linkEl, revealBidiControls(gate.hrefLabel ?? 'Details'));
        actionNodes.push(row.linkEl);
      } else {
        row.linkEl.removeAttribute('href');
      }
      if (gate.state === 'waiting' && options.onOpenPill !== undefined) {
        actionNodes.push(row.pillBtn);
      }
      row.actions.hidden = actionNodes.length === 0;
      placeChildren(row.actions, actionNodes, getActiveElementInRoot(row.actions, doc));

      if (gate.state === 'passed') {
        if (hadFocus && !greenFold.isOpen()) {
          focusedMovedToCollapsed = true;
        }
        passedRows.push(row.el);
      } else {
        openRows.push(row.el);
      }
    });

    rowMap = nextMap;
    openList.hidden = openRows.length === 0;
    placeChildren(openList, openRows, getActiveElementInRoot(openList, doc));

    const passedMs = next.gates
      .filter((g) => g.state === 'passed' && isTime(g.durationMs))
      .reduce((sum, g) => sum + g.durationMs!, 0);
    greenWrap.hidden = passedRows.length === 0;
    if (passedRows.length > 0) {
      setTextIfChanged(greenLabel, `${plural(passedRows.length, 'passed gate')}`);
      setTextIfChanged(greenSummary, passedMs > 0 ? formatElapsed(passedMs) : '');
    }
    placeChildren(greenList, passedRows, getActiveElementInRoot(greenList, doc));
    if (focusedMovedToCollapsed && !greenWrap.hidden) {
      greenToggle.focus({ preventScroll: true });
    }

    const waiting = next.gates.find((g) => g.state === 'waiting');
    const failed = next.gates.find((g) => g.state === 'failed');
    if (failed) {
      setTextIfChanged(speaker, `${revealBidiControls(failed.name)}: Failed`);
    } else if (waiting) {
      setTextIfChanged(speaker, `${revealBidiControls(waiting.name)}: Waiting for approval`);
    } else {
      setTextIfChanged(speaker, computeRollup(next.gates));
    }

    clock.run(next.gates.some((g) => g.state === 'running' && isTime(g.startedAt)));
  }

  update(pipeline);
  return { element: root, update, destroy: () => clock.run(false) };
}

// ---------------------------------------------------------------- 10. batch triage & findings summary

export interface TriageTile {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly tone?: 'neutral' | 'positive' | 'warning' | 'danger';
  readonly hint?: string;
}

export interface BatchFindingRow {
  readonly id: string;
  readonly severity: FindingSeverity;
  readonly title: string;
  readonly source: string;
  readonly status: string;
  readonly count?: number;
  readonly detail?: string;
  readonly href?: string;
  readonly hrefLabel?: string;
  /** When true and `onOpenPill` is provided, shows a quiet `Open in pill` link. */
  readonly needsDecision?: boolean;
}

export type BatchSortKey = 'severity' | 'title' | 'source' | 'count' | 'status';

export interface BatchTriageSummary {
  readonly id: string;
  readonly title?: string;
  /** Up to 4 equal-height summary tiles. */
  readonly tiles: readonly TriageTile[];
  readonly findings: readonly BatchFindingRow[];
}

export interface BatchTriageOptions extends RichTranscriptOptions {
  /** Routes an item needing a decision to the host pill. Zero inline approval buttons. */
  readonly onOpenPill?: (findingId: string) => void;
  /** Initial sort column. Defaults to `severity`. */
  readonly defaultSortKey?: BatchSortKey;
  /** Initial sort direction. Defaults to `desc` for severity/count, `asc` for text columns. */
  readonly defaultSortDir?: 'asc' | 'desc';
}

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  critical: 3,
  warning: 2,
  note: 1,
};

/**
 * 4-up equal-height summary tiles over a hairline-divided sortable findings table. Clicking or
 * activating a row expands its detail panel in place via `.as-fold` (`aria-expanded`, `inert` when
 * closed). Supports optional `Open in pill` routing with zero inline approval buttons.
 */
export function renderBatchTriage(
  summary: BatchTriageSummary,
  options: BatchTriageOptions = {},
): RichTranscriptView<BatchTriageSummary> {
  const doc = documentOf(options);
  const root = createRoot(doc, 'section', 'as-rt-batch', options);
  const speaker = createSpeaker(doc);

  const titleEl = make(doc, 'h3', 'as-rt-batch-title');
  const filterTabs = make(doc, 'div', 'as-rt-batch-filters');
  filterTabs.setAttribute('role', 'tablist');
  filterTabs.setAttribute('aria-label', 'Filter findings by severity');
  const head = make(doc, 'div', 'as-rt-batch-head', titleEl, filterTabs);

  const tilesGrid = make(doc, 'div', 'as-rt-batch-tiles');
  const tableWrap = make(doc, 'div', 'as-rt-batch-table-wrap');
  const table = make(doc, 'table', 'as-rt-batch-table');
  const thead = make(doc, 'thead', '');
  const headerRow = make(doc, 'tr', '');
  thead.append(headerRow);
  const tbody = make(doc, 'tbody', '');
  table.append(thead, tbody);
  tableWrap.append(table);

  root.append(head, tilesGrid, tableWrap, speaker);

  let data = summary;
  let activeFilter: 'all' | FindingSeverity = 'all';
  let sortKey: BatchSortKey = options.defaultSortKey ?? 'severity';
  let sortDir: 'asc' | 'desc' = options.defaultSortDir ?? (sortKey === 'severity' || sortKey === 'count' ? 'desc' : 'asc');
  const expandedKeys = new Set<string>();

  const columns: readonly { readonly key: BatchSortKey; readonly label: string }[] = [
    { key: 'severity', label: 'Severity' },
    { key: 'title', label: 'Finding' },
    { key: 'source', label: 'Source' },
    { key: 'count', label: 'Count' },
    { key: 'status', label: 'Status' },
  ];

  const headerButtons = new Map<BatchSortKey, { th: HTMLTableCellElement; btn: HTMLButtonElement; dirIcon: HTMLElement }>();
  for (const col of columns) {
    const th = make(doc, 'th', 'as-rt-batch-th');
    th.scope = 'col';
    const dirIcon = make(doc, 'span', 'as-rt-sort-ind');
    dirIcon.setAttribute('aria-hidden', 'true');
    const btn = button(doc, 'as-rt-sort-btn as-press', col.label, dirIcon);
    btn.addEventListener('click', () => {
      if (sortKey === col.key) {
        sortDir = sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        sortKey = col.key;
        sortDir = col.key === 'severity' || col.key === 'count' ? 'desc' : 'asc';
      }
      renderTable();
      setTextIfChanged(speaker, `Sorted by ${col.label}, ${sortDir === 'asc' ? 'ascending' : 'descending'}`);
    });
    th.append(btn);
    headerRow.append(th);
    headerButtons.set(col.key, { th, btn, dirIcon });
  }

  const filterDefs: readonly { readonly value: 'all' | FindingSeverity; readonly label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'critical', label: 'Critical' },
    { value: 'warning', label: 'Warning' },
    { value: 'note', label: 'Note' },
  ];
  const filterBtnMap = new Map<'all' | FindingSeverity, HTMLButtonElement>();
  const selectFilter = (value: 'all' | FindingSeverity, focusBtn = false): void => {
    const def = filterDefs.find((d) => d.value === value);
    if (!def) return;
    activeFilter = value;
    updateFilterButtons();
    renderTable();
    setTextIfChanged(speaker, `Showing ${def.label.toLowerCase()} findings`);
    if (focusBtn) filterBtnMap.get(value)?.focus({ preventScroll: true });
  };
  for (let i = 0; i < filterDefs.length; i += 1) {
    const f = filterDefs[i]!;
    const btn = button(doc, 'as-rt-batch-filter as-press', f.label);
    btn.setAttribute('role', 'tab');
    btn.addEventListener('click', () => selectFilter(f.value));
    btn.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      let nextIdx = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        nextIdx = (i + 1) % filterDefs.length;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        nextIdx = (i - 1 + filterDefs.length) % filterDefs.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = filterDefs.length - 1;
      }
      if (nextIdx >= 0) {
        event.preventDefault();
        selectFilter(filterDefs[nextIdx]!.value, true);
      }
    });
    filterTabs.append(btn);
    filterBtnMap.set(f.value, btn);
  }

  const updateFilterButtons = (): void => {
    for (const f of filterDefs) {
      const btn = filterBtnMap.get(f.value)!;
      const selected = activeFilter === f.value;
      setAttrIfChanged(btn, 'aria-selected', String(selected));
      btn.setAttribute('tabindex', selected ? '0' : '-1');
      const count = f.value === 'all' ? data.findings.length : data.findings.filter((r) => r.severity === f.value).length;
      setTextIfChanged(btn, `${f.label} (${count})`);
    }
  };

  let tileMap = new Map<string, ReturnType<typeof createTile>>();
  let rowMap = new Map<string, ReturnType<typeof createFindingPair>>();

  function createTile() {
    const label = make(doc, 'span', 'as-rt-batch-tile-label');
    const value = make(doc, 'span', 'as-rt-batch-tile-value');
    const hint = make(doc, 'span', 'as-rt-batch-tile-hint');
    const el = make(doc, 'div', 'as-rt-batch-tile as-rt-object', label, value, hint);
    return { el, label, value, hint };
  }

  function createFindingPair(rowKey: string, rowId: string) {
    const currentRowKey = rowKey;
    let currentRowId = rowId;
    const sevMark = make(doc, 'span', 'as-rt-severity');
    sevMark.setAttribute('aria-hidden', 'true');
    const sevText = make(doc, 'span', 'as-rt-batch-sev-text');
    const sevCell = make(doc, 'td', 'as-rt-batch-td as-rt-batch-td-sev', sevMark, sevText);

    const chev = icon(doc, 'chevron-right', 'as-rt-chevron');
    const titleText = make(doc, 'span', 'as-rt-batch-row-title');
    const toggleBtn = button(doc, 'as-rt-batch-toggle as-press', chev, titleText);
    const titleCell = make(doc, 'td', 'as-rt-batch-td as-rt-batch-td-title', toggleBtn);

    const sourceEl = make(doc, 'span', 'as-rt-batch-source');
    const sourceCell = make(doc, 'td', 'as-rt-batch-td', sourceEl);

    const countEl = make(doc, 'span', 'as-rt-time');
    const countCell = make(doc, 'td', 'as-rt-batch-td as-rt-batch-td-num', countEl);

    const statusEl = make(doc, 'span', 'as-rt-batch-status');
    const statusCell = make(doc, 'td', 'as-rt-batch-td', statusEl);

    const mainRow = make(doc, 'tr', 'as-rt-batch-row', sevCell, titleCell, sourceCell, countCell, statusCell);

    const detailCell = make(doc, 'td', 'as-rt-batch-detail-cell');
    detailCell.colSpan = columns.length;
    const detailText = make(doc, 'p', 'as-rt-batch-detail-text');
    const linkEl = Object.assign(make(doc, 'a', 'as-rt-link'), {
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    const pillBtn = button(doc, 'as-rt-link as-press', 'Open in pill');
    pillBtn.addEventListener('click', () => options.onOpenPill?.(currentRowId));
    const detailActions = make(doc, 'div', 'as-rt-batch-detail-actions');
    const fold = createFold(doc, toggleBtn, false, (open) => {
      if (open) expandedKeys.add(currentRowKey);
      else expandedKeys.delete(currentRowKey);
      fold.panel.toggleAttribute('inert', !open);
      setAttrIfChanged(mainRow, 'data-as-expanded', String(open));
      setAttrIfChanged(detailRow, 'data-as-expanded', String(open));
    });
    fold.panel.toggleAttribute('inert', true);
    const detailInner = make(doc, 'div', 'as-rt-batch-detail-inner', detailText, detailActions);
    fold.body.classList.add('as-rt-batch-detail-body');
    fold.body.append(detailInner);
    detailCell.append(fold.panel);
    const detailRow = make(doc, 'tr', 'as-rt-batch-detail-row', detailCell);
    setAttrIfChanged(mainRow, 'data-as-expanded', 'false');
    setAttrIfChanged(detailRow, 'data-as-expanded', 'false');

    return {
      mainRow,
      detailRow,
      toggleBtn,
      sevMark,
      sevText,
      titleText,
      sourceEl,
      countEl,
      statusEl,
      fold,
      detailText,
      linkEl,
      pillBtn,
      detailActions,
      setRowId(id: string) {
        currentRowId = id;
      },
    };
  }

  function renderTable(): void {
    for (const col of columns) {
      const entry = headerButtons.get(col.key)!;
      if (sortKey === col.key) {
        setAttrIfChanged(entry.th, 'aria-sort', sortDir === 'asc' ? 'ascending' : 'descending');
        setTextIfChanged(entry.dirIcon, sortDir === 'asc' ? ' \u2191' : ' \u2193');
      } else {
        setAttrIfChanged(entry.th, 'aria-sort', 'none');
        setTextIfChanged(entry.dirIcon, '');
      }
    }

    const allKeys = uniqueKeys(data.findings);
    const keyed = data.findings.map((row, index) => ({ row, key: allKeys[index]! }));
    const filtered = activeFilter === 'all' ? keyed : keyed.filter((entry) => entry.row.severity === activeFilter);
    const sorted = [...filtered].sort((ea, eb) => {
      const a = ea.row;
      const b = eb.row;
      let cmp = 0;
      switch (sortKey) {
        case 'severity':
          cmp = (SEVERITY_RANK[a.severity] ?? 0) - (SEVERITY_RANK[b.severity] ?? 0);
          break;
        case 'count':
          cmp = (a.count ?? 0) - (b.count ?? 0);
          break;
        case 'title':
          cmp = a.title.localeCompare(b.title);
          break;
        case 'source':
          cmp = a.source.localeCompare(b.source);
          break;
        case 'status':
          cmp = a.status.localeCompare(b.status);
          break;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    const nextRowMap = new Map<string, ReturnType<typeof createFindingPair>>();
    const trNodes: HTMLElement[] = [];

    for (const { row, key } of sorted) {
      const pair = rowMap.get(key) ?? createFindingPair(key, row.id);
      pair.setRowId(row.id);
      nextRowMap.set(key, pair);

      setAttrIfChanged(pair.sevMark, 'data-as-severity', row.severity);
      setTextIfChanged(pair.sevText, revealBidiControls(String(row.severity)));
      setTextIfChanged(pair.titleText, revealBidiControls(row.title));
      setTextIfChanged(pair.sourceEl, revealBidiControls(row.source));
      setTextIfChanged(pair.countEl, typeof row.count === 'number' && Number.isFinite(row.count) ? String(row.count) : '\u2014');
      setTextIfChanged(pair.statusEl, revealBidiControls(row.status));

      const detailCopy = row.detail ? revealBidiControls(row.detail) : 'No extra detail recorded.';
      setTextIfChanged(pair.detailText, detailCopy);

      const actionNodes: HTMLElement[] = [];
      const safeUrl = resolveSafeLinkUrl(row.href);
      if (safeUrl) {
        setAttrIfChanged(pair.linkEl, 'href', safeUrl);
        setTextIfChanged(pair.linkEl, revealBidiControls(row.hrefLabel ?? 'Open source'));
        actionNodes.push(pair.linkEl);
      } else {
        pair.linkEl.removeAttribute('href');
      }
      if (row.needsDecision && options.onOpenPill !== undefined) {
        actionNodes.push(pair.pillBtn);
      }
      pair.detailActions.hidden = actionNodes.length === 0;
      placeChildren(pair.detailActions, actionNodes, getActiveElementInRoot(pair.detailActions, doc));

      const isOpen = expandedKeys.has(key);
      pair.fold.set(isOpen);
      pair.fold.panel.toggleAttribute('inert', !isOpen);
      setAttrIfChanged(pair.mainRow, 'data-as-expanded', String(isOpen));
      setAttrIfChanged(pair.detailRow, 'data-as-expanded', String(isOpen));

      trNodes.push(pair.mainRow, pair.detailRow);
    }

    rowMap = nextRowMap;
    placeChildren(tbody, trNodes, getActiveElementInRoot(tbody, doc));
  }

  function update(next: BatchTriageSummary): void {
    const idChanged = next.id !== data.id;
    data = next;
    if (idChanged) {
      expandedKeys.clear();
      activeFilter = 'all';
    }
    const shownTitle = revealBidiControls(next.title ?? 'Batch triage summary');
    root.setAttribute('aria-label', shownTitle);
    setTextIfChanged(titleEl, shownTitle);
    updateFilterButtons();

    const tileKeys = uniqueKeys(next.tiles);
    const nextTileMap = new Map<string, ReturnType<typeof createTile>>();
    next.tiles.forEach((tile, index) => {
      const key = tileKeys[index]!;
      const entry = tileMap.get(key) ?? createTile();
      nextTileMap.set(key, entry);
      setAttrIfChanged(entry.el, 'data-as-tone', tile.tone ?? 'neutral');
      setTextIfChanged(entry.label, revealBidiControls(tile.label));
      setTextIfChanged(entry.value, revealBidiControls(tile.value));
      setTextIfChanged(entry.hint, revealBidiControls(tile.hint ?? ''));
      entry.hint.hidden = !tile.hint;
    });
    tileMap = nextTileMap;
    placeChildren(tilesGrid, Array.from(tileMap.values(), (t) => t.el), getActiveElementInRoot(tilesGrid, doc));

    renderTable();
  }

  update(summary);
  return { element: root, update, destroy: () => undefined };
}
