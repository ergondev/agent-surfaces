import type { SurfaceImagePolicyOptions } from '../core/contracts.js';
import type { PrimitiveNameV1 } from '../contracts/primitives.v1.js';
import type { Json } from '../runtime/core.js';
import {
  press,
  type Action,
  type Back,
  type CoreEvent,
  type Resolved,
  type Text,
} from '../runtime/surface.js';
import {
  fillMessage,
  fillSentence,
  findPlainRange,
  hasTypedArgument,
  isolateText,
  type TextDirection,
  type TextRange,
} from './bidi.js';
import { renderDiff } from './diff.js';
import {
  SVG_NS,
  clearChildren,
  getActiveElementInRoot,
  getFocusables,
  getFocusedElement,
  getSelectionAround,
  getTargetElement,
  hasTag,
  holdsControl,
  isHtmlElementNode,
  isRendered,
  isRightToLeft,
  isTextInputLike,
  placeChildren,
  writesLines,
} from './dom.js';
import {
  encodeIdPart,
  formatDuration,
  formatMoment,
  formatRelative,
  parseMoment,
  sparklinePoints,
} from './format.js';
import {
  FORGET_MS,
  LATE_MS,
  NO_TEXT,
  collectTakenDraftPaths,
  createDrafts,
  draftText,
  drawnOf,
  findPlace,
  takesDraft,
  type Author,
} from './drafts.js';
import {
  createPressGuards,
  fillCopies,
  type Actions,
  type Press,
  type Refusal,
  type Unclear,
} from './guard.js';
import { createSvgIcon } from './icons.js';
import { readMarkdownText, renderSafeMarkdown } from './markdown.js';
import { createOverlayStack, type DrawFocus, type Overlay } from './overlays.js';
import {
  resolveSafeLinkUrl,
  resolveSafeMediaUrl,
  revealBidiControls,
  setAttrIfChanged,
  setTextIfChanged,
} from './security.js';
import {
  normalizeTone,
  resolveStatusMeta,
  type ResolvedStatusMeta,
  type StatusShape,
} from './statuses.js';

export const PRIMITIVE_NAMES_V1: readonly PrimitiveNameV1[] = [
  // layout (9)
  'stack',
  'grid',
  'list',
  'card',
  'group',
  'tabs',
  'disclosure',
  'overlay',
  'divider',
  // content (10)
  'text',
  'markdown',
  'code',
  'image',
  'icon',
  'media',
  'badge',
  'status',
  'avatar',
  'link',
  // data (4)
  'progress',
  'sparkline',
  'table',
  'time',
  // input (6)
  'button',
  'field',
  'toggle',
  'select',
  'slider',
  'editable_text',
] as const;

export const PRIMITIVE_REGISTRY_V1: Record<PrimitiveNameV1, number[]> = Object.fromEntries(
  PRIMITIVE_NAMES_V1.map((name) => [name, [1]]),
) as Record<PrimitiveNameV1, number[]>;

export interface WebRendererDiagnostic {
  readonly code:
    | 'unknown_primitive'
    | 'unknown_status'
    | 'unknown_icon'
    | 'unknown_message'
    | 'unsafe_url'
    | 'blocked_image'
    | 'action_swapped'
    | 'action_cooldown'
    | 'incomplete_surface'
    | 'press_problem'
    | 'blank_button_label'
    | 'unsupported_feature';
  readonly nodeKey: string;
  readonly detail?: string;
}

export interface SurfacePressDispatch {
  readonly nodeKey: string;
  readonly eventName: string;
  readonly actionId: string;
  readonly time: string;
  readonly value: Json;
  readonly events: CoreEvent[];
  readonly back: Back[];
  readonly problem: string | null;
}

export interface SurfaceImagePolicyWithAssets extends SurfaceImagePolicyOptions {
  readonly resolveAssetUrl?: (assetId: string) => string | boolean | null | undefined;
}

export interface WebRendererOptions {
  readonly surfaceId: string;
  readonly page?: Record<string, unknown>;
  /**
   * False when `resolve()` reached a limit, so the tree is not whole. The surface then shows a
   * warning, and no control sends anything to the host. `render()` can change it for each tree.
   */
  readonly complete?: boolean;
  readonly imagePolicy?: SurfaceImagePolicyWithAssets;
  readonly messages?: Readonly<Record<string, string>>;
  readonly resolveMessage?: (key: string, args: Json) => string | undefined;
  readonly onEvent?: (dispatch: SurfacePressDispatch) => void;
  readonly onAction?: (mutation: Extract<CoreEvent, { kind: 'mutate' }>['mutation']) => void;
  readonly onOpenLink?: (href: string, nodeKey: string) => void;
  readonly onCopy?: (text: string, nodeKey: string) => void;
  readonly onDiagnostic?: (diagnostic: WebRendererDiagnostic) => void;
  readonly actionIdFactory?: () => string;
  readonly timeFactory?: () => string;
  readonly device?: 'default' | 'tv';
  readonly theme?: 'light' | 'dark' | 'auto';
  readonly motion?: 'normal' | 'reduced';
  readonly transparency?: 'normal' | 'reduced';
  readonly actionSwapCooldownMs?: number;
  readonly document?: Document;
}

export interface SurfaceRenderUpdateOptions {
  readonly page?: Record<string, unknown> | undefined;
  readonly complete?: boolean | undefined;
}

export type WebRendererOptionsUpdate = {
  [K in keyof WebRendererOptions]?: WebRendererOptions[K] | undefined;
};

export interface SurfaceWebRenderer {
  readonly element: HTMLElement;
  render(tree: Resolved | null, update?: SurfaceRenderUpdateOptions): void;
  update(tree: Resolved | null, update?: SurfaceRenderUpdateOptions): void;
  setOptions(next: WebRendererOptionsUpdate): void;
  destroy(): void;
}

interface SendOptions {
  /** This event is the release of a press that started before. */
  readonly held?: boolean;
  /** A pointer made this click, so the press must have started on this control. */
  readonly byPointer?: boolean;
  /** The part of the control under the press, for example the row and the column of a table. */
  readonly detail?: string;
  /** The person started with this action, for example with the first key of a text. */
  readonly started?: Press | undefined;
  /** Runs when the press is accepted, before the host hears about it. */
  readonly onAccept?: (() => void) | undefined;
}

/**
 * `sent`: the event is sent, or it goes out after the next draw. `refused`: the control must show
 * its old value again. `none`: this event has no action.
 */
type SendResult = 'sent' | 'refused' | 'none';

interface DispatchOptions {
  /** The ids of the drafts whose newest value is in the actions. */
  readonly sent: readonly string[];
  /** The drafts know the value of this event already, because it waited. */
  readonly isKnown?: boolean;
  /** The host has a newer value at these places, so an older one must not go there. */
  readonly outdated?: ReadonlySet<string>;
}

/** An event that the guards accepted. */
interface AcceptedEvent {
  readonly rec: NodeRecord;
  readonly eventName: string;
  readonly value: Json;
  readonly onAccept: (() => void) | undefined;
}

/** A press that goes out after a later draw. */
interface WaitingPress extends AcceptedEvent {
  /**
   * The person gave the control a value. The control shows it already, so the host always gets it:
   * the commit of a text, or a choice that sends a message.
   */
  readonly isEdit: boolean;
  readonly started: Press;
  readonly since: number;
  readonly actions: Actions;
  /** The drafts that `actions` holds for sure, and the ones that a later draw decides about. */
  readonly holds: readonly string[];
  readonly unclear: readonly Unclear[];
  /** What the control itself showed at the time of the press. */
  readonly shown: Json | undefined;
  /** The drafts that show another value since the press. */
  readonly changed: Set<string>;
  /** What the host drew in the control at the time of the press. */
  readonly drawn: ReturnType<typeof drawnOf> | undefined;
  /** An edit: the host drew its own other value in the control since then, so of another record. */
  isElsewhere: boolean;
  /** An edit: the places that got a newer value in the meantime. */
  readonly outdated: Set<string>;
  /** An edit goes on waiting after its time, because its value is lost without it. Then it holds up no press. */
  isLate: boolean;
}

type FieldControl = HTMLInputElement | HTMLTextAreaElement;

interface EditableTextState {
  textarea: HTMLTextAreaElement;
  hostText: string;
  baselineText: string;
  draftText: string;
  known: string;
  mode: 'edit' | 'preview';
  hasLocalMode: boolean;
  isEdited: boolean;
  isNewer: boolean;
  isBehind: boolean;
  previewDrawn: string | null;
}

interface FieldState {
  control: FieldControl;
  /** Removes the listeners of `control`. */
  release: () => void;
  /** The text of the last draw. */
  hostText: string;
  /** The text of `control` with its line breaks. A control with one line cannot hold them. */
  full: string;
  /** The last text of `control` that came from the host or went to it. Any other text is typed. */
  known: string;
  /** The host drew another text after the last key. It can also be an older text of the person. */
  isNewer: boolean;
  /** The text of the host must come back when the person leaves the field. */
  isBehind: boolean;
  /** The commit that was here at the first key after the last commit. */
  commit: Press | null;
}

interface NodeRecord {
  readonly key: string;
  readonly type: string;
  readonly el: HTMLElement;
  readonly refs: Record<string, Element | Node>;
  readonly cleanup: (() => void)[];
  /** What the host heard about this node already: the part, and the problem that it had. */
  readonly reported: Map<string, string>;
  node: Resolved;
  /** What the node around this one makes of it: a row of a list, the panel of a tab, or nothing. */
  place: keyof typeof PLACE_ATTRS | null;
  on: Record<string, Action[]> | undefined;
  /** The input of the last expensive drawing, for example an icon or a Markdown text. */
  drawn: unknown;
  /** A control: the value of the host in the last draw. */
  hostValue: unknown;
  /** A disclosure: open or closed, also for the time that it has nothing to open. */
  isOpen: boolean;
  /** A list and a select: what the host shows as selected, and what an accepted press added to it. */
  selected: string[];
  selectionMode: 'none' | 'one' | 'many';
  isMovable: boolean;
  /** A slider: a finger or a key holds it. A field: an input method is open. */
  isTouched: boolean;
  /** A slider: the last value that it sent while it moved was refused. */
  isRefused: boolean;
  tableSort: { column: string; direction: 'up' | 'down' } | null;
  /** A combobox: the row that the arrow keys reached. */
  activeRow: string | null;
  field: FieldState | null;
  editableText: EditableTextState | null;
  overlay: Overlay | null;
  releaseRange: (() => void) | null;
}

let rendererInstanceCounter = 0;
let globalActionSeq = 0;
const globalActionNonce = Math.random().toString(36).slice(2, 10);

function defaultActionId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `act-${globalThis.crypto.randomUUID()}`;
  }
  globalActionSeq += 1;
  return `act-${globalActionNonce}-${Date.now().toString(36)}-${globalActionSeq}`;
}

/** A press on one of these belongs to that control, and never to the card or the row around it. */
const INTERACTIVE_DESCENDANT_SELECTOR =
  'button, a[href], input, select, textarea, summary, label, th, td, audio, video, [data-as-interactive="true"], [data-as-selectable="true"], [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="option"], [role="slider"], .as-overlay-panel';

/** Quiet events that carry the work of the person or close something. They never wait after a swap. */
const IMMEDIATE_EVENTS: Readonly<Record<string, readonly string[]>> = {
  field: ['change', 'commit', 'cancel'],
  editable_text: ['change', 'cancel', 'reset', 'modeChange'],
  slider: ['change'],
  overlay: ['close'],
  group: ['cancel'],
  list: ['cancel'],
  text: ['select'],
  markdown: ['select'],
};

/** The events that this renderer sends. It reports any other event of a known primitive. */
const SUPPORTED_EVENTS: Readonly<Record<string, readonly string[]>> = {
  list: ['select', 'move', 'cancel'],
  card: ['press'],
  group: ['cancel'],
  tabs: ['change'],
  disclosure: ['change'],
  overlay: ['close'],
  text: ['select'],
  markdown: ['select'],
  image: ['press', 'mark'],
  link: ['open'],
  table: ['sort', 'press'],
  button: ['press'],
  field: ['change', 'commit', 'submit', 'cancel'],
  editable_text: ['change', 'submit', 'cancel', 'reset', 'modeChange'],
  toggle: ['change'],
  select: ['change'],
  slider: ['change', 'commit'],
};

/** The events that send the value of a control. */
const VALUE_EVENTS: Readonly<Record<string, readonly string[]>> = {
  field: ['change', 'commit'],
  editable_text: ['change'],
  slider: ['change', 'commit'],
  toggle: ['change'],
  disclosure: ['change'],
  tabs: ['change'],
  select: ['change'],
  list: ['select'],
};

/** A row of plain values in a table has no fields of a node. */
const PLAIN_ROW: Resolved = { key: '', type: 'row', v: 1, props: {}, children: [] };

/**
 * What a text is for:
 * - `words`: a person reads it.
 * - `marks`: a link, a path or an id. Hidden direction characters in the data show as marks.
 * - `exact`: an input, code or a value. It is exactly the text of the data.
 */
type TextUse = 'words' | 'marks' | 'exact';

/** The prop that holds the value of these controls. For all others it is `value`. */
const VALUE_PROPS: Readonly<Record<string, string>> = {
  toggle: 'on', disclosure: 'open', tabs: 'active', list: 'selected',
};

const ALLOWED_SELECT_VIEWS = new Set(['menu', 'list', 'segments', 'cards']);
const LIST_ROLES: Readonly<Record<string, string>> = {
  list: 'list', tree: 'tree', feed: 'feed', menu: 'menu', options: 'listbox',
};
const ROW_ROLES: Readonly<Record<string, string>> = {
  list: 'listitem', tree: 'treeitem', feed: 'article', menu: 'menuitem', options: 'option',
};
const FIELD_INPUT_TYPES: Readonly<Record<string, string>> = {
  number: 'number', date: 'date', time: 'time', search: 'search', colour: 'color',
};
/** The parts that scroll when their content is larger. */
const SCROLL_AREAS =
  '.as-code-pre[data-as-lines], .as-code-pre[data-as-wrap="false"], .as-table-wrap, .as-stack[data-as-scroll="true"]';
/** What an area gets while it is a stop of the Tab key. */
const SCROLL_STOP_ATTRS = ['data-as-scroll-stop', 'tabindex', 'role', 'aria-label'];
/** An area with the focus uses these keys and the arrow keys. There is nothing in it that Enter presses. */
const SCROLL_KEYS = new Set([' ', 'Enter', 'Home', 'End', 'PageUp', 'PageDown']);
/** `settleTree` marks each row of a tree, on every level. */
const TREE_ROW_SELECTOR = '[data-as-tree-row="true"]';
/** A row of a tree holds its child rows in another tree, or directly in the part that it opens. */
const TREE_ROW_PLACES = '[data-as-list-role="tree"] > *, .as-disclosure-content .as-disclosure';
const TREE_ROW_ATTRS = ['aria-level', 'aria-expanded', 'data-as-tree-row'];
const ROW_ATTRS = [
  'role', 'tabindex', 'aria-selected', 'data-as-row-id', 'data-as-selectable', 'data-as-active',
];
/** A list and tabs write these on their children. A child that moves out of them loses them again. */
const PLACE_ATTRS = {
  row: [...ROW_ATTRS, ...TREE_ROW_ATTRS],
  panel: ['role', 'id', 'aria-labelledby', 'hidden'],
};
const COMBOBOX_ATTRS = [
  'role', 'aria-autocomplete', 'aria-expanded', 'aria-controls', 'aria-activedescendant',
];
/** The Escape key sends `cancel` to these, and `close` to an overlay. */
const ESCAPE_CANCELS = new Set(['field', 'editable_text', 'list', 'group']);
const SLIDER_KEYS = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
]);
/** The letters of one word that a person types to find a row come faster than this. */
const FIND_PAUSE_MS = 700;

function isFromNestedInteractive(target: EventTarget | null, container: Element): boolean {
  const el = getTargetElement(target);
  if (!el || el === container) {
    return false;
  }
  const match = el.closest(INTERACTIVE_DESCENDANT_SELECTOR);
  return match !== null && match !== container && container.contains(match);
}

/** Read a table with a word from the data. A name like `constructor` finds nothing. */
function lookUp<T>(table: Readonly<Record<string, T>>, name: unknown): T | undefined {
  return typeof name === 'string' && Object.hasOwn(table, name) ? table[name] : undefined;
}

/** The host still sends a change of this control, so its old value is not the answer. */
function hasPendingWrite(node: Resolved): boolean {
  return node.write !== undefined || (node.writes?.length ?? 0) > 0;
}

function isPressKey(ev: KeyboardEvent): boolean {
  return ev.key === 'Enter' || ev.key === ' ';
}

/** The click of a pointer or of a key. Only the click of a pointer counts its presses in `detail`. */
function releaseOf(ev: MouseEvent, detail = ''): SendOptions {
  return { held: true, byPointer: ev.detail > 0, detail };
}

/** An input method uses Enter and Escape itself, for example to choose a Japanese word. */
function isComposing(ev: KeyboardEvent): boolean {
  return ev.isComposing || ev.keyCode === 229;
}

/** The child of `container` that holds `target`. */
function childAround(container: Element, target: EventTarget | null): HTMLElement | null {
  let el = getTargetElement(target);
  while (el && el.parentElement !== container) {
    el = el.parentElement;
  }
  return isHtmlElementNode(el) ? el : null;
}

/**
 * One name for each item, also when two items share an id. The first one keeps its id as the name,
 * so an item keeps its element when the list around it changes.
 */
function uniqueNames(ids: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return ids.map((id) => {
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return count === 0 ? id : `${id}\u0000${count}`;
  });
}

/** The elements that an earlier draw made for these items, by the name of the item. */
function elementsByName<T extends Element>(container: Element): Map<string, T> {
  const found = new Map<string, T>();
  for (const child of Array.from(container.children)) {
    const name = child.getAttribute('data-as-name');
    if (name !== null) {
      found.set(name, child as T);
    }
  }
  return found;
}

/** The result of a press without its writes to these places. */
function withoutWrites({ events, back }: ReturnType<typeof press>, places: ReadonlySet<string>) {
  const isKept = ({ path }: { readonly path: string }) =>
    !Array.from(places).some((place) => place === path || place.startsWith(`${path}/`));
  return {
    back: back.filter(isKept),
    events: events
      .map((event) => (event.kind === 'local' ? { ...event, ops: event.ops.filter(isKept) } : event))
      .filter((event) => event.kind !== 'local' || event.ops.length > 0),
  };
}

/** One segment of a JSON pointer. */
const pointerPart = (name: string): string => name.replace(/~/g, '~0').replace(/\//g, '~1');

const codePoints = (text: string): number => Array.from(text).length;

interface Caret {
  readonly start: number;
  readonly end: number;
  readonly direction: 'forward' | 'backward' | 'none' | null;
  readonly isAtEnd: boolean;
}

/** A number, a date or a colour input does not tell where its caret is. */
function readCaret(control: FieldControl): Caret | null {
  try {
    const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = control;
    return start === null || end === null
      ? null
      : { start, end, direction, isAtEnd: start === control.value.length };
  } catch {
    return null;
  }
}

/** Put the caret back. After the last letter it stays after the last letter. */
function setCaret(control: FieldControl, caret: Caret | null): void {
  if (!caret) {
    return;
  }
  const { length } = control.value;
  const start = caret.isAtEnd ? length : Math.min(caret.start, length);
  const end = caret.isAtEnd ? length : Math.min(caret.end, length);
  try {
    control.setSelectionRange(start, end, caret.direction ?? undefined);
  } catch {
    // The new control has no caret to set.
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const readIds = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((id) => asString(id)) : [];

function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    const s = String(value);
    if (s !== '[object Object]') {
      return s;
    }
  } catch {
    // Fall through to safe JSON serialization
  }
  try {
    return JSON.stringify(value) ?? fallback;
  } catch {
    return fallback;
  }
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function createStatusMarkSvg(doc: Document, shape: StatusShape): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'as-status-mark-svg');

  const add = (tag: string, attrs: Record<string, string>) => {
    const child = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, v);
    }
    svg.appendChild(child);
  };

  switch (shape) {
    case 'dot':
      add('circle', { cx: '6', cy: '6', r: '4', fill: 'currentColor' });
      break;
    case 'hollow':
      add('circle', { cx: '6', cy: '6', r: '3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' });
      break;
    case 'half':
      add('circle', { cx: '6', cy: '6', r: '3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' });
      add('path', { d: 'M6 2.5a3.5 3.5 0 0 1 0 7z', fill: 'currentColor' });
      break;
    case 'diamond':
      add('path', { d: 'M6 2l4 4-4 4-4-4z', fill: 'currentColor' });
      break;
    case 'check':
      add('path', { d: 'M2.5 6.5l2.5 2.5L9.5 3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      break;
    case 'cross':
      add('path', { d: 'M3 3l6 6M9 3l-6 6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round' });
      break;
    case 'minus':
      add('path', { d: 'M2.5 6h7', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round' });
      break;
    case 'triangle':
      add('path', { d: 'M6 2l4.5 8h-9z', fill: 'currentColor' });
      break;
    case 'ring':
      add('circle', { cx: '6', cy: '6', r: '3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-dasharray': '14 6' });
      break;
    case 'square':
    default:
      add('rect', { x: '3', y: '3', width: '6', height: '6', rx: '1', fill: 'currentColor' });
      break;
  }

  return svg;
}

/**
 * Create a zero-dependency keyed DOM renderer for `@ergondev/agent-surfaces` resolved trees.
 */
export function createSurfaceRenderer(initialOptions: WebRendererOptions): SurfaceWebRenderer {
  let options: WebRendererOptions = { ...initialOptions };
  const doc: Document = options.document ?? globalThis.document;
  if (!doc) {
    throw new Error('createSurfaceRenderer requires a DOM Document.');
  }

  let pageData: Record<string, unknown> = options.page ? { ...options.page } : {};
  let surfaceComplete = options.complete ?? true;
  let optionsRevision = 0;
  let isDrawing = false;
  let isDestroyed = false;
  let hasDrawn = false;
  /** The next draw is no answer of the host. It shows the last tree again. */
  let isRepeated = false;
  let queuedDraw: { tree: Resolved | null; update: SurfaceRenderUpdateOptions } | null = null;
  let clock: ReturnType<typeof setTimeout> | null = null;
  const instanceId = `as${++rendererInstanceCounter}`;

  let lastTree: Resolved | null = null;
  const records = new Map<string, NodeRecord>();
  // The host drew, but it did not take over a value of the person. So its own value comes back.
  const drafts = createDrafts(() => {
    isRepeated = true;
    render(lastTree);
  });
  const guards = createPressGuards(() => options.actionSwapCooldownMs ?? 250, drafts);
  /** Events that a control used. The controls around it leave them alone. */
  const claimed = new WeakSet<Event>();
  /** The fields with `focus: true` that were on the screen once. They ask for the focus only then. */
  const askedFocus = new WeakSet<HTMLElement>();

  /** The DOM id of a part of this surface. Different names never share an id. */
  const makeScopedId = (prefix: string, ...names: string[]): string =>
    [instanceId, prefix, ...names.map(encodeIdPart)].join('-');

  const getActiveElement = (): Element | null => getActiveElementInRoot(root, doc);

  // -------------------------------------------------------------- texts

  /** The direction of the page around the surface. A draw looks at most one time. */
  let pageDirection: TextDirection | null = null;
  const readPageDirection = (): TextDirection =>
    (pageDirection ??= isRightToLeft(root) ? 'rtl' : 'ltr');

  /** The text of a message for one use. The host hears about a message that has no text here. */
  const formatMessage = (
    { key, args }: Pick<Text, 'key' | 'args'>,
    use: TextUse,
    report: (code: WebRendererDiagnostic['code'], detail: string) => void,
    ranges?: TextRange[],
  ): string => {
    const resolved = options.resolveMessage?.(key, args);
    if (typeof resolved === 'string' && resolved.length > 0) {
      return use === 'marks' ? revealBidiControls(resolved) : resolved;
    }
    const template = lookUp(options.messages ?? {}, key);
    if (typeof template !== 'string') {
      if (resolved !== '') report('unknown_message', key);
      return '';
    }
    if (hasTypedArgument(template)) {
      // Only `resolveMessage` of the host can format a plural or a date. Its source is no text.
      report('unsupported_feature', `message.format:${key}`);
      return '';
    }
    const values = asRecord(args);
    const read = (name: string): string | undefined => {
      if (!Object.hasOwn(values, name)) return undefined;
      const value = asString(values[name]);
      return use === 'marks' ? revealBidiControls(value) : value;
    };
    return use === 'exact'
      ? fillMessage(template, read, ranges)
      : fillSentence(template, read, readPageDirection);
  };

  const textIndex = new WeakMap<Resolved, ReadonlyMap<string, Text>>();
  const findText = (node: Resolved, path: string): Text | undefined => {
    if (!node.texts) {
      return undefined;
    }
    let index = textIndex.get(node);
    if (!index) {
      index = new Map(node.texts.map((entry) => [entry.at, entry]));
      textIndex.set(node, index);
    }
    return index.get(path);
  };

  /**
   * `owner` hears about a missing message. A row of a table has no record, so its table does.
   * `ranges` gets the values of the message in an exact text.
   */
  const resolveTextFromNode = (
    node: Resolved,
    path: string,
    rawValue: unknown,
    use: TextUse = 'words',
    owner: NodeRecord | undefined = records.get(node.key),
    ranges?: TextRange[],
  ): string => {
    const hasText = typeof rawValue === 'string' && rawValue.length > 0;
    const { $msg, args } = asRecord(rawValue);
    const inline = typeof $msg === 'string' && $msg.length > 0 ? { key: $msg, args: (args ?? null) as Json } : null;
    const message = hasText ? null : (findText(node, path) ?? inline);
    if (!message) {
      const text = asString(rawValue);
      return use === 'marks' ? revealBidiControls(text) : text;
    }
    const report = (code: WebRendererDiagnostic['code'], detail: string) => {
      if (owner) emitOnce(owner, `${node.key}${path}`, code, detail);
    };
    return formatMessage(message, use, report, ranges);
  };

  const nameOf = (node: Resolved, owner?: NodeRecord): string =>
    resolveTextFromNode(node, '/name', node.name, 'words', owner);

  const hasMutateAction = (on: Record<string, Action[]> | undefined): boolean => {
    if (!on) return false;
    for (const actions of Object.values(on)) {
      if (!Array.isArray(actions)) continue;
      for (const act of actions) {
        if (act && typeof act === 'object' && 'type' in act && typeof (act as { type?: unknown }).type === 'string') {
          return true;
        }
      }
    }
    return false;
  };

  const root = doc.createElement('div');
  root.className = 'as-surface';

  const banner = doc.createElement('div');
  banner.className = 'as-incomplete-banner';
  banner.setAttribute('role', 'status');
  banner.setAttribute('aria-live', 'polite');
  banner.hidden = true;
  banner.textContent = 'Surface is incomplete. Host actions are disabled.';
  root.appendChild(banner);

  const mountSlot = doc.createElement('div');
  mountSlot.className = 'as-surface-root';
  root.appendChild(mountSlot);

  const overlays = createOverlayStack(root, mountSlot, () => settleComboboxes());
  root.appendChild(overlays.layer);

  const applyRootAttrs = () => {
    setAttrIfChanged(root, 'data-as-surface-id', options.surfaceId);
    setAttrIfChanged(root, 'data-as-device', options.device === 'tv' ? 'tv' : null);
    setAttrIfChanged(root, 'data-as-theme', options.theme ?? null);
    setAttrIfChanged(root, 'data-as-motion', options.motion ?? null);
    setAttrIfChanged(root, 'data-as-transparency', options.transparency ?? null);
  };
  applyRootAttrs();

  const emitDiagnostic = (diag: WebRendererDiagnostic) => {
    options.onDiagnostic?.(diag);
  };

  /** Tell the host about one part of a node, and again only when this part has another problem. */
  const emitOnce = (
    rec: NodeRecord,
    part: string,
    code: WebRendererDiagnostic['code'],
    detail: string,
  ) => {
    if (rec.reported.get(part) === detail) return;
    rec.reported.set(part, detail);
    emitDiagnostic({ code, nodeKey: rec.key, detail });
  };

  const emitUnsupportedOnce = (rec: NodeRecord, feature: string) =>
    emitOnce(rec, feature, 'unsupported_feature', feature);

  /** The URL of a part that is not the main one, for example the captions of a video. */
  const readAsset = (rec: NodeRecord, part: string, asset: unknown): string | null => {
    const url = resolveSafeMediaUrl(asset, options.imagePolicy);
    if (!url && asset) emitOnce(rec, part, 'blocked_image', asString(asset));
    return url;
  };

  const listen = <K extends keyof HTMLElementEventMap>(
    rec: NodeRecord,
    target: HTMLElement,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ) => {
    target.addEventListener(type, handler);
    rec.cleanup.push(() => target.removeEventListener(type, handler));
  };

  // -------------------------------------------------------------- send an event

  const hasAction = (rec: NodeRecord, eventName: string): boolean =>
    (rec.on?.[eventName]?.length ?? 0) > 0;

  const isValueEvent = (rec: NodeRecord, eventName: string): boolean =>
    lookUp(VALUE_EVENTS, rec.type)?.includes(eventName) ?? false;

  /** Check an event of a control. It goes out now or after the next draw, or it is refused. */
  const send = (
    rec: NodeRecord,
    eventName: string,
    value: Json,
    { held, byPointer, detail = '', started, onAccept }: SendOptions = {},
  ): SendResult => {
    const immediate = lookUp(IMMEDIATE_EVENTS, rec.type)?.includes(eventName) ?? false;
    const isValue = isValueEvent(rec, eventName);
    const isCommit = eventName === 'commit';
    const isMessage = rec.on?.[eventName]?.some((action) => !('set' in action)) === true;
    const isChoice = isValue && !isCommit && !immediate;
    const isEdit = isCommit || (isChoice && isMessage);
    // The new value of a `change` is in the event. A copy of the draft beside it is the old value.
    const shown = isCommit || eventName === 'submit' ? value : undefined;
    const verdict = guards.check(rec.key, eventName, {
      held,
      byPointer,
      detail,
      immediate,
      press: started,
      shown,
      isEdit,
    });
    if (verdict.refused) {
      reportRefusal(rec, eventName, verdict.refused);
      return 'refused';
    }
    const { actions, holds } = verdict;
    // The event of a choice holds the new value of its control.
    const unclear = verdict.unclear.filter(({ isOwn }) => !(isOwn && isChoice));
    if (actions && isIncomplete(rec, actions)) {
      return 'refused';
    }
    if (isValue && !isCommit) {
      // The control shows a choice at once. So a choice must not send and empty a text that the host
      // did not show yet.
      if (isChoice && unclear.some(({ id }) => takesDraft(actions ?? [], id))) {
        reportLateText(rec, unclear);
        return 'refused';
      }
      beforeChange(rec);
    }
    if (!actions) {
      return 'none';
    }
    const canWait = isEdit || !(immediate || isValue);
    const isInFront = (press: WaitingPress) => !press.isLate || (isEdit && canTakeBack(press, rec));
    if (canWait && (unclear.length > 0 || waiting.some(isInFront))) {
      const own = drafts.get(rec.key);
      if (isChoice) onAccept?.();
      return waitForDraw({
        rec,
        eventName,
        value,
        onAccept: isChoice ? undefined : onAccept,
        isEdit,
        started: started ?? guards.hold(rec.key, eventName, detail),
        since: performance.now(),
        actions,
        holds,
        unclear,
        shown,
        // The other values of the action are the ones from before the choice.
        changed: new Set(isChoice && own ? [own.id] : []),
        drawn: own && drawnOf(own),
        isElsewhere: false,
        outdated: new Set(),
        isLate: false,
      });
    }
    return dispatch({ rec, eventName, value, onAccept }, fillCopies(actions, unclear), { sent: holds });
  };

  /**
   * Nothing goes to the host from an incomplete surface. The other parts of the event stay here
   * too: a draft that is emptied for a message that was never sent is a lost message.
   */
  const isIncomplete = (rec: NodeRecord, actions: Actions): boolean => {
    if (surfaceComplete || actions.every((action) => 'set' in action)) {
      return false;
    }
    emitDiagnostic({
      code: 'incomplete_surface',
      nodeKey: rec.key,
      detail: 'Blocked host mutation while surface is incomplete.',
    });
    return true;
  };

  const dispatch = (
    { rec, eventName, value, onAccept }: AcceptedEvent,
    actions: Actions,
    { sent, isKnown = false, outdated }: DispatchOptions,
  ): SendResult => {
    const actionId = options.actionIdFactory ? options.actionIdFactory() : defaultActionId();
    const time = options.timeFactory ? options.timeFactory() : new Date().toISOString();
    const place = drafts.get(rec.key)?.place?.path;
    const result = press(
      [...actions],
      { value, actionId, time },
      options.surfaceId,
      pageData as Record<string, Json>,
    );
    const { problem } = result;
    const { events, back } = outdated ? withoutWrites(result, outdated) : result;
    if (problem) {
      emitDiagnostic({ code: 'press_problem', nodeKey: rec.key, detail: problem });
    }
    const isAccepted = events.length > 0 || problem === null;
    if (isAccepted) {
      onAccept?.();
      const isValue = isValueEvent(rec, eventName);
      if (isValue && !isKnown && place !== undefined && back.some(({ path }) => path === place)) {
        for (const press of waiting) if (press.rec === rec) press.outdated.add(place);
      }
      const writes = drafts.give({ key: rec.key, isValue, isKnown, value, back, ...(!isValue && { sent }) });
      showWrites(writes, rec, sent);
    }
    const wasSending = isSending;
    isSending = true;
    try {
      if (events.length > 0 || back.length > 0 || problem !== null) {
        options.onEvent?.({ nodeKey: rec.key, eventName, actionId, time, value, events, back, problem });
      }
      for (const event of events) {
        if (event.kind === 'mutate') {
          options.onAction?.(event.mutation);
        }
      }
    } finally {
      isSending = wasSending;
    }
    if (isDue && !isSending) sendWaiting();
    return isAccepted ? 'sent' : 'refused';
  };

  /**
   * An accepted press can write a draft, for example empty it after it sent the message. The field
   * shows that at once and does not wait for the next draw. So a second Enter or a click on "Send"
   * right after it never sends the same message again.
   */
  const showWrites = (
    writes: ReturnType<typeof drafts.give>,
    sender: NodeRecord,
    sent: readonly string[],
  ) => {
    for (const [key, { value, by, isChange }] of writes) {
      const rec = records.get(key);
      const id = drafts.get(key)?.id;
      const isOther = rec?.field
        ? draftText(readField(rec.field.control)) !== draftText(value)
        : rec?.editableText
          ? draftText(rec.editableText.draftText) !== draftText(value)
          : isChange;
      if (by === 'press' && isOther) {
        guards.replaced(key);
        keepForWaiting(key, by);
        dropWaiting(({ holds, unclear }) => id !== undefined && [...holds, ...unclear.map((draft) => draft.id)].includes(id));
      }
      if ((!rec?.field && !rec?.editableText) || !isOther) {
        continue;
      }
      // With no value the field can show a default text, and only the host knows that one.
      const isSent = rec === sender || (id !== undefined && sent.includes(id));
      if (value !== null || isSent) {
        if (rec.field) writeField(rec, asString(value), by);
        else writeEditable(rec, asString(value), by);
      }
    }
  };

  /**
   * The presses that wait for the next draw, oldest first.
   *
   * An action can hold a copy of a draft, and only a draw can show which of its values that is. So
   * the first press after a text in a new field waits when the host draws late, for example ten
   * times in a second while an answer streams in. It then goes out with the text that the person
   * saw at the time of the press. A later message never overtakes it.
   */
  const waiting: WaitingPress[] = [];
  let waitTimer: ReturnType<typeof setTimeout> | null = null;
  /** The host gets an event now. When it draws inside this event, the next press waits for the end. */
  let isSending = false;
  /** There was a draw, so a press that waits can go on. */
  let isDue = false;

  /** This press could take the value of a newer edit of `rec` back. So the newer edit waits for it. */
  const canTakeBack = (older: WaitingPress, rec: NodeRecord): boolean =>
    guards.canHold(older.rec.key, older, rec.key);

  const waitForDraw = (next: WaitingPress): SendResult => {
    const { rec, eventName, value, actions, holds, unclear, isEdit } = next;
    const isTaken = (id: string | undefined) =>
      id !== undefined && waiting.some((older) => takesDraft(older.actions, id));
    if (isEdit) {
      // An older press takes this text away, so there is no edit to save.
      if (eventName === 'commit' && isTaken(drafts.get(rec.key)?.id)) return 'sent';
      drafts.give({ key: rec.key, isValue: true, isHeld: true, value, back: [] });
    } else if ([...holds, ...unclear.map(({ id }) => id)].some((id) => isTaken(id) && takesDraft(actions, id))) {
      // The same message goes out with the older press.
      reportRefusal(rec, eventName, 'action_cooldown');
      return 'refused';
    }
    waiting.push(next);
    watchWaiting();
    return 'sent';
  };

  const stopWaiting = () => {
    if (waitTimer !== null) clearTimeout(waitTimer);
    waitTimer = null;
  };

  /** A host that draws nothing does not wake the presses, so a timer does. */
  const watchWaiting = () => {
    stopWaiting();
    if (waiting.length === 0) return;
    const ends = waiting.map(({ since, isLate }) => since + (isLate ? FORGET_MS : LATE_MS));
    waitTimer = setTimeout(sendWaiting, Math.max(0, Math.min(...ends) - performance.now()));
  };

  const sendWaiting = () => {
    isDue = true;
    if (isSending) return;
    isSending = true;
    try {
      while (isDue) {
        isDue = false;
        const passed = new Set<WaitingPress>();
        for (let next = waiting[0]; next; next = waiting.find((press) => !passed.has(press))) {
          if (!resume(next) && !next.isLate) break;
          passed.add(next);
        }
      }
    } finally {
      isSending = false;
      watchWaiting();
    }
  };

  const stopWaitingFor = (press: WaitingPress) => {
    const at = waiting.indexOf(press);
    if (at !== -1) waiting.splice(at, 1);
    if (press.isEdit) drafts.release(press.rec.key, press.value);
  };

  /** This press goes out now, with its own value and with the values from its own time. */
  const sendOut = (next: WaitingPress, actions: Actions, holds: readonly string[]) => {
    if (!isIncomplete(next.rec, actions)) {
      const sent = holds.filter((id) => !next.changed.has(id));
      dispatch(next, actions, { sent, isKnown: true, outdated: next.outdated });
    }
  };

  /**
   * An edit that is over must reach the host, also when no later draw can bring it up to date. The
   * host hears when the message has no certain place for the edit, or when it still holds an older
   * value of another control. An older choice can be the record of the edit, so that one is right.
   */
  const sendEdit = (next: WaitingPress, actions: Actions, unclear: readonly Unclear[]) => {
    const open = unclear.filter(({ places }) => places === null);
    const isLost = open.some(({ isOwn }) => isOwn);
    if (!isLost) sendOut(next, fillCopies(actions, unclear), []);
    if (isLost || open.some(({ isOlder, isChoice }) => isOlder && !isChoice)) reportLateText(next.rec, open);
  };

  /** An old text must not go out in the place of the new one. The new one stays in its field. */
  const reportLateText = (rec: NodeRecord, unclear: readonly Unclear[]) => {
    for (const { key, field, editableText } of records.values()) {
      const id = drafts.get(key)?.id;
      if (unclear.some((draft) => draft.id === id)) {
        if (field) field.isBehind = false;
        if (editableText) editableText.isBehind = false;
      }
    }
    const detail = 'The host did not show the last text in time.';
    emitDiagnostic({ code: 'press_problem', nodeKey: rec.key, detail });
  };

  /** The host drew its own other value in this control after the press. So the old one is of another record. */
  const showsOther = ({ rec, drawn }: WaitingPress): boolean => {
    const own = drafts.get(rec.key);
    return own !== undefined && drawnOf(own) !== drawn && drawnOf(own).by === 'host';
  };

  /** False when this press must wait for one more draw. */
  const resume = (next: WaitingPress): boolean => {
    const { rec, eventName, started, shown, isEdit } = next;
    const props = asRecord(rec.node.props);
    const age = performance.now() - next.since;
    next.isLate = age >= LATE_MS;
    if (isEdit && showsOther(next)) next.isElsewhere = true;
    const older = waiting.slice(0, waiting.indexOf(next));
    if (isEdit && older.some((press) => canTakeBack(press, rec))) return false;
    const verdict =
      records.get(rec.key) === rec
        ? guards.check(rec.key, eventName, {
            detail: started.detail,
            press: started,
            immediate: true,
            shown,
            isEdit,
            older: next,
          })
        : null;
    const isEditableBlocked =
      rec.type === 'editable_text' &&
      (props.disabled === true || (props.readOnly === true && eventName !== 'cancel' && eventName !== 'modeChange'));
    const isLockedNow = isLocked(rec.node, props) || props.busy === true || isEditableBlocked;
    if (!verdict || verdict.refused || !verdict.actions || isLockedNow) {
      stopWaitingFor(next);
      // The person finished this edit before the control changed. So it goes to the old record.
      if (isEdit) sendEdit(next, next.actions, next.unclear);
      else reportRefusal(rec, eventName, verdict?.refused ?? 'action_swapped');
      return true;
    }
    const { actions, holds, unclear } = verdict;
    // An edit waits longer when only a draw can tell the place of its own text, or of a value that it
    // would take back. When the control shows the value of the host again, no such draw will come.
    const isEditOpen =
      isEdit &&
      unclear.some(({ id, isOwn, isOlder, places, value }) => {
        const draft = drafts.withId(id);
        const isOpen = !places && draft !== undefined && !drafts.isPassed(draft, draftText(value));
        return isOpen && (isOwn || (isOlder && !draft.isOver));
      });
    if (unclear.length > 0 && !next.isElsewhere && age < (isEditOpen ? FORGET_MS : LATE_MS)) {
      return false;
    }
    // The host did not draw in time. A host that never draws must not swallow the press. But this
    // press must not send an older value than the one that the person saw, or take a text away.
    stopWaitingFor(next);
    const isWrong = ({ id, isOlder }: Unclear) => {
      const draft = drafts.withId(id);
      // The host kept its own text all the time, for example because the new one is too long.
      const isKept = draft?.isLate === true && drawnOf(draft).storedText !== NO_TEXT && !next.changed.has(id);
      return takesDraft(actions, id) || (isOlder && !isKept);
    };
    if (!isEdit && unclear.some(isWrong)) {
      reportLateText(rec, unclear);
      return true;
    }
    if (isEdit) sendEdit(next, actions, unclear);
    else sendOut(next, actions, holds);
    return true;
  };

  /**
   * This control shows another value now. A waiting press keeps the one from its own time. But an edit
   * takes a value that the host draws: an older one in its message would take that one back.
   */
  const keepForWaiting = (key: string, by: Author) => {
    const id = drafts.get(key)?.id;
    if (id === undefined) return;
    for (const { changed, isEdit } of waiting) {
      if (!isEdit || by !== 'host') changed.add(id);
    }
  };

  /**
   * The person changes `rec` now. A waiting press that empties this draft would also take the new
   * value away, so that one does not go out. An edit of another control goes out without this write.
   */
  const beforeChange = (rec: NodeRecord) => {
    guards.changed(rec.key);
    keepForWaiting(rec.key, 'person');
    const id = drafts.get(rec.key)?.id;
    if (id === undefined) return;
    for (const press of Array.from(waiting)) {
      if (!takesDraft(press.actions, id)) continue;
      if (press.isEdit && press.rec !== rec) {
        press.outdated.add(id);
        continue;
      }
      stopWaitingFor(press);
      if (!press.isEdit) reportRefusal(press.rec, press.eventName, 'action_swapped');
    }
  };

  /** A value that these presses send is gone. The person saw it, so they must not send the new one. */
  const dropWaiting = (isGone: (press: WaitingPress) => boolean) => {
    for (const press of Array.from(waiting)) {
      if (press.isEdit || !isGone(press)) continue;
      stopWaitingFor(press);
      reportRefusal(press.rec, press.eventName, 'action_swapped');
    }
  };

  const reportRefusal = (rec: NodeRecord, eventName: string, refusal: Refusal) => {
    if (refusal === 'action_swapped') {
      emitDiagnostic({
        code: refusal,
        nodeKey: rec.key,
        detail: `Action for ${eventName} changed before release.`,
      });
    } else if (refusal === 'action_cooldown') {
      emitDiagnostic({
        code: refusal,
        nodeKey: rec.key,
        detail: `Action for ${eventName} ignored during swap cooldown.`,
      });
    }
  };

  // -------------------------------------------------------------- press a control

  const isBlocked = (el: Element): boolean =>
    (el as HTMLButtonElement).disabled === true ||
    el.getAttribute('aria-disabled') === 'true' ||
    el.getAttribute('aria-busy') === 'true';

  const recordOf = (el: Element): NodeRecord | undefined => {
    const key = el.getAttribute('data-as-key');
    return key === null ? undefined : records.get(key);
  };

  /** `el` sends `press`. It can be a button, or any element that acts as one. */
  const attachPress = (rec: NodeRecord, el: HTMLElement) => {
    const isOther = (ev: Event) => claimed.has(ev) || isFromNestedInteractive(ev.target, el);
    const isNative = hasTag(el, 'button');

    listen(rec, el, 'pointerdown', (ev) => {
      if (isOther(ev)) return;
      // Also without an action. It can get one before the release, and that is not a press on it.
      guards.begin(rec.key, 'press');
      if (hasAction(rec, 'press')) claimed.add(ev);
    });
    listen(rec, el, 'keydown', (ev) => {
      if (!isPressKey(ev) || isOther(ev)) return;
      if (!ev.repeat) guards.begin(rec.key, 'press');
      if (!hasAction(rec, 'press')) return;
      claimed.add(ev);
      if (isNative) return; // The browser sends a click.
      ev.preventDefault();
      if (!ev.repeat && !isBlocked(el)) send(rec, 'press', null, { held: true });
    });
    listen(rec, el, 'click', (ev) => {
      if (isOther(ev)) return;
      if (isBlocked(el)) {
        claimed.add(ev);
        guards.end(rec.key);
      } else if (send(rec, 'press', null, releaseOf(ev)) !== 'none') {
        claimed.add(ev);
      }
    });
  };

  const attachLink = (rec: NodeRecord) => {
    const linkOf = (ev: Event) => {
      const anchor = rec.refs.anchor as HTMLAnchorElement | undefined;
      return anchor?.contains(ev.target as Node) ? anchor : null;
    };
    listen(rec, rec.el, 'pointerdown', (ev) => {
      if (linkOf(ev)) guards.begin(rec.key, 'open');
    });
    listen(rec, rec.el, 'keydown', (ev) => {
      if (linkOf(ev) && ev.key === 'Enter' && !ev.repeat) guards.begin(rec.key, 'open');
    });
    listen(rec, rec.el, 'click', (ev) => {
      const href = linkOf(ev)?.getAttribute('href');
      if (!href) return;
      claimed.add(ev);
      const { refused } = guards.check(rec.key, 'open', releaseOf(ev));
      if (refused) {
        ev.preventDefault();
        reportRefusal(rec, 'open', refused);
        return;
      }
      if (options.onOpenLink) {
        ev.preventDefault();
        options.onOpenLink(href, rec.key);
      }
      send(rec, 'open', null);
    });
  };

  // -------------------------------------------------------------- disclosure

  const isExpandable = (rec: NodeRecord): boolean => asRecord(rec.node.props).expandable !== false;
  const isDisclosureOpen = (rec: NodeRecord): boolean => rec.isOpen && isExpandable(rec);

  const showDisclosure = (rec: NodeRecord) => {
    const open = isDisclosureOpen(rec);
    const expanded = isExpandable(rec) ? String(open) : null;
    (rec.refs.content as HTMLElement).hidden = !open;
    setAttrIfChanged(rec.refs.summary as Element, 'aria-expanded', expanded);
    if (rec.el.getAttribute('role') === 'treeitem') {
      setAttrIfChanged(rec.el, 'aria-expanded', expanded);
    }
  };

  const toggleDisclosure = (rec: NodeRecord, release?: SendOptions) => {
    const focus = readFocus();
    const open = !isDisclosureOpen(rec);
    rec.isOpen = open;
    showDisclosure(rec);
    if (send(rec, 'change', open, release) === 'refused') {
      rec.isOpen = !open;
      showDisclosure(rec);
    }
    settleLists();
    // An overlay is on the screen only while its place is.
    settleFocus(focus, 'all');
  };

  const attachDisclosure = (rec: NodeRecord) => {
    const summary = rec.refs.summary as HTMLElement;
    const isOther = (ev: Event) =>
      !isExpandable(rec) || claimed.has(ev) || isFromNestedInteractive(ev.target, summary);
    listen(rec, summary, 'pointerdown', (ev) => {
      if (isOther(ev)) return;
      claimed.add(ev);
      guards.begin(rec.key, 'change');
    });
    listen(rec, summary, 'click', (ev) => {
      if (isOther(ev)) return;
      claimed.add(ev);
      toggleDisclosure(rec, releaseOf(ev));
    });
    listen(rec, summary, 'keydown', (ev) => {
      if (!isPressKey(ev) || isOther(ev)) return;
      claimed.add(ev);
      ev.preventDefault();
      if (!ev.repeat) toggleDisclosure(rec);
    });
  };

  // -------------------------------------------------------------- lists, trees and menus

  const rowIdOf = (row: Element): string =>
    row.getAttribute('data-as-row-id') ?? row.getAttribute('data-as-key') ?? '';

  const isSelectable = (rec: NodeRecord): boolean =>
    rec.selectionMode !== 'none' && hasAction(rec, 'select');

  const isTreeList = (list: Element): boolean => list.getAttribute('data-as-list-role') === 'tree';

  /** A tree inside a row of a tree is the same tree. This is the list around all of its rows. */
  const treeAround = (list: Element): Element => {
    let top = list;
    for (let el = list.parentElement; el && root.contains(el); el = el.parentElement) {
      if (isTreeList(el)) top = el;
    }
    return top;
  };

  /** The rows that the arrow keys of this list go through, and also the ones that are hidden now. */
  const rowsOf = (list: Element): HTMLElement[] =>
    Array.from(
      isTreeList(list) ? treeAround(list).querySelectorAll(TREE_ROW_SELECTOR) : list.children,
    ).filter(isHtmlElementNode);

  const listAround = (row: Element): Element | null => row.parentElement?.closest('.as-list') ?? null;

  /** The row of this list that holds `target`, on any level of a tree. */
  const rowAt = (list: Element, target: EventTarget | null): HTMLElement | null => {
    const row = childAround(list, target);
    const inner = isTreeList(list)
      ? getTargetElement(target)?.closest<HTMLElement>(TREE_ROW_SELECTOR)
      : null;
    return row && inner && listAround(inner) === list ? inner : row;
  };

  /** The arrow keys go past a row that is hidden or locked. */
  const canStopAt = (row: HTMLElement, scope: Element = root): boolean =>
    (row as HTMLButtonElement).disabled !== true && isRendered(row, scope);

  /** The next row that can have the focus. After the last row comes the first one again. */
  const rowBeside = (rows: readonly HTMLElement[], from: number, step: 1 | -1) => {
    const { length } = rows;
    for (let i = 1; i <= length; i++) {
      const row = rows[(((from + step * i) % length) + length) % length]!;
      if (canStopAt(row)) return row;
    }
    return undefined;
  };

  /** The arrow key in reading order. In a text from right to left, the right key goes back. */
  const readingKey = (el: Element, key: string): string => {
    if (key === 'ArrowLeft') return isRightToLeft(el) ? 'ArrowRight' : key;
    if (key === 'ArrowRight') return isRightToLeft(el) ? 'ArrowLeft' : key;
    return key;
  };

  /** One row of a list is a stop of the Tab key, and the arrow keys reach the others. */
  const moveTabStop = (rows: readonly HTMLElement[], stop: HTMLElement | undefined) => {
    for (const row of rows) {
      setAttrIfChanged(row, 'tabindex', row === stop ? '0' : '-1');
    }
  };

  const focusRow = (rows: readonly HTMLElement[], row: HTMLElement | null | undefined) => {
    if (row) {
      moveTabStop(rows, row);
      row.focus();
    }
  };

  /** The press came from a list inside the row that has its own rows, so it is not about this row. */
  const isFromInnerList = (list: Element, target: EventTarget | null): boolean => {
    let el = getTargetElement(target);
    while (el && el !== list) {
      if (el.getAttribute('data-as-owns-rows') === 'true') return true;
      el = el.parentElement;
    }
    return false;
  };

  const selectRow = (rec: NodeRecord, row: Element, release?: SendOptions) => {
    const id = rowIdOf(row);
    const next =
      rec.selectionMode !== 'many'
        ? [id]
        : rec.selected.includes(id)
          ? rec.selected.filter((other) => other !== id)
          : [...rec.selected, id];
    send(rec, 'select', next, {
      ...release,
      // A pick that was refused must not travel with the next one.
      onAccept: () => {
        rec.selected = next;
      },
    });
  };

  const moveRow = (rec: NodeRecord, row: HTMLElement, step: number) => {
    const rows = Array.from(row.parentElement?.children ?? []);
    const target = rows.indexOf(row) + step;
    if (target < 0 || target >= rows.length) return false;
    const before = step < 0 ? rows[target] : rows[target + 1];
    // `to` is the row that holds this list, for example a lane of a board.
    const lane = row.parentElement?.closest('[data-as-row-id]');
    send(rec, 'move', {
      id: rowIdOf(row),
      before: before ? rowIdOf(before) : null,
      to: lane && root.contains(lane) ? rowIdOf(lane) : rec.key,
    });
    return true;
  };

  /** Right opens a row of a tree or enters it. Left closes it or goes to the row around it. */
  const stepIntoTree = (rec: NodeRecord, row: HTMLElement, key: string): boolean => {
    const disclosure = recordOf(row);
    const canToggle = disclosure?.type === 'disclosure' && isExpandable(disclosure);
    const isOpen = canToggle && isDisclosureOpen(disclosure);
    const rows = rowsOf(rec.el);
    if (key === 'ArrowRight' ? canToggle && !isOpen : isOpen) {
      // The control with the focus can be in the part that closes.
      if (isOpen && disclosure!.refs.content!.contains(getActiveElement())) focusRow(rows, row);
      toggleDisclosure(disclosure!);
      return true;
    }
    const next =
      key === 'ArrowRight'
        ? rows.find((other) => other !== row && row.contains(other) && canStopAt(other))
        : row.parentElement?.closest<HTMLElement>(TREE_ROW_SELECTOR);
    focusRow(rows, next);
    return next != null;
  };

  let findWord = '';
  let findTime = -Infinity;
  const findRow = (rows: readonly HTMLElement[], from: number, letter: string) => {
    const time = performance.now();
    findWord = time - findTime < FIND_PAUSE_MS ? findWord + letter : letter;
    findTime = time;
    const letters = Array.from(findWord.toLocaleLowerCase());
    // The same letter again and again goes through all the rows that start with it.
    const isOneLetter = letters.every((other) => other === letters[0]);
    const word = isOneLetter ? letters[0]! : letters.join('');
    const start = Math.max(0, isOneLetter ? from + 1 : from);
    return [...rows.slice(start), ...rows.slice(0, start)].find(
      (row) =>
        (row.getAttribute('aria-label') ?? row.textContent ?? '')
          .trim()
          .toLocaleLowerCase()
          .startsWith(word) && canStopAt(row),
    );
  };

  const attachList = (rec: NodeRecord) => {
    const list = rec.el;
    const rowOf = (ev: Event): HTMLElement | null => {
      const row = rowAt(list, ev.target);
      return row && !isFromInnerList(list, ev.target) && !isFromNestedInteractive(ev.target, row)
        ? row
        : null;
    };
    listen(rec, list, 'pointerdown', (ev) => {
      const row = rowOf(ev);
      if (!row || claimed.has(ev)) return;
      guards.begin(rec.key, 'select', { detail: rowIdOf(row) });
      if (isSelectable(rec)) claimed.add(ev);
    });
    listen(rec, list, 'click', (ev) => {
      const row = rowOf(ev);
      if (!row) return;
      moveTabStop(rowsOf(list), row);
      if (claimed.has(ev) || !isSelectable(rec)) return;
      claimed.add(ev);
      selectRow(rec, row, releaseOf(ev, rowIdOf(row)));
    });
    listen(rec, list, 'keydown', (ev) => {
      const row = rowAt(list, ev.target);
      if (!row || claimed.has(ev) || isComposing(ev) || isTextInputLike(ev.target)) return;
      if (onListKey(rec, row, ev)) {
        claimed.add(ev);
        ev.preventDefault();
        ev.stopPropagation();
      }
    });
  };

  /** True when the list used the key. */
  const onListKey = (rec: NodeRecord, row: HTMLElement, ev: KeyboardEvent): boolean => {
    const key = readingKey(rec.el, ev.key);
    const role = rec.el.getAttribute('data-as-list-role');
    const isTree = isTreeList(rec.el);
    if (isPressKey(ev)) {
      const target = getTargetElement(ev.target)!;
      const isRow = isTree ? target.matches(TREE_ROW_SELECTOR) : target === row;
      // The row itself is the item here, so the key presses its main control, for example a link.
      const isItem = isRow && (isTree || role === 'menu' || role === 'options');
      if (isItem && !isSelectable(rec) && !hasTag(target, 'button')) {
        if (!ev.repeat) pressRow(target as HTMLElement);
        return true;
      }
      // A control in the row uses the key itself.
      if (!isSelectable(rec) || hasTag(row, 'button') || hasTag(ev.target, 'button')) return false;
      if (isFromInnerList(rec.el, ev.target) || isFromNestedInteractive(ev.target, row)) return false;
      if (!ev.repeat) selectRow(rec, row);
      return true;
    }
    if (rec.isMovable && ev.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
      return moveRow(rec, row, key === 'ArrowUp' ? -1 : 1);
    }
    if (ev.altKey || ev.ctrlKey || ev.metaKey || (isTree && treeAround(rec.el) !== rec.el)) {
      return false; // The outer list of a tree moves through all of its rows.
    }

    const rows = rowsOf(rec.el);
    const current = isTree ? getTargetElement(ev.target)?.closest<HTMLElement>(TREE_ROW_SELECTOR) : row;
    const index = current ? rows.indexOf(current) : -1;
    if (isTree && current && (key === 'ArrowRight' || key === 'ArrowLeft')) {
      return stepIntoTree(rec, current, key);
    }
    let next: HTMLElement | undefined;
    if (key === 'Home') {
      next = rowBeside(rows, -1, 1);
    } else if (key === 'End') {
      next = rowBeside(rows, 0, -1);
    } else if (key === 'ArrowDown') {
      next = rowBeside(rows, index, 1);
    } else if (key === 'ArrowUp') {
      next = rowBeside(rows, Math.max(0, index), -1);
    } else if (Array.from(key).length === 1 && (isTree || role === 'menu' || role === 'options')) {
      next = findRow(rows, index, key);
    }
    focusRow(rows, next);
    return next !== undefined;
  };

  /** After a draw: the level of each row of a tree, and one stop of the Tab key in each list. */
  const settleLists = () => {
    const active = getActiveElement();
    /** The rows of all trees, and the parts that they open. */
    const marked = new Set<Element>();
    const lists: Element[] = [];
    for (const { type, el } of records.values()) {
      if (type !== 'list') continue;
      if (isTreeList(el)) {
        const isInner = treeAround(el) !== el;
        setAttrIfChanged(el, 'role', isInner ? 'group' : 'tree');
        if (isInner) continue; // The outer list settles all the rows of its tree.
        settleTree(el, marked);
      }
      lists.push(el);
    }
    clearTreeMarks(marked);
    for (const el of lists) {
      const rows = rowsOf(el);
      // A panel that opens after this draw is still hidden, so only the list itself counts here.
      const findVisible = (matches: (row: HTMLElement) => boolean) =>
        rows.find((row) => matches(row) && canStopAt(row, el));
      moveTabStop(
        rows,
        (active && rows.filter((row) => row.contains(active) && canStopAt(row, el)).pop()) ??
          findVisible((row) => row.getAttribute('tabindex') === '0') ??
          findVisible((row) => row.getAttribute('aria-selected') === 'true') ??
          findVisible(() => true),
      );
    }
  };

  /** The list around these rows is not a tree any more, or the rows moved out of it. */
  const clearTreeMarks = (marked: ReadonlySet<Element>) => {
    for (const row of Array.from(root.querySelectorAll(TREE_ROW_SELECTOR))) {
      if (marked.has(row)) continue;
      const isRow = recordOf(row)?.place === 'row';
      for (const name of isRow ? TREE_ROW_ATTRS : PLACE_ATTRS.row) {
        // Its new place can have given it a role already, for example the panel of a tab.
        if (name !== 'role' || row.getAttribute('role') === 'treeitem') row.removeAttribute(name);
      }
    }
    for (const part of Array.from(root.querySelectorAll('.as-disclosure-content[role="group"]'))) {
      if (!marked.has(part)) part.removeAttribute('role');
    }
  };

  /** Mark the rows of a tree on every level, and tell a screen reader how deep each one is. */
  const settleTree = (tree: Element, marked: Set<Element>) => {
    for (const row of Array.from(tree.querySelectorAll<HTMLElement>(TREE_ROW_PLACES))) {
      const list = listAround(row);
      const owner = list && isTreeList(list) ? recordOf(list) : undefined;
      const rec = recordOf(row);
      if (!owner || !rec) continue; // A part of a menu or of a plain list inside the row.
      if (row.parentElement !== list) {
        // A nested row repeats for each child of the data. Any other disclosure is content of a row.
        if (!rec.node.row) continue;
        markRow(owner, row, rec.node);
        const group = row.parentElement?.closest('.as-disclosure-content');
        if (group) {
          marked.add(group);
          setAttrIfChanged(group, 'role', 'group');
        }
      }
      let level = 1;
      for (let el = row.parentElement; el && el !== tree; el = el.parentElement) {
        if (marked.has(el) && el.matches(TREE_ROW_SELECTOR)) level += 1;
      }
      marked.add(row);
      setAttrIfChanged(row, 'data-as-tree-row', 'true');
      setAttrIfChanged(row, 'aria-level', String(level));
      if (rec.type === 'disclosure') showDisclosure(rec);
    }
  };

  // -------------------------------------------------------------- combobox

  const isCombobox = (rec: NodeRecord): boolean =>
    rec.type === 'group' && asRecord(rec.node.props).combobox === true;

  /** The field and the rows can also be in a panel of the group. */
  const findInCombobox = <T extends Element>(rec: NodeRecord, selector: string): T[] =>
    [rec.el, ...overlays.panelsOf(rec.el)].flatMap((part) =>
      Array.from(part.querySelectorAll<T>(selector)),
    );

  const comboboxField = (rec: NodeRecord): FieldControl | null =>
    findInCombobox<FieldControl>(rec, '.as-field-input')[0] ?? null;

  const comboboxRows = (rec: NodeRecord): HTMLElement[] =>
    findInCombobox<HTMLElement>(rec, '.as-list > *:not(:disabled)').filter(
      (row) => row.closest('[hidden]') === null && row.querySelector('.as-list') === null,
    );

  /** Show the row that the arrow keys reached. The focus stays in the field. */
  const showActiveRow = (rec: NodeRecord): HTMLElement | undefined => {
    const field = comboboxField(rec);
    const rows = comboboxRows(rec);
    const active = rows.find((row) => row.getAttribute('data-as-key') === rec.activeRow);
    if (!active) rec.activeRow = null;
    // The old row can be locked now, and then the arrow keys do not reach it any more.
    for (const row of findInCombobox(rec, '[data-as-active]')) {
      if (row !== active) row.removeAttribute('data-as-active');
    }
    if (active) setAttrIfChanged(active, 'data-as-active', 'true');
    if (active && !active.id) active.id = makeScopedId('row', rec.activeRow ?? '');
    if (!field) return active;
    const list = rows[0]?.closest('.as-list');
    if (list && !list.id) list.id = makeScopedId('list', list.getAttribute('data-as-key') ?? '');
    setAttrIfChanged(field, 'role', 'combobox');
    setAttrIfChanged(field, 'aria-autocomplete', 'list');
    setAttrIfChanged(field, 'aria-expanded', String(rows.length > 0));
    setAttrIfChanged(field, 'aria-controls', list?.id || null);
    setAttrIfChanged(field, 'aria-activedescendant', active?.id ?? null);
    return active;
  };

  /** A combobox says what is on the screen. So this comes after the panels opened and closed. */
  const settleComboboxes = () => {
    const fields = new Set<Element | null>();
    const activeRows = new Set<Element | undefined>();
    for (const rec of records.values()) {
      if (!isCombobox(rec)) continue;
      activeRows.add(showActiveRow(rec));
      fields.add(comboboxField(rec));
    }
    for (const row of Array.from(root.querySelectorAll('[data-as-active]'))) {
      if (!activeRows.has(row)) row.removeAttribute('data-as-active');
    }
    for (const { field } of records.values()) {
      if (field?.control.getAttribute('role') !== 'combobox' || fields.has(field.control)) continue;
      for (const name of COMBOBOX_ATTRS) field.control.removeAttribute(name);
    }
  };

  const pressRow = (row: HTMLElement) => {
    const rec = recordOf(row);
    const around = listAround(row);
    const list = around ? recordOf(around) : undefined;
    if (rec && (rec.type === 'button' || rec.type === 'card') && hasAction(rec, 'press')) {
      if (!isBlocked(row)) send(rec, 'press', null);
    } else if (list && isSelectable(list)) {
      selectRow(list, row);
    } else {
      // The first control of the row is its main one. With none, the row opens or closes.
      const summary = rec?.type === 'disclosure' ? (rec.refs.summary as HTMLElement) : null;
      (getFocusables(summary ?? row, root)[0] ?? summary)?.click();
    }
  };

  /** The arrow keys and Enter in the field of a combobox, before the field gets them. */
  const onComboboxKey = (ev: KeyboardEvent) => {
    const field = getTargetElement(ev.target);
    if (!field?.classList.contains('as-field-input') || isComposing(ev)) return;
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const rec = nodesAround(field).find(isCombobox);
    if (!rec || field !== comboboxField(rec)) return;
    const rows = comboboxRows(rec);
    const index = rows.findIndex((row) => row.getAttribute('data-as-key') === rec.activeRow);
    if (rows.length > 0 && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      const step = ev.key === 'ArrowDown' ? index + 1 : index === -1 ? -1 : index - 1;
      const next = rows[(step + rows.length) % rows.length]!;
      rec.activeRow = next.getAttribute('data-as-key');
      showActiveRow(rec);
      next.scrollIntoView?.({ block: 'nearest' });
    } else if (ev.key === 'Enter' && index !== -1) {
      if (!ev.repeat) pressRow(rows[index]!);
    } else {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation(); // The field must not send its own `submit` too.
  };

  // -------------------------------------------------------------- one listener for many parts

  /**
   * Tabs, options and image marks come and go with each update. So the listeners are on the element
   * around them, and nothing grows with the number of updates.
   */
  const attachParts = (
    rec: NodeRecord,
    around: HTMLElement,
    selector: string,
    eventName: string,
    onPress: (part: HTMLElement, release: SendOptions) => void,
  ) => {
    const partOf = (ev: Event): HTMLElement | null => {
      const part = getTargetElement(ev.target)?.closest<HTMLElement>(selector) ?? null;
      return part && around.contains(part) && !claimed.has(ev) ? part : null;
    };
    const detailOf = (part: Element) => part.getAttribute('data-as-name') ?? '';
    listen(rec, around, 'pointerdown', (ev) => {
      const part = partOf(ev);
      if (!part) return;
      claimed.add(ev);
      guards.begin(rec.key, eventName, { detail: detailOf(part) });
    });
    listen(rec, around, 'keydown', (ev) => {
      const part = partOf(ev);
      if (!part || !isPressKey(ev) || ev.repeat) return;
      claimed.add(ev);
      guards.begin(rec.key, eventName, { detail: detailOf(part) });
    });
    listen(rec, around, 'click', (ev) => {
      const part = partOf(ev);
      if (!part) return;
      claimed.add(ev);
      if (isBlocked(part)) {
        guards.end(rec.key);
      } else {
        onPress(part, releaseOf(ev, detailOf(part)));
      }
    });
  };

  const attachTabs = (rec: NodeRecord) => {
    const tablist = rec.refs.tablist as HTMLElement;
    const tabIdOf = (tab: Element) => tab.getAttribute('data-as-tab-id') ?? '';
    attachParts(rec, tablist, '[data-as-tab-id]', 'change', (tab, release) => {
      send(rec, 'change', tabIdOf(tab), release);
    });
    listen(rec, tablist, 'keydown', (ev) => {
      const tab = childAround(tablist, ev.target);
      const tabs = Array.from(tablist.children) as HTMLElement[];
      const index = tab ? tabs.indexOf(tab) : -1;
      const key = readingKey(tablist, ev.key);
      let next: HTMLElement | undefined;
      if (index === -1) return;
      if (key === 'Home') next = tabs[0];
      else if (key === 'End') next = tabs[tabs.length - 1];
      else if (key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
      else if (key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
      if (!next) return;
      ev.preventDefault();
      ev.stopPropagation();
      next.focus();
      send(rec, 'change', tabIdOf(next));
    });
  };

  const attachOptions = (rec: NodeRecord) => {
    attachParts(rec, rec.el, '[data-as-option-id]', 'change', (option, release) => {
      const id = option.getAttribute('data-as-option-id') ?? '';
      const next =
        rec.selectionMode !== 'many'
          ? [id]
          : rec.selected.includes(id)
            ? rec.selected.filter((other) => other !== id)
            : [...rec.selected, id];
      send(rec, 'change', next, {
        ...release,
        onAccept: () => {
          rec.selected = next;
        },
      });
    });
  };

  // -------------------------------------------------------------- native inputs

  const attachToggle = (rec: NodeRecord) => {
    const input = rec.refs.input as HTMLInputElement;
    const show = (on: boolean) => {
      input.checked = on;
      setAttrIfChanged(input, 'aria-checked', String(on));
    };
    // The label is a part of the control, also when the toggle itself is the row of a list.
    const claim = (ev: Event) => {
      if (hasAction(rec, 'change')) claimed.add(ev);
    };
    listen(rec, rec.el, 'pointerdown', (ev) => {
      guards.begin(rec.key, 'change');
      claim(ev);
    });
    listen(rec, rec.el, 'click', claim);
    listen(rec, input, 'keydown', (ev) => {
      if (isPressKey(ev) && !ev.repeat) guards.begin(rec.key, 'change');
    });
    listen(rec, input, 'change', () => {
      const on = input.checked;
      setAttrIfChanged(input, 'aria-checked', String(on));
      if (send(rec, 'change', on, { held: true }) === 'refused') show(shownValue(rec) === true);
    });
  };

  const showSlider = (rec: NodeRecord, value: number) => {
    const input = rec.refs.input as HTMLInputElement;
    const text = String(value);
    if (input.value !== text) input.value = text;
    showSliderValue(rec);
  };

  const showSliderValue = (rec: NodeRecord) => {
    const { value } = rec.refs.input as HTMLInputElement;
    const unit = rec.el.getAttribute('data-as-unit');
    setTextIfChanged(rec.refs.readout as Element, unit ? `${value} ${isolateText(unit, 'ltr')}` : value);
  };

  const attachSlider = (rec: NodeRecord) => {
    const input = rec.refs.input as HTMLInputElement;
    const showHostValue = () => {
      rec.isRefused = false;
      showSlider(rec, shownValue(rec) as number);
    };
    const release = () => {
      rec.isTouched = false;
      guards.end(rec.key);
      if (rec.isRefused) showHostValue();
    };
    // The pointer can come up anywhere on the page, and the value is sent just after that.
    let stopWaiting = () => {};
    listen(rec, input, 'pointerdown', () => {
      guards.begin(rec.key, 'commit');
      rec.isTouched = true;
      stopWaiting();
      const onUp = () => {
        stopWaiting();
        setTimeout(release, 0);
      };
      stopWaiting = () => {
        doc.removeEventListener('pointerup', onUp, true);
        doc.removeEventListener('pointercancel', onUp, true);
      };
      doc.addEventListener('pointerup', onUp, true);
      doc.addEventListener('pointercancel', onUp, true);
    });
    rec.cleanup.push(() => stopWaiting());
    listen(rec, input, 'keydown', (ev) => {
      if (!SLIDER_KEYS.has(ev.key)) return;
      rec.isTouched = true;
      // A held key sends a value for each step, and all of them belong to the same press.
      if (!ev.repeat) guards.begin(rec.key, 'commit', { sticky: true });
    });
    listen(rec, input, 'keyup', (ev) => {
      if (SLIDER_KEYS.has(ev.key)) release();
    });
    listen(rec, input, 'blur', release);
    listen(rec, input, 'input', () => {
      const value = Number(input.value);
      showSliderValue(rec);
      rec.isRefused = send(rec, 'change', value) === 'refused';
    });
    listen(rec, input, 'change', () => {
      const value = Number(input.value);
      rec.isTouched = false;
      const result = send(rec, 'commit', value, { held: true });
      if (result === 'refused' || (result === 'none' && rec.isRefused)) showHostValue();
      rec.isRefused = false;
    });
  };

  // -------------------------------------------------------------- tables

  const attachTable = (rec: NodeRecord) => {
    const table = rec.refs.table as HTMLElement;
    /** A cell of this table, and never a cell of a table inside one of its cells. */
    const cellOf = (target: EventTarget | null): HTMLElement | null => {
      const cell = getTargetElement(target)?.closest<HTMLElement>('td, th') ?? null;
      return cell?.closest('table') === table ? cell : null;
    };
    const partOf = (ev: Event) => {
      const cell = claimed.has(ev) ? null : cellOf(ev.target);
      if (!cell || isFromNestedInteractive(ev.target, cell)) return null;
      const column = cell.getAttribute('data-as-col-id') ?? '';
      if (cell.getAttribute('data-as-table-cell') === 'true') {
        const row = cell.parentElement;
        const names = [row?.getAttribute('data-as-name'), cell.getAttribute('data-as-name'), column];
        return hasAction(rec, 'press')
          ? {
              eventName: 'press',
              detail: JSON.stringify(names),
              value: { row: row ? rowIdOf(row) : '', column },
            }
          : null;
      }
      if (cell.getAttribute('data-as-sortable') !== 'true') return null;
      const isUp = rec.tableSort?.column === column && rec.tableSort.direction === 'up';
      return { eventName: 'sort', detail: column, value: { column, direction: isUp ? 'down' : 'up' } };
    };

    listen(rec, table, 'pointerdown', (ev) => {
      const part = partOf(ev);
      if (!part) {
        // The press can still end on a cell that got an action in the meantime.
        if (cellOf(ev.target)) guards.begin(rec.key, 'press');
        return;
      }
      claimed.add(ev);
      guards.begin(rec.key, part.eventName, { detail: part.detail });
    });
    listen(rec, table, 'click', (ev) => {
      const part = partOf(ev);
      if (!part) return;
      claimed.add(ev);
      send(rec, part.eventName, part.value, releaseOf(ev, part.detail));
    });
    listen(rec, table, 'keydown', (ev) => {
      if (isTextInputLike(ev.target)) return;
      if (isPressKey(ev)) {
        const part = partOf(ev);
        if (!part) return;
        claimed.add(ev);
        ev.preventDefault();
        if (!ev.repeat) send(rec, part.eventName, part.value);
        return;
      }
      const cell = cellOf(ev.target);
      const next = cell && !claimed.has(ev) ? cellBeside(rec, cell, readingKey(cell, ev.key)) : null;
      if (!cell || !next) return;
      claimed.add(ev);
      ev.preventDefault();
      ev.stopPropagation();
      setAttrIfChanged(next, 'tabindex', '0');
      // The Tab key still reaches each heading that sorts.
      if (cell.getAttribute('data-as-sortable') !== 'true') cell.setAttribute('tabindex', '-1');
      next.focus();
    });
  };

  const cellBeside = (rec: NodeRecord, cell: HTMLElement, key: string): HTMLElement | null => {
    const row = cell.parentElement;
    if (!row) return null;
    const column = Array.from(row.children).indexOf(cell);
    let next: Element | null | undefined = null;
    if (key === 'ArrowRight') {
      next = cell.nextElementSibling;
    } else if (key === 'ArrowLeft') {
      next = cell.previousElementSibling;
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const { thead, tbody } = rec.refs as Record<string, Element>;
      const rows = [...Array.from(thead!.children), ...Array.from(tbody!.children)];
      next = rows[rows.indexOf(row) + (key === 'ArrowDown' ? 1 : -1)]?.children[column];
    }
    return isHtmlElementNode(next) ? next : null;
  };

  // -------------------------------------------------------------- selected text

  /** A selection grows with each move of the pointer or each key. The text is sent when it stops. */
  const SELECTION_PAUSE_MS = 150;
  let selectionTimer: ReturnType<typeof setTimeout> | null = null;
  let isWatchingSelection = false;
  /** The pointer is down, so the selection is not ready. */
  let isSelecting = false;

  const sendSelection = () => {
    const selection = getSelectionAround(root, doc);
    const selected = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!selected || selected.collapsed) return;
    const [rec, range] = findSelected(selected) ?? [];
    if (!rec || !range || !hasAction(rec, 'select')) return;
    const before = range.cloneRange();
    before.selectNodeContents(rec.el);
    before.setEnd(range.startContainer, range.startOffset);
    const from = before.toString().length;
    const plain = plainTextOf(rec);
    const part = findPlainRange(rec.el.textContent ?? '', plain, from, from + range.toString().length);
    const text = plain.slice(part.start, part.end);
    if (!text) return;
    const start = codePoints(plain.slice(0, part.start));
    send(rec, 'select', { text, start, end: start + codePoints(text) });
  };

  /**
   * The text or the Markdown text that holds all of the selected letters. A person who presses three
   * times on a text also selects the empty start of the next one.
   */
  const findSelected = (range: Range): readonly [NodeRecord, Range] | null => {
    const letters = range.toString();
    for (const place of [range.commonAncestorContainer, range.startContainer, range.endContainer]) {
      const el = getTargetElement(place)?.closest('[data-as-type="text"], [data-as-type="markdown"]');
      const rec = el && root.contains(el) ? recordOf(el) : undefined;
      if (!rec) continue;
      const part = doc.createRange();
      part.selectNodeContents(rec.el);
      if (rec.el.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
      if (rec.el.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
      if (part.toString() === letters) return [rec, part];
    }
    return null;
  };

  /** The text that a node shows, without the marks that the renderer put in it. */
  const plainTextOf = ({ type, node }: NodeRecord): string => {
    const text = resolveTextFromNode(node, '/props/text', node.props.text, 'exact');
    return type === 'text' ? text : readMarkdownText(doc, text, { imagePolicy: options.imagePolicy });
  };

  /** The selection changed since the last time that it was sent. */
  let hasNewSelection = false;
  const waitForSelection = () => {
    if (selectionTimer !== null) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      selectionTimer = null;
      if (isSelecting || !hasNewSelection) return;
      hasNewSelection = false;
      sendSelection();
    }, SELECTION_PAUSE_MS);
  };
  const onSelectionChange = () => {
    hasNewSelection = true;
    waitForSelection();
  };
  const onSelectionStart = () => {
    isSelecting = true;
  };
  const onSelectionEnd = () => {
    isSelecting = false;
    if (hasNewSelection) waitForSelection();
  };

  const watchSelection = (needed: boolean) => {
    if (needed === isWatchingSelection) return;
    isWatchingSelection = needed;
    if (needed) {
      doc.addEventListener('selectionchange', onSelectionChange);
      doc.addEventListener('pointerdown', onSelectionStart, true);
      doc.addEventListener('pointerup', onSelectionEnd, true);
      doc.addEventListener('pointercancel', onSelectionEnd, true);
    } else {
      isSelecting = false;
      doc.removeEventListener('selectionchange', onSelectionChange);
      doc.removeEventListener('pointerdown', onSelectionStart, true);
      doc.removeEventListener('pointerup', onSelectionEnd, true);
      doc.removeEventListener('pointercancel', onSelectionEnd, true);
      if (selectionTimer !== null) clearTimeout(selectionTimer);
      selectionTimer = null;
    }
  };

  // -------------------------------------------------------------- areas that scroll

  /**
   * An area that scrolls and holds no control is a stop of the Tab key itself. So a person without a
   * pointer can read all of it with the arrow keys. Only the layout knows if it scrolls, and a new
   * width changes that without a draw. So this looks at it just before the focus moves.
   */
  const settleScrollAreas = () => {
    const active = getActiveElement();
    for (const area of listScrollAreas()) {
      const rec = recordOf(area.closest('[data-as-key]')!);
      const place = rec?.el === area ? rec.place : null;
      if (!rec || place === 'row') continue; // A list gives its rows their stop.
      const canScroll = area.scrollWidth > area.clientWidth || area.scrollHeight > area.clientHeight;
      const isStop =
        area.matches(SCROLL_AREAS) &&
        (area === active || (canScroll && !holdsControl(area, root, 'data-as-scroll-stop')));
      setAttrIfChanged(area, 'data-as-scroll-stop', isStop ? 'true' : null);
      setAttrIfChanged(area, 'tabindex', isStop ? '0' : null);
      if (place !== null) continue; // The panel of a tab has its role and its name from the tab.
      const name = nameOf(rec.node);
      if (rec.type === 'stack') {
        setOwnRole(rec, isStop || name ? 'group' : null);
      } else {
        const word = rec.type === 'code' ? 'Code' : name || 'Data table';
        setAttrIfChanged(area, 'role', isStop ? 'group' : null);
        setAttrIfChanged(area, 'aria-label', isStop ? word : null);
      }
    }
  };
  const listScrollAreas = () =>
    Array.from(root.querySelectorAll<HTMLElement>(`${SCROLL_AREAS}, [data-as-scroll-stop]`));
  const onTabCapture = (ev: KeyboardEvent) => {
    if (ev.key === 'Tab') settleScrollAreas();
  };

  let isWatchingTab = false;
  const watchScrollAreas = (needed: boolean) => {
    if (needed === isWatchingTab) return;
    isWatchingTab = needed;
    // The Tab key can come from outside the surface.
    if (needed) doc.addEventListener('keydown', onTabCapture, true);
    else doc.removeEventListener('keydown', onTabCapture, true);
  };

  /**
   * An area with the focus keeps the keys that scroll it. So Space never presses the card around it.
   * An arrow key goes on to the next control when the area is at its end.
   */
  const isForScrollArea = (ev: KeyboardEvent): boolean => {
    const area = getTargetElement(ev.target);
    if (!area?.hasAttribute('data-as-scroll-stop') || ev.altKey || ev.ctrlKey || ev.metaKey) return false;
    const { scrollTop, scrollLeft, scrollWidth, scrollHeight, clientWidth, clientHeight } = area;
    const width = scrollWidth - clientWidth;
    // In a text from right to left, the start is 0 and the end is a negative number.
    const left = isRightToLeft(area) ? scrollLeft + width : scrollLeft;
    const rests: Readonly<Record<string, number>> = {
      ArrowUp: scrollTop,
      ArrowDown: scrollHeight - clientHeight - scrollTop,
      ArrowLeft: left,
      ArrowRight: width - left,
    };
    // The sizes are whole numbers, but the place of the scroll bar can be a part of a pixel.
    return SCROLL_KEYS.has(ev.key) || (lookUp(rests, ev.key) ?? 0) > 1;
  };

  // -------------------------------------------------------------- keys for the whole surface

  /** This control uses the arrow keys itself. A slider uses left and right for its value. */
  const keepsArrowKey = (target: Element, key: string): boolean => {
    if (!hasTag(target, 'input')) return isTextInputLike(target);
    const { type } = target as HTMLInputElement;
    return type === 'range'
      ? key === 'ArrowLeft' || key === 'ArrowRight'
      : type === 'text' || type === 'search' || type === 'number';
  };

  const focusBeside = (controls: readonly HTMLElement[], target: Element, step: number): boolean => {
    const index = controls.indexOf(target as HTMLElement);
    const next = index === -1 ? 0 : (index + step + controls.length) % controls.length;
    controls[next]?.focus();
    return controls.length > 0;
  };

  const onArrowKey = (target: Element, key: string): boolean => {
    const step = key === 'ArrowDown' || readingKey(target, key) === 'ArrowRight' ? 1 : -1;
    const menu = target.closest('.as-overlay-panel[role="menu"]');
    if (menu && !isTextInputLike(target) && (key === 'ArrowDown' || key === 'ArrowUp')) {
      return focusBeside(getFocusables(menu, root), target, step);
    }
    if (options.device !== 'tv' || keepsArrowKey(target, key)) return false;
    settleScrollAreas();
    return focusBeside(overlays.focusables(), target, step);
  };

  /** The nodes around an element, the innermost one first. */
  const nodesAround = (el: Element): NodeRecord[] =>
    overlays.pathFrom(el).flatMap((at) => recordOf(at) ?? []);

  /** The Escape key ends one thing: the innermost one around the focus that can end. */
  const onEscape = (target: Element, ev: KeyboardEvent) => {
    const endOf = ({ type, overlay }: NodeRecord) =>
      overlay ? (overlay.shown ? 'close' : '') : ESCAPE_CANCELS.has(type) ? 'cancel' : '';
    const rec = nodesAround(target).find((found) => {
      const eventName = endOf(found);
      if (!eventName || !hasAction(found, eventName)) return false;
      if (found.type === 'editable_text') {
        const props = asRecord(found.node.props);
        if (isLocked(found.node, props) || props.disabled === true) return false;
      }
      return true;
    });
    if (!rec) return;
    ev.preventDefault();
    ev.stopPropagation();
    // The key can still be down after it closed a dialog. That must not end the next thing too.
    if (!ev.repeat) send(rec, endOf(rec), null);
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const target = getTargetElement(ev.target);
    if (!target || claimed.has(ev) || ev.defaultPrevented || isComposing(ev)) return;
    if (ev.key === 'Escape') {
      onEscape(target, ev);
    } else if (!ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      if (ev.key === 'Tab') {
        overlays.moveTab(ev);
      } else if (ev.key.startsWith('Arrow') && onArrowKey(target, ev.key)) {
        ev.preventDefault();
      }
    }
  };

  const isButtonLike = (target: EventTarget | null): boolean =>
    getTargetElement(target)?.closest('button, input[type="checkbox"], [role="button"]') != null;

  /**
   * A held key comes again and again, and the browser makes a click from each Enter. That would send
   * the action many times, and also another action that took its place in the meantime. A held space
   * key would press the button that got the focus after the key went down.
   */
  const onKeyCapture = (ev: KeyboardEvent) => {
    if (isForScrollArea(ev)) {
      claimed.add(ev); // Only the browser uses this key.
      return;
    }
    if (isPressKey(ev) && !ev.repeat) {
      guards.down('key');
    } else if (isPressKey(ev) && (ev.key === 'Enter' ? !writesLines(ev.target) : isButtonLike(ev.target))) {
      ev.preventDefault();
    }
    onComboboxKey(ev);
  };
  const onPointerCapture = () => guards.down('pointer');
  const onClickEnd = () => guards.up();

  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('keydown', onKeyCapture, true);
  root.addEventListener('pointerdown', onPointerCapture, true);
  root.addEventListener('click', onClickEnd);

  // -------------------------------------------------------------- text fields

  const readNumber = (text: string): number | null =>
    text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : null;

  const readField = (control: FieldControl): Json =>
    control.getAttribute('data-as-kind') === 'number' ? readNumber(control.value) : control.value;

  /** What a control shows: the newest value of the person, until the host answers. */
  const shownValue = (rec: NodeRecord): unknown => drafts.newest(rec.key)?.value ?? rec.hostValue;

  /** Give the field a text that the person did not type here. The caret stays at its place. */
  const writeField = (rec: NodeRecord, text: string, by: Author) => {
    const field = rec.field!;
    const { control } = field;
    const caret = getActiveElement() === control ? readCaret(control) : null;
    if (control.value !== text) {
      control.value = text;
      setCaret(control, caret);
    }
    field.full = text;
    // The host can refuse the press. Then its old text comes back.
    field.isNewer = field.isBehind = by !== 'host';
    field.known = control.value;
    field.commit = null;
    if (by === 'host') {
      keepForWaiting(rec.key, by);
      if (drafts.end(rec.key)) guards.replaced(rec.key);
    }
  };

  /** This press can end without a message. Then the text must still be in its field. */
  const isHeld = (rec: NodeRecord): boolean => {
    const id = drafts.get(rec.key)?.id;
    return waiting.some(
      (press) => press.rec === rec || (id !== undefined && takesDraft(press.actions, id)),
    );
  };

  /**
   * Show the text of the host. The text of the person stays in the field when:
   * - an input method is open, because another text would break it,
   * - the answer of the host is still on its way, or a press that needs this text,
   * - the person uses the field, and the host has nothing newer, or
   * - the document does not show its text there.
   */
  const syncField = (rec: NodeRecord) => {
    const field = rec.field!;
    if (draftText(readField(field.control)) === draftText(rec.hostValue)) {
      field.known = field.control.value;
      field.isNewer = field.isBehind = false;
      return;
    }
    if (rec.isTouched || drafts.isWaiting(rec.key) || isHeld(rec) || drafts.isUnbound(rec.key)) {
      return;
    }
    const isInUse = getActiveElement() === field.control;
    const isTyped = field.control.value !== field.known;
    // A slow host still works through the older texts of the person. These are no news.
    if (isInUse ? field.isNewer && drafts.isNews(rec.key) && !isTyped : field.isBehind) {
      writeField(rec, field.hostText, 'host');
    }
  };

  const createField = (rec: NodeRecord, isMultiline: boolean): FieldState => {
    const old = rec.field;
    const control: FieldControl = isMultiline
      ? doc.createElement('textarea')
      : doc.createElement('input');
    control.className = isMultiline ? 'as-field-input as-field-textarea' : 'as-field-input';
    control.id = makeScopedId('field', rec.key);

    const listeners: (() => void)[] = [];
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      handler: (ev: HTMLElementEventMap[K]) => void,
    ) => {
      control.addEventListener(type, handler as EventListener);
      listeners.push(() => control.removeEventListener(type, handler as EventListener));
    };
    /** The host gets `text` now, so its next text replaces it. It can also store it. */
    const onAccept = (text: string, isStored: boolean) => () => {
      field.known = text;
      if (isStored) field.isBehind = true;
    };
    on('input', () => {
      field.isNewer = false;
      field.full = control.value;
      field.commit ??= guards.hold(rec.key, 'commit');
      send(rec, 'change', readField(control), { onAccept: onAccept(control.value, true) });
    });
    on('change', () => {
      const started = field.commit ?? undefined;
      field.commit = null;
      send(rec, 'commit', readField(control), { started, onAccept: onAccept(control.value, true) });
    });
    on('compositionstart', () => {
      rec.isTouched = true;
    });
    on('compositionend', () => {
      rec.isTouched = false;
      if (rec.field === field) syncField(rec);
    });
    on('blur', () => {
      rec.isTouched = false;
    });
    on('keydown', (ev) => {
      if (isComposing(ev)) return;
      // With many lines, Enter alone starts the next line.
      if (ev.key === 'Enter' && (!isMultiline || ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        if (ev.repeat) return;
        send(rec, 'submit', readField(control), { onAccept: onAccept(control.value, false) });
      }
    });

    const field: FieldState = {
      control,
      release: () => {
        for (const stop of listeners.splice(0)) stop();
      },
      hostText: old?.hostText ?? '',
      full: old?.full ?? '',
      known: old?.known ?? '',
      isNewer: old?.isNewer ?? false,
      isBehind: old?.isBehind ?? false,
      commit: old?.commit ?? null,
    };
    const wrap = rec.refs.inputWrap as HTMLElement;
    if (!old) {
      clearChildren(wrap);
      wrap.appendChild(control);
      return field;
    }
    // The field got one line or many lines while the person uses it. The draft and the caret stay.
    const isFocused = getActiveElement() === old.control;
    const caret = readCaret(old.control);
    const isTyped = old.control.value !== old.known;
    old.release();
    rec.isTouched = false; // The input method was open in the old control.
    control.value = old.full;
    if (!isTyped) field.known = control.value;
    if (askedFocus.has(old.control)) askedFocus.add(control);
    wrap.replaceChild(control, old.control);
    if (isFocused) {
      control.focus();
      setCaret(control, caret);
    }
    return field;
  };

  const drawField = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    if (props.rich === true) emitUnsupportedOnce(rec, 'field.rich');
    const hasMentions = Array.isArray(props.mentions) && props.mentions.length > 0;
    setAttrIfChanged(rec.el, 'data-as-mentions', hasMentions ? 'true' : null);
    if (hasMentions) emitUnsupportedOnce(rec, 'field.mentions');
    const isMultiline = props.multiline === true || props.rich === true;
    const isNew = !rec.field;
    if (!rec.field || hasTag(rec.field.control, 'textarea') !== isMultiline) {
      rec.field = createField(rec, isMultiline);
    }
    const field = rec.field;
    const { control } = field;
    const kind = asString(props.kind, 'text');
    if (!isMultiline) setAttrIfChanged(control, 'type', lookUp(FIELD_INPUT_TYPES, kind) ?? 'text');
    setAttrIfChanged(control, 'data-as-kind', kind);
    setAttrIfChanged(control, 'data-as-autofocus', props.focus === true ? 'true' : null);
    const hasShortcut = isMultiline && hasAction(rec, 'submit');
    setAttrIfChanged(control, 'aria-keyshortcuts', hasShortcut ? 'Control+Enter Meta+Enter' : null);
    setAttrIfChanged(control, 'dir', 'auto');
    for (const limit of ['min', 'max', 'step'] as const) {
      const value = kind === 'number' ? props[limit] : undefined;
      setAttrIfChanged(control, limit, value === undefined ? null : asString(value));
    }

    const labelEl = rec.refs.label as HTMLLabelElement;
    const label = nameOf(node);
    const placeholder = resolveTextFromNode(node, '/props/placeholder', props.placeholder);
    labelEl.hidden = !label;
    setAttrIfChanged(labelEl, 'for', control.id);
    setTextIfChanged(labelEl, label);
    setAttrIfChanged(control, 'aria-label', label ? null : placeholder || 'Input field');
    setAttrIfChanged(control, 'placeholder', placeholder || null);

    const errorEl = rec.refs.errorEl as HTMLElement;
    const error = resolveTextFromNode(node, '/props/error', props.error);
    errorEl.id = makeScopedId('field-err', node.key);
    errorEl.hidden = !error;
    setTextIfChanged(errorEl, error);
    setAttrIfChanged(control, 'aria-invalid', error ? 'true' : null);
    setAttrIfChanged(control, 'aria-describedby', error ? errorEl.id : null);
    control.disabled = isLocked(node, props);
    drawLockReason(rec, node, props);

    const text = resolveTextFromNode(node, '/props/value', props.value, 'exact');
    rec.hostValue = kind === 'number' ? readNumber(text) : text;
    if (isNew) {
      field.hostText = field.full = text;
      control.value = text;
      field.known = control.value;
      return;
    }
    if (field.hostText !== text) {
      field.hostText = text;
      field.isBehind = field.isNewer = true;
    }
    syncField(rec);
  };

  // -------------------------------------------------------------- editable_text

  const isEditableOverLimit = (rec: NodeRecord): boolean => {
    const state = rec.editableText;
    const maxLength = asRecord(rec.node.props).maxLength;
    if (!state || typeof maxLength !== 'number' || !Number.isFinite(maxLength) || maxLength <= 0) {
      return false;
    }
    return state.draftText.length > Math.floor(maxLength);
  };

  const updateEditableDirty = (rec: NodeRecord) => {
    const state = rec.editableText;
    if (!state) return;
    const props = asRecord(rec.node.props);
    const isDirty = state.draftText !== state.baselineText;
    setAttrIfChanged(rec.el, 'data-as-dirty', isDirty ? 'true' : null);
    const dirtyEl = rec.refs.dirtyEl as HTMLElement | undefined;
    if (dirtyEl) dirtyEl.hidden = !isDirty;
    const locked = isLocked(rec.node, props) || props.disabled === true;
    const readOnly = props.readOnly === true;
    const resetBtn = rec.refs.resetBtn as HTMLButtonElement | undefined;
    if (resetBtn) {
      const allowReset = props.allowReset === true;
      resetBtn.hidden = !allowReset || !isDirty;
      resetBtn.disabled = locked || readOnly || !isDirty;
    }
    const submitBtn = rec.refs.submitBtn as HTMLButtonElement | undefined;
    if (submitBtn) {
      submitBtn.disabled = locked || readOnly || isEditableOverLimit(rec);
    }
    const counterEl = rec.refs.counterEl as HTMLElement | undefined;
    if (counterEl) {
      const maxLength = props.maxLength;
      if (typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0) {
        counterEl.hidden = false;
        setTextIfChanged(counterEl, `${state.draftText.length} / ${Math.floor(maxLength)}`);
      } else {
        counterEl.hidden = true;
      }
    }
  };

  const renderEditablePreview = (rec: NodeRecord, force = false) => {
    const state = rec.editableText;
    const previewEl = rec.refs.previewEl as HTMLElement | undefined;
    if (!state || !previewEl) return;
    const drawKey = `${optionsRevision}:${state.draftText}`;
    if (!force && state.previewDrawn === drawKey) return;
    state.previewDrawn = drawKey;
    renderSafeMarkdown(doc, previewEl, state.draftText, {
      imagePolicy: options.imagePolicy,
      onOpenLink: options.onOpenLink ? (href) => options.onOpenLink?.(href, rec.key) : undefined,
      onDiagnostic: (code, detail) => emitDiagnostic({ code, nodeKey: rec.key, detail }),
    });
  };

  const applyEditableMode = (rec: NodeRecord, isMarkdown: boolean) => {
    const state = rec.editableText;
    if (!state) return;
    const effectiveMode: 'edit' | 'preview' = isMarkdown ? state.mode : 'edit';
    setAttrIfChanged(rec.el, 'data-as-mode', effectiveMode);
    const editWrap = rec.refs.editWrap as HTMLElement;
    const previewEl = rec.refs.previewEl as HTMLElement;
    editWrap.hidden = effectiveMode === 'preview';
    previewEl.hidden = effectiveMode !== 'preview';
    const modeToggle = rec.refs.modeToggle as HTMLElement | undefined;
    if (modeToggle) modeToggle.hidden = !isMarkdown;
    const editBtn = rec.refs.editModeBtn as HTMLButtonElement | undefined;
    const previewBtn = rec.refs.previewModeBtn as HTMLButtonElement | undefined;
    if (editBtn) {
      setAttrIfChanged(editBtn, 'aria-pressed', effectiveMode === 'edit' ? 'true' : 'false');
    }
    if (previewBtn) {
      setAttrIfChanged(previewBtn, 'aria-pressed', effectiveMode === 'preview' ? 'true' : 'false');
    }
    if (effectiveMode === 'preview') {
      renderEditablePreview(rec);
    }
  };

  const writeEditable = (rec: NodeRecord, text: string, by: Author) => {
    const state = rec.editableText!;
    const { textarea } = state;
    const caret = getActiveElement() === textarea ? readCaret(textarea) : null;
    if (textarea.value !== text) {
      textarea.value = text;
      setCaret(textarea, caret);
    }
    state.draftText = text;
    state.isNewer = state.isBehind = by !== 'host';
    state.known = textarea.value;
    state.isEdited = false;
    state.baselineText = text;
    if (by === 'host') {
      keepForWaiting(rec.key, by);
      if (drafts.end(rec.key)) guards.replaced(rec.key);
    }
    updateEditableDirty(rec);
    if (state.mode === 'preview') renderEditablePreview(rec, true);
  };

  const syncEditableText = (rec: NodeRecord) => {
    const state = rec.editableText!;
    const draft = drafts.get(rec.key);
    if (draftText(state.textarea.value) === draftText(rec.hostValue)) {
      state.known = state.textarea.value;
      state.draftText = state.textarea.value;
      state.isNewer = state.isBehind = false;
      state.isEdited = false;
      if (!draft || drawnOf(draft).by === 'host') {
        state.baselineText = state.hostText;
      }
      updateEditableDirty(rec);
      return;
    }
    if (
      rec.isTouched ||
      drafts.isWaiting(rec.key) ||
      isHeld(rec) ||
      drafts.isUnbound(rec.key)
    ) {
      updateEditableDirty(rec);
      return;
    }
    const isInUse = getActiveElement() === state.textarea;
    const isTyped = state.isEdited || state.textarea.value !== state.known;
    if (isInUse ? state.isNewer && drafts.isNews(rec.key) && !isTyped : state.isBehind) {
      writeEditable(rec, state.hostText, 'host');
      return;
    }
    updateEditableDirty(rec);
  };

  const drawEditableText = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const format: 'plain' | 'markdown' = props.format === 'markdown' ? 'markdown' : 'plain';
    const isMarkdown = format === 'markdown';
    const isNew = !rec.editableText;
    const textarea = rec.refs.textarea as HTMLTextAreaElement;
    const state: EditableTextState = rec.editableText ?? {
      textarea,
      hostText: '',
      baselineText: '',
      draftText: '',
      known: '',
      mode: props.mode === 'preview' && isMarkdown ? 'preview' : 'edit',
      hasLocalMode: false,
      isEdited: false,
      isNewer: false,
      isBehind: false,
      previewDrawn: null,
    };
    if (isNew) {
      rec.editableText = state;
      textarea.id = makeScopedId('editable', rec.key);
    }

    setAttrIfChanged(rec.el, 'data-as-format', format);
    setAttrIfChanged(textarea, 'dir', 'auto');
    const hasSubmitShortcut = hasAction(rec, 'submit');
    setAttrIfChanged(textarea, 'aria-keyshortcuts', hasSubmitShortcut ? 'Control+Enter Meta+Enter' : null);

    const labelEl = rec.refs.label as HTMLLabelElement;
    const label = nameOf(node);
    const placeholder = resolveTextFromNode(node, '/props/placeholder', props.placeholder);
    labelEl.hidden = !label;
    setAttrIfChanged(labelEl, 'for', textarea.id);
    setTextIfChanged(labelEl, label);
    setAttrIfChanged(textarea, 'aria-label', label ? null : placeholder || (isMarkdown ? 'Markdown editor' : 'Editable text'));
    setAttrIfChanged(textarea, 'placeholder', placeholder || null);

    const maxLength = props.maxLength;
    if (typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0) {
      setAttrIfChanged(textarea, 'maxlength', String(Math.floor(maxLength)));
    } else {
      setAttrIfChanged(textarea, 'maxlength', null);
    }

    const locked = isLocked(node, props) || props.disabled === true;
    const readOnly = props.readOnly === true;
    textarea.disabled = locked;
    textarea.readOnly = readOnly;
    drawLockReason(rec, node, props);

    const submitBtn = rec.refs.submitBtn as HTMLButtonElement;
    const cancelBtn = rec.refs.cancelBtn as HTMLButtonElement;
    const resetBtn = rec.refs.resetBtn as HTMLButtonElement;
    const submitLabel = resolveTextFromNode(node, '/props/submitLabel', props.submitLabel);
    const cancelLabel = resolveTextFromNode(node, '/props/cancelLabel', props.cancelLabel);
    const showSubmit = Boolean(submitLabel) || hasAction(rec, 'submit');
    const showCancel = Boolean(cancelLabel) || hasAction(rec, 'cancel');
    submitBtn.hidden = !showSubmit;
    submitBtn.disabled = locked || readOnly;
    setTextIfChanged(submitBtn, submitLabel || 'Save');
    cancelBtn.hidden = !showCancel;
    cancelBtn.disabled = locked;
    setTextIfChanged(cancelBtn, cancelLabel || 'Cancel');

    const footerEl = rec.refs.footerEl as HTMLElement;
    const hasCounter = typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0;
    footerEl.hidden = !showSubmit && !showCancel && props.allowReset !== true && !hasCounter;

    if (props.mode === 'preview' || props.mode === 'edit') {
      if (!state.hasLocalMode) {
        state.mode = isMarkdown ? props.mode : 'edit';
      }
    } else if (!isMarkdown) {
      state.mode = 'edit';
    }

    const text = resolveTextFromNode(node, '/props/value', props.value, 'exact');
    rec.hostValue = text;
    if (isNew) {
      state.hostText = state.baselineText = state.draftText = text;
      textarea.value = text;
      state.known = textarea.value;
      updateEditableDirty(rec);
      applyEditableMode(rec, isMarkdown);
      return;
    }
    if (state.hostText !== text) {
      state.hostText = text;
      state.isBehind = state.isNewer = true;
    }
    syncEditableText(rec);
    applyEditableMode(rec, isMarkdown);
  };

  // -------------------------------------------------------------- choices

  const isLocked = (node: Resolved, props: Record<string, unknown>): boolean =>
    props.locked === true || (!surfaceComplete && hasMutateAction(node.on));

  /** The person sees why a control is locked. */
  const drawLockReason = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const reason = props.locked === true ? resolveTextFromNode(node, '/props/reason', props.reason) : '';
    if (!reason) {
      (rec.refs.lockEl as Element | undefined)?.remove();
      delete rec.refs.lockEl;
      return;
    }
    let lockEl = rec.refs.lockEl as HTMLElement | undefined;
    if (!lockEl) {
      lockEl = doc.createElement('span');
      lockEl.className = 'as-lock-reason';
      lockEl.setAttribute('dir', 'auto');
      rec.refs.lockEl = lockEl;
      rec.el.appendChild(lockEl);
    }
    setTextIfChanged(lockEl, reason);
  };
  const lockReasonOf = (rec: NodeRecord): Node[] => (rec.refs.lockEl ? [rec.refs.lockEl] : []);

  interface Choice {
    readonly id: string;
    readonly name: string;
    readonly label: string;
    readonly description: string;
    readonly isLocked: boolean;
    readonly icon: unknown;
    readonly asset: unknown;
  }

  const readChoices = (node: Resolved, props: Record<string, unknown>): Choice[] => {
    const items = Array.isArray(props.options) ? props.options.map(asRecord) : [];
    const names = uniqueNames(items.map((item) => asString(item.id)));
    return items.map((item, i) => {
      const id = asString(item.id);
      const at = `/props/options/${i}`;
      return {
        id,
        name: names[i]!,
        label: resolveTextFromNode(node, `${at}/label`, item.label) || id,
        description: resolveTextFromNode(node, `${at}/description`, item.description),
        isLocked: item.locked === true,
        icon: item.icon,
        asset: item.asset,
      };
    });
  };

  const drawSelect = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { el } = rec;
    const view = typeof props.view === 'string' && ALLOWED_SELECT_VIEWS.has(props.view) ? props.view : 'menu';
    const name =
      nameOf(node) ||
      resolveTextFromNode(node, '/props/label', props.label) ||
      'Select';
    rec.hostValue = props.value;
    const hostSelected = readIds(shownValue(rec));
    const choices = readChoices(node, props);
    setAttrIfChanged(el, 'data-as-view', view);
    setAttrIfChanged(el, 'aria-label', name);
    drawLockReason(rec, node, props);
    rec.selectionMode = props.multiple === true ? 'many' : 'one';
    if (view === 'menu') {
      if (props.icon) emitUnsupportedOnce(rec, 'select.icon');
      if (props.iconOnly === true) emitUnsupportedOnce(rec, 'select.iconOnly');
      if (choices.some(({ icon }) => icon)) emitUnsupportedOnce(rec, 'select.options.icon');
      if (choices.some(({ asset }) => asset)) emitUnsupportedOnce(rec, 'select.options.asset');
      setOwnRole(rec, null);
      drawMenuSelect(rec, name, isLocked(node, props), hostSelected, choices);
      return;
    }
    rec.selected = hostSelected;
    setOwnRole(rec, rec.selectionMode === 'many' ? 'group' : 'radiogroup');
    delete rec.refs.selectEl;
    const known = elementsByName<HTMLButtonElement>(el);
    const buttons = choices.map((choice) => {
      const button = known.get(choice.name) ?? createChoiceButton(choice);
      const isSelected = String(hostSelected.includes(choice.id));
      button.className = `as-select-option as-select-option-${view}`;
      button.disabled = isLocked(node, props) || choice.isLocked;
      setAttrIfChanged(button, 'role', rec.selectionMode === 'many' ? 'checkbox' : 'radio');
      setAttrIfChanged(button, 'aria-checked', isSelected);
      setAttrIfChanged(button, 'data-as-selected', isSelected);
      drawChoice(rec, button, choice);
      return button;
    });
    placeChildren(el, [...buttons, ...lockReasonOf(rec)], getActiveElement());
  };

  const createChoiceButton = ({ id, name }: Choice): HTMLButtonElement => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.setAttribute('data-as-option-id', id);
    button.setAttribute('data-as-name', name);
    return button;
  };

  /** The picture, the label and the description of one option. */
  const drawChoice = (rec: NodeRecord, button: HTMLElement, choice: Choice) => {
    const url = choice.asset ? resolveSafeMediaUrl(choice.asset, options.imagePolicy) : null;
    const signature = JSON.stringify([choice.label, choice.description, choice.icon ?? null, url]);
    if (button.getAttribute('data-as-drawn') === signature) return;
    button.setAttribute('data-as-drawn', signature);
    if (!choice.description && !choice.icon && !choice.asset) {
      button.textContent = choice.label; // This also removes the picture of an earlier draw.
      return;
    }
    clearChildren(button);
    if (url) {
      const img = doc.createElement('img');
      img.className = 'as-select-option-image';
      img.setAttribute('referrerpolicy', 'no-referrer');
      img.alt = '';
      img.src = url;
      button.appendChild(img);
    } else if (choice.asset) {
      emitDiagnostic({ code: 'blocked_image', nodeKey: rec.key, detail: asString(choice.asset) });
    }
    if (choice.icon) button.appendChild(createIcon(rec, choice.icon));
    const text = doc.createElement('span');
    text.className = 'as-select-option-text';
    for (const [part, value] of [['label', choice.label], ['description', choice.description]] as const) {
      if (!value) continue;
      const line = doc.createElement('span');
      line.className = `as-select-option-${part}`;
      line.setAttribute('dir', 'auto');
      line.textContent = value;
      text.appendChild(line);
    }
    button.appendChild(text);
  };

  const isPlaceholder = (option: Element) => option.hasAttribute('data-as-placeholder');
  const pickedIds = (select: HTMLSelectElement): string[] =>
    Array.from(select.options)
      .filter((option) => option.selected && !isPlaceholder(option))
      .map((option) => option.value);

  const showPicked = (rec: NodeRecord, select: HTMLSelectElement) => {
    const options = Array.from(select.options);
    if (select.multiple) {
      for (const option of options) {
        const isSelected = rec.selected.includes(option.value);
        if (option.selected !== isSelected) option.selected = isSelected;
      }
    } else {
      const option =
        options.find((item) => !isPlaceholder(item) && rec.selected.includes(item.value)) ??
        options.find(isPlaceholder);
      if (option && !option.selected) option.selected = true;
    }
    rec.drawn = pickedIds(select).join('\u0000');
  };

  const createMenuSelect = (rec: NodeRecord): HTMLSelectElement => {
    const select = doc.createElement('select');
    select.className = 'as-select-native';
    select.addEventListener('pointerdown', () => guards.begin(rec.key, 'change'));
    select.addEventListener('keydown', (ev) => {
      if (!ev.repeat) guards.begin(rec.key, 'change');
    });
    select.addEventListener('change', () => {
      const picked = pickedIds(select);
      const result = send(rec, 'change', picked, {
        held: true,
        onAccept: () => {
          rec.selected = picked;
          rec.drawn = picked.join('\u0000');
        },
      });
      if (result === 'refused') showPicked(rec, select);
    });
    return select;
  };

  const drawMenuSelect = (
    rec: NodeRecord,
    name: string,
    locked: boolean,
    hostSelected: string[],
    choices: readonly Choice[],
  ) => {
    let select = rec.refs.selectEl as HTMLSelectElement | undefined;
    const isNew = !select;
    if (!select) {
      select = createMenuSelect(rec);
      rec.refs.selectEl = select;
      placeChildren(rec.el, [select, ...lockReasonOf(rec)], null);
    }
    select.multiple = rec.selectionMode === 'many';
    select.disabled = locked;
    setAttrIfChanged(select, 'aria-label', name);

    // A pick on the screen that is not sent yet stays, for example while the list is open.
    const isPicking =
      !isNew &&
      getActiveElement() === select &&
      pickedIds(select).join('\u0000') !== rec.drawn;

    const known = elementsByName<HTMLOptionElement>(select);
    const items = choices.map((choice) => {
      let option = known.get(choice.name);
      if (!option) {
        option = doc.createElement('option');
        option.value = choice.id;
        option.setAttribute('data-as-name', choice.name);
      }
      // A native option shows one text only.
      const text = choice.description
        ? `${isolateText(choice.label, readPageDirection())}: ${choice.description}`
        : choice.label;
      setTextIfChanged(option, text);
      option.disabled = choice.isLocked;
      return option;
    });
    // With no value, the browser would show the first option as if the person had picked it.
    const hasValue = choices.some(({ id }) => hostSelected.includes(id));
    if (!select.multiple && !hasValue) {
      const old = Array.from(select.options).find(isPlaceholder);
      items.unshift(old ?? createPlaceholder());
      setTextIfChanged(items[0]!, name);
    }
    const picked = pickedIds(select);
    placeChildren(select, items, null);
    rec.selected = hostSelected;
    if (isPicking) {
      for (const option of items) {
        const isPicked = picked.includes(option.value) && !isPlaceholder(option);
        if (option.selected !== isPicked && (select.multiple || isPicked)) option.selected = isPicked;
      }
    } else {
      showPicked(rec, select);
    }
  };

  const createPlaceholder = (): HTMLOptionElement => {
    const option = doc.createElement('option');
    option.value = '';
    option.hidden = true;
    option.disabled = true;
    option.setAttribute('data-as-placeholder', 'true');
    return option;
  };

  // -------------------------------------------------------------- the element of each primitive

  const createRecord = (node: Resolved): NodeRecord => {
    const type = node.unknown ? 'group' : node.type;
    let el: HTMLElement;
    const refs: Record<string, Element | Node> = {};

    switch (type) {
      case 'stack': {
        el = doc.createElement('div');
        el.className = 'as-stack';
        break;
      }
      case 'grid': {
        el = doc.createElement('div');
        el.className = 'as-grid';
        break;
      }
      case 'list': {
        el = doc.createElement('div');
        el.className = 'as-list';
        break;
      }
      case 'card': {
        el = doc.createElement('article');
        el.className = 'as-card';
        break;
      }
      case 'group': {
        el = doc.createElement('section');
        el.className = 'as-group';
        const heading = doc.createElement('h3');
        heading.className = 'as-group-heading';
        heading.hidden = true;
        heading.setAttribute('dir', 'auto');
        el.appendChild(heading);
        refs.heading = heading;
        const body = doc.createElement('div');
        body.className = 'as-group-body';
        el.appendChild(body);
        refs.body = body;
        break;
      }
      case 'tabs': {
        el = doc.createElement('div');
        el.className = 'as-tabs';
        const tablist = doc.createElement('div');
        tablist.className = 'as-tablist';
        tablist.setAttribute('role', 'tablist');
        el.appendChild(tablist);
        const panels = doc.createElement('div');
        panels.className = 'as-tab-panels';
        el.appendChild(panels);
        refs.tablist = tablist;
        refs.panels = panels;
        break;
      }
      case 'disclosure': {
        el = doc.createElement('div');
        el.className = 'as-disclosure';
        const summary = doc.createElement('div');
        summary.className = 'as-disclosure-summary';
        el.appendChild(summary);
        const content = doc.createElement('div');
        content.className = 'as-disclosure-content';
        el.appendChild(content);
        refs.summary = summary;
        refs.content = content;
        break;
      }
      case 'overlay': {
        el = doc.createElement('div');
        el.className = 'as-overlay';
        const anchor = doc.createElement('div');
        anchor.className = 'as-overlay-anchor';
        el.appendChild(anchor);
        refs.anchor = anchor;
        break;
      }
      case 'divider': {
        el = doc.createElement('hr');
        el.className = 'as-divider';
        break;
      }
      case 'text': {
        el = doc.createElement('span');
        el.className = 'as-text';
        el.setAttribute('dir', 'auto');
        break;
      }
      case 'markdown': {
        el = doc.createElement('div');
        el.className = 'as-markdown';
        el.setAttribute('dir', 'auto');
        break;
      }
      case 'code': {
        el = doc.createElement('div');
        el.className = 'as-code';
        const header = doc.createElement('div');
        header.className = 'as-code-header';
        const langEl = doc.createElement('span');
        langEl.className = 'as-code-lang';
        header.appendChild(langEl);
        const copyBtn = doc.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'as-button as-button-quiet as-code-copy';
        copyBtn.setAttribute('aria-label', 'Copy code');
        copyBtn.textContent = 'Copy';
        copyBtn.hidden = true;
        header.appendChild(copyBtn);
        el.appendChild(header);
        const pre = doc.createElement('pre');
        pre.className = 'as-code-pre';
        pre.setAttribute('dir', 'ltr');
        const codeEl = doc.createElement('code');
        codeEl.className = 'as-code-content';
        pre.appendChild(codeEl);
        el.appendChild(pre);
        refs.header = header;
        refs.lang = langEl;
        refs.copyBtn = copyBtn;
        refs.pre = pre;
        refs.code = codeEl;
        break;
      }
      case 'image': {
        el = doc.createElement('figure');
        el.className = 'as-image';
        const frame = doc.createElement('div');
        frame.className = 'as-image-frame';
        el.appendChild(frame);
        // The picture can be a button, and a button holds no other button. So the marks are beside it.
        const picture = doc.createElement('div');
        picture.className = 'as-image-picture';
        frame.appendChild(picture);
        refs.frame = frame;
        refs.picture = picture;
        break;
      }
      case 'icon': {
        el = doc.createElement('span');
        el.className = 'as-icon';
        break;
      }
      case 'media': {
        el = doc.createElement('figure');
        el.className = 'as-media';
        break;
      }
      case 'badge': {
        el = doc.createElement('span');
        el.className = 'as-badge';
        const mark = doc.createElement('span');
        mark.className = 'as-badge-mark';
        mark.setAttribute('aria-hidden', 'true');
        el.appendChild(mark);
        const label = doc.createElement('span');
        label.className = 'as-badge-text';
        el.appendChild(label);
        refs.mark = mark;
        refs.label = label;
        break;
      }
      case 'status': {
        el = doc.createElement('span');
        el.className = 'as-status';
        const mark = doc.createElement('span');
        mark.className = 'as-status-mark';
        mark.setAttribute('aria-hidden', 'true');
        el.appendChild(mark);
        const text = doc.createElement('span');
        text.className = 'as-status-text';
        el.appendChild(text);
        const diag = doc.createElement('span');
        diag.className = 'as-diagnostic-badge';
        diag.setAttribute('data-as-diagnostic', 'unknown_status');
        diag.textContent = 'Unknown';
        diag.hidden = true;
        el.appendChild(diag);
        const attention = doc.createElement('span');
        attention.className = 'as-status-attention';
        attention.hidden = true;
        el.appendChild(attention);
        refs.mark = mark;
        refs.text = text;
        refs.diag = diag;
        refs.attention = attention;
        break;
      }
      case 'avatar': {
        el = doc.createElement('span');
        el.className = 'as-avatar';
        const badge = doc.createElement('span');
        badge.className = 'as-avatar-badge';
        el.appendChild(badge);
        const nameEl = doc.createElement('span');
        nameEl.className = 'as-avatar-name';
        nameEl.setAttribute('dir', 'auto');
        el.appendChild(nameEl);
        const activity = doc.createElement('span');
        activity.className = 'as-avatar-activity';
        activity.hidden = true;
        el.appendChild(activity);
        refs.badge = badge;
        refs.name = nameEl;
        refs.activity = activity;
        break;
      }
      case 'link': {
        el = doc.createElement('span');
        el.className = 'as-link-wrap';
        break;
      }
      case 'progress': {
        el = doc.createElement('div');
        el.className = 'as-progress';
        const track = doc.createElement('div');
        track.className = 'as-progress-track';
        const fill = doc.createElement('div');
        fill.className = 'as-progress-fill';
        track.appendChild(fill);
        const failedFill = doc.createElement('div');
        failedFill.className = 'as-progress-failed';
        track.appendChild(failedFill);
        const limitMarker = doc.createElement('div');
        limitMarker.className = 'as-progress-limit';
        limitMarker.setAttribute('aria-hidden', 'true');
        limitMarker.hidden = true;
        track.appendChild(limitMarker);
        el.appendChild(track);
        const label = doc.createElement('span');
        label.className = 'as-progress-label';
        el.appendChild(label);
        const partsWrap = doc.createElement('div');
        partsWrap.className = 'as-progress-parts';
        partsWrap.hidden = true;
        el.appendChild(partsWrap);
        refs.track = track;
        refs.fill = fill;
        refs.failedFill = failedFill;
        refs.limitMarker = limitMarker;
        refs.label = label;
        refs.partsWrap = partsWrap;
        break;
      }
      case 'sparkline': {
        el = doc.createElement('span');
        el.className = 'as-sparkline';
        const svg = doc.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 100 24');
        svg.setAttribute('width', '100');
        svg.setAttribute('height', '24');
        svg.setAttribute('class', 'as-sparkline-svg');
        svg.setAttribute('aria-hidden', 'true');
        const polyline = doc.createElementNS(SVG_NS, 'polyline');
        polyline.setAttribute('fill', 'none');
        polyline.setAttribute('stroke', 'currentColor');
        polyline.setAttribute('stroke-width', '1.75');
        polyline.setAttribute('stroke-linejoin', 'round');
        polyline.setAttribute('stroke-linecap', 'round');
        svg.appendChild(polyline);
        el.appendChild(svg);
        refs.svg = svg;
        refs.polyline = polyline;
        break;
      }
      case 'table': {
        el = doc.createElement('div');
        el.className = 'as-table-wrap';
        const table = doc.createElement('table');
        table.className = 'as-table';
        table.setAttribute('role', 'grid');
        const thead = doc.createElement('thead');
        thead.appendChild(doc.createElement('tr'));
        const tbody = doc.createElement('tbody');
        table.appendChild(thead);
        table.appendChild(tbody);
        el.appendChild(table);
        refs.table = table;
        refs.thead = thead;
        refs.tbody = tbody;
        break;
      }
      case 'time': {
        el = doc.createElement('time');
        el.className = 'as-time';
        el.setAttribute('dir', 'auto');
        break;
      }
      case 'button': {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'as-button';
        const iconSlot = doc.createElement('span');
        iconSlot.className = 'as-button-icon';
        iconSlot.setAttribute('aria-hidden', 'true');
        iconSlot.hidden = true;
        btn.appendChild(iconSlot);
        const label = doc.createElement('span');
        label.className = 'as-button-label';
        btn.appendChild(label);
        const childrenWrap = doc.createElement('div');
        childrenWrap.className = 'as-button-children';
        childrenWrap.hidden = true;
        btn.appendChild(childrenWrap);
        el = btn;
        refs.iconSlot = iconSlot;
        refs.label = label;
        refs.childrenWrap = childrenWrap;
        break;
      }
      case 'field': {
        el = doc.createElement('div');
        el.className = 'as-field';
        const label = doc.createElement('label');
        label.className = 'as-field-label';
        label.hidden = true;
        el.appendChild(label);
        const inputWrap = doc.createElement('div');
        inputWrap.className = 'as-field-control-wrap';
        el.appendChild(inputWrap);
        const errorEl = doc.createElement('span');
        errorEl.className = 'as-field-error';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;
        el.appendChild(errorEl);
        refs.label = label;
        refs.inputWrap = inputWrap;
        refs.errorEl = errorEl;
        break;
      }
      case 'editable_text': {
        el = doc.createElement('div');
        el.className = 'as-editable-text';

        const header = doc.createElement('div');
        header.className = 'as-editable-text-header';
        const label = doc.createElement('label');
        label.className = 'as-editable-text-label';
        label.hidden = true;
        header.appendChild(label);

        const dirtyEl = doc.createElement('span');
        dirtyEl.className = 'as-editable-text-dirty';
        dirtyEl.setAttribute('aria-live', 'polite');
        dirtyEl.hidden = true;
        dirtyEl.textContent = 'Unsaved';
        header.appendChild(dirtyEl);

        const modeToggle = doc.createElement('div');
        modeToggle.className = 'as-editable-text-modes';
        modeToggle.setAttribute('role', 'group');
        modeToggle.setAttribute('aria-label', 'Editor mode');
        modeToggle.hidden = true;
        const editModeBtn = doc.createElement('button');
        editModeBtn.type = 'button';
        editModeBtn.className = 'as-button as-editable-text-mode-btn';
        editModeBtn.setAttribute('data-as-kind', 'quiet');
        editModeBtn.setAttribute('aria-pressed', 'true');
        editModeBtn.textContent = 'Edit';
        const previewModeBtn = doc.createElement('button');
        previewModeBtn.type = 'button';
        previewModeBtn.className = 'as-button as-editable-text-mode-btn';
        previewModeBtn.setAttribute('data-as-kind', 'quiet');
        previewModeBtn.setAttribute('aria-pressed', 'false');
        previewModeBtn.textContent = 'Preview';
        modeToggle.appendChild(editModeBtn);
        modeToggle.appendChild(previewModeBtn);
        header.appendChild(modeToggle);
        el.appendChild(header);

        const editWrap = doc.createElement('div');
        editWrap.className = 'as-field-control-wrap as-editable-text-control-wrap';
        const textarea = doc.createElement('textarea');
        textarea.className = 'as-field-input as-field-textarea as-editable-text-textarea';
        editWrap.appendChild(textarea);
        el.appendChild(editWrap);

        const previewEl = doc.createElement('div');
        previewEl.className = 'as-markdown as-editable-text-preview';
        previewEl.setAttribute('role', 'region');
        previewEl.setAttribute('aria-label', 'Preview');
        previewEl.hidden = true;
        el.appendChild(previewEl);

        const footerEl = doc.createElement('div');
        footerEl.className = 'as-editable-text-footer';
        const counterEl = doc.createElement('span');
        counterEl.className = 'as-editable-text-counter';
        counterEl.hidden = true;
        footerEl.appendChild(counterEl);
        const actionsEl = doc.createElement('div');
        actionsEl.className = 'as-editable-text-actions';
        const resetBtn = doc.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'as-button as-editable-text-reset';
        resetBtn.setAttribute('data-as-kind', 'quiet');
        resetBtn.hidden = true;
        resetBtn.textContent = 'Reset';
        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'as-button as-editable-text-cancel';
        cancelBtn.setAttribute('data-as-kind', 'normal');
        cancelBtn.hidden = true;
        cancelBtn.textContent = 'Cancel';
        const submitBtn = doc.createElement('button');
        submitBtn.type = 'button';
        submitBtn.className = 'as-button as-editable-text-submit';
        submitBtn.setAttribute('data-as-kind', 'primary');
        submitBtn.hidden = true;
        submitBtn.textContent = 'Save';
        actionsEl.appendChild(resetBtn);
        actionsEl.appendChild(cancelBtn);
        actionsEl.appendChild(submitBtn);
        footerEl.appendChild(actionsEl);
        el.appendChild(footerEl);

        refs.label = label;
        refs.dirtyEl = dirtyEl;
        refs.modeToggle = modeToggle;
        refs.editModeBtn = editModeBtn;
        refs.previewModeBtn = previewModeBtn;
        refs.editWrap = editWrap;
        refs.textarea = textarea;
        refs.previewEl = previewEl;
        refs.footerEl = footerEl;
        refs.counterEl = counterEl;
        refs.resetBtn = resetBtn;
        refs.cancelBtn = cancelBtn;
        refs.submitBtn = submitBtn;
        break;
      }
      case 'toggle': {
        el = doc.createElement('label');
        el.className = 'as-toggle';
        const input = doc.createElement('input');
        input.type = 'checkbox';
        input.className = 'as-toggle-input';
        el.appendChild(input);
        const track = doc.createElement('span');
        track.className = 'as-toggle-track';
        track.setAttribute('aria-hidden', 'true');
        el.appendChild(track);
        const label = doc.createElement('span');
        label.className = 'as-toggle-label';
        el.appendChild(label);
        refs.input = input;
        refs.track = track;
        refs.label = label;
        break;
      }
      case 'select': {
        el = doc.createElement('div');
        el.className = 'as-select';
        break;
      }
      case 'slider': {
        el = doc.createElement('div');
        el.className = 'as-slider';
        const label = doc.createElement('label');
        label.className = 'as-slider-label';
        label.hidden = true;
        el.appendChild(label);
        const input = doc.createElement('input');
        input.type = 'range';
        input.className = 'as-slider-input';
        el.appendChild(input);
        const readout = doc.createElement('span');
        readout.className = 'as-slider-value';
        readout.setAttribute('dir', 'ltr');
        el.appendChild(readout);
        refs.label = label;
        refs.input = input;
        refs.readout = readout;
        break;
      }
      default: {
        el = doc.createElement('div');
        el.className = 'as-group';
        break;
      }
    }
    const rec: NodeRecord = {
      key: node.key,
      type,
      el,
      refs,
      cleanup: [],
      reported: new Map(),
      node,
      place: null,
      on: node.on,
      drawn: null,
      hostValue: undefined,
      isOpen: false,
      selected: [],
      selectionMode: 'none',
      isMovable: false,
      isTouched: false,
      isRefused: false,
      tableSort: null,
      activeRow: null,
      field: null,
      editableText: null,
      overlay: null,
      releaseRange: null,
    };
    records.set(node.key, rec);
    attachBehaviour(rec);
    return rec;
  };

  /** The listeners of a node are on elements that live as long as the node. */
  const attachBehaviour = (rec: NodeRecord) => {
    switch (rec.type) {
      case 'button':
      case 'card':
        attachPress(rec, rec.el);
        break;
      case 'list':
        attachList(rec);
        break;
      case 'tabs':
        attachTabs(rec);
        break;
      case 'disclosure':
        attachDisclosure(rec);
        break;
      case 'overlay':
        rec.overlay = overlays.add(rec.el);
        rec.refs.panel = rec.overlay.panel;
        break;
      case 'code':
        listen(rec, rec.refs.copyBtn as HTMLElement, 'click', () => {
          options.onCopy?.(codeOf(rec.node), rec.key);
        });
        break;
      case 'image':
        attachParts(rec, rec.el, '[data-as-mark-id]', 'mark', (mark, release) => {
          send(rec, 'mark', mark.getAttribute('data-as-mark-id') ?? '', release);
        });
        attachPress(rec, rec.refs.picture as HTMLElement);
        break;
      case 'link':
        attachLink(rec);
        break;
      case 'table':
        attachTable(rec);
        break;
      case 'toggle':
        attachToggle(rec);
        break;
      case 'select':
        attachOptions(rec);
        break;
      case 'slider':
        attachSlider(rec);
        break;
      case 'editable_text':
        attachEditableText(rec);
        break;
    }
  };

  const attachEditableText = (rec: NodeRecord) => {
    const textarea = rec.refs.textarea as HTMLTextAreaElement;
    const editModeBtn = rec.refs.editModeBtn as HTMLButtonElement;
    const previewModeBtn = rec.refs.previewModeBtn as HTMLButtonElement;
    const resetBtn = rec.refs.resetBtn as HTMLButtonElement;
    const cancelBtn = rec.refs.cancelBtn as HTMLButtonElement;
    const submitBtn = rec.refs.submitBtn as HTMLButtonElement;

    const onAccept = (text: string, isStored: boolean) => () => {
      const state = rec.editableText;
      if (!state) return;
      state.known = text;
      if (isStored) {
        state.isBehind = true;
      } else {
        state.baselineText = text;
        state.isEdited = false;
        updateEditableDirty(rec);
      }
    };

    listen(rec, textarea, 'input', () => {
      const state = rec.editableText;
      if (!state) return;
      state.isNewer = false;
      state.isEdited = textarea.value !== state.known;
      state.draftText = textarea.value;
      updateEditableDirty(rec);
      send(rec, 'change', textarea.value, { onAccept: onAccept(textarea.value, true) });
    });
    listen(rec, textarea, 'compositionstart', () => {
      rec.isTouched = true;
    });
    listen(rec, textarea, 'compositionend', () => {
      rec.isTouched = false;
      if (rec.editableText) syncEditableText(rec);
    });
    listen(rec, textarea, 'blur', () => {
      rec.isTouched = false;
    });
    listen(rec, textarea, 'keydown', (ev) => {
      if (isComposing(ev)) return;
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        if (ev.repeat || textarea.disabled || textarea.readOnly || isEditableOverLimit(rec)) return;
        const state = rec.editableText;
        const text = state ? state.draftText : textarea.value;
        send(rec, 'submit', text, { onAccept: onAccept(text, false) });
      }
    });

    const switchMode = (nextMode: 'edit' | 'preview') => {
      const state = rec.editableText;
      if (!state) return;
      const isMarkdown = asRecord(rec.node.props).format === 'markdown';
      if (!isMarkdown || state.mode === nextMode) return;
      state.mode = nextMode;
      state.hasLocalMode = true;
      applyEditableMode(rec, true);
      if (nextMode === 'edit') {
        textarea.focus({ preventScroll: true });
      }
      send(rec, 'modeChange', nextMode);
    };

    listen(rec, editModeBtn, 'click', () => switchMode('edit'));
    listen(rec, previewModeBtn, 'click', () => switchMode('preview'));

    listen(rec, resetBtn, 'pointerdown', (ev) => {
      if (ev.button === 0 && !resetBtn.disabled) guards.begin(rec.key, 'reset');
    });
    listen(rec, resetBtn, 'keydown', (ev) => {
      if (isPressKey(ev) && !ev.repeat && !resetBtn.disabled) guards.begin(rec.key, 'reset');
    });
    listen(rec, resetBtn, 'click', (ev) => {
      const state = rec.editableText;
      if (!state || resetBtn.disabled) return;
      const targetText = state.baselineText;
      textarea.value = targetText;
      state.draftText = targetText;
      state.known = targetText;
      state.isEdited = false;
      state.isNewer = state.isBehind = false;
      updateEditableDirty(rec);
      if (state.mode === 'preview') renderEditablePreview(rec, true);
      send(rec, 'reset', targetText, { ...releaseOf(ev), onAccept: onAccept(targetText, true) });
    });

    listen(rec, cancelBtn, 'pointerdown', (ev) => {
      if (ev.button === 0 && !cancelBtn.disabled) guards.begin(rec.key, 'cancel');
    });
    listen(rec, cancelBtn, 'keydown', (ev) => {
      if (isPressKey(ev) && !ev.repeat && !cancelBtn.disabled) guards.begin(rec.key, 'cancel');
    });
    listen(rec, cancelBtn, 'click', (ev) => {
      if (cancelBtn.disabled) return;
      send(rec, 'cancel', null, releaseOf(ev));
    });

    listen(rec, submitBtn, 'pointerdown', (ev) => {
      if (ev.button === 0 && !submitBtn.disabled) guards.begin(rec.key, 'submit');
    });
    listen(rec, submitBtn, 'keydown', (ev) => {
      if (isPressKey(ev) && !ev.repeat && !submitBtn.disabled) guards.begin(rec.key, 'submit');
    });
    listen(rec, submitBtn, 'click', (ev) => {
      if (submitBtn.disabled || isEditableOverLimit(rec)) return;
      const state = rec.editableText;
      const text = state ? state.draftText : textarea.value;
      send(rec, 'submit', text, { ...releaseOf(ev), onAccept: onAccept(text, false) });
    });
  };

  const destroyRecord = (rec: NodeRecord) => {
    if (rec.overlay) {
      overlays.remove(rec.overlay);
      rec.overlay.panel.remove();
    }
    rec.field?.release();
    rec.releaseRange?.();
    for (const stop of rec.cleanup.splice(0)) stop();
    records.delete(rec.key);
  };

  // -------------------------------------------------------------- draw a node

  /** The fields that every node can have, on the element that shows it. */
  const applyNodeAttrs = (el: HTMLElement, node: Resolved, owner: NodeRecord) => {
    const props = asRecord(node.props);
    setAttrIfChanged(el, 'data-as-density', node.density ?? null);
    setAttrIfChanged(el, 'data-as-write', node.write ?? null);
    setAttrIfChanged(el, 'data-as-first', node.first ? 'true' : null);

    // PlacementV1 props: grow, stick, from, upTo
    const oneOf = (value: unknown, names: readonly string[]) =>
      typeof value === 'string' && names.includes(value) ? value : null;
    const widths = ['narrow', 'medium', 'wide'];
    setAttrIfChanged(el, 'data-as-grow', props.grow === true ? 'true' : null);
    setAttrIfChanged(el, 'data-as-stick', oneOf(props.stick, ['start', 'end']));
    setAttrIfChanged(el, 'data-as-from', oneOf(props.from, widths));
    setAttrIfChanged(el, 'data-as-up-to', oneOf(props.upTo, widths));

    const description = resolveTextFromNode(node, '/description', node.description, 'words', owner);
    setAttrIfChanged(el, 'aria-description', description || null);
    setAttrIfChanged(el, 'data-as-description', description || null);
  };

  const applyCommonNodeAttrs = (rec: NodeRecord, node: Resolved) => {
    const { el } = rec;
    setAttrIfChanged(el, 'data-as-key', node.key);
    setAttrIfChanged(el, 'data-as-type', node.type);
    applyNodeAttrs(el, node, rec);
    if (rec.type !== 'time') setAttrIfChanged(el, 'aria-live', node.announce ? 'polite' : null);

    setAttrIfChanged(el, 'data-as-unknown', node.unknown ? 'true' : null);
    if (node.unknown) {
      emitDiagnostic({ code: 'unknown_primitive', nodeKey: node.key, detail: node.unknown });
    }
  };

  /** A part of the contract that this renderer does not have yet is never silent. */
  const reportUnsupported = (rec: NodeRecord, node: Resolved) => {
    if (node.unknown || node.body) return;
    for (const [eventName, actions] of Object.entries(node.on ?? {})) {
      const isKnown = lookUp(SUPPORTED_EVENTS, rec.type)?.includes(eventName) ?? false;
      if (actions.length > 0 && !isKnown) emitUnsupportedOnce(rec, `${rec.type}.on.${eventName}`);
    }
    if (hasPendingWrite(node) && !node.write) emitUnsupportedOnce(rec, 'node.writes');
    if (node.first) emitUnsupportedOnce(rec, 'node.first');
    if ((node.rows ?? 0) > node.children.length) emitUnsupportedOnce(rec, `${rec.type}.window`);
  };

  const drawChildren = (
    container: Element,
    nodes: readonly Resolved[],
    seenKeys: Set<string>,
    place: NodeRecord['place'] = null,
  ): HTMLElement[] => {
    const els = nodes.map((child) => reconcileNode(child, seenKeys, place).el);
    placeChildren(container, els, getActiveElement());
    return els;
  };

  /** The role that a primitive has by itself. The list or the tabs around it can give it another one. */
  const setOwnRole = (rec: NodeRecord, role: string | null) => {
    if (rec.place === null) setAttrIfChanged(rec.el, 'role', role);
  };

  /**
   * The name of a part that is no control. A screen reader reads a name only together with a role: it
   * reads `img` as its name alone, and `group` as its name and its content.
   */
  const setName = (rec: NodeRecord, name: string, role: 'img' | 'group') => {
    setAttrIfChanged(rec.el, 'aria-label', name || null);
    setOwnRole(rec, name ? role : null);
  };

  const createIcon = (rec: NodeRecord, name: unknown): SVGSVGElement => {
    const { svg, known } = createSvgIcon(doc, name);
    if (!known) {
      emitDiagnostic({ code: 'unknown_icon', nodeKey: rec.key, detail: asString(name) });
    }
    return svg;
  };

  const drawList = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const { el } = rec;
    const role = lookUp(LIST_ROLES, props.role) === undefined ? 'list' : (props.role as string);
    rec.selectionMode = props.selection === 'one' || props.selection === 'many' ? props.selection : 'none';
    rec.hostValue = props.selected;
    rec.selected = readIds(shownValue(rec));
    rec.isMovable = props.movable === true;
    if (typeof props.dragGroup === 'string' && props.dragGroup) emitUnsupportedOnce(rec, 'list.dragGroup');
    if (rec.isMovable) emitUnsupportedOnce(rec, 'list.movable.pointer');

    // A tree inside a row is a part of the outer tree, and its role follows after the draw.
    if (role !== 'tree' || !isTreeList(el)) setOwnRole(rec, LIST_ROLES[role]!);
    setAttrIfChanged(el, 'data-as-list-role', role);
    setAttrIfChanged(el, 'data-as-selection', rec.selectionMode);
    setAttrIfChanged(el, 'data-as-movable', rec.isMovable ? 'true' : null);
    setAttrIfChanged(el, 'aria-label', nameOf(node) || null);
    setAttrIfChanged(el, 'aria-multiselectable', rec.selectionMode === 'many' ? 'true' : null);
    // A plain list with no selection is content. Its rows do not take a press from the row around it.
    const ownsRows = role === 'tree' || role === 'menu' || role === 'options' || isSelectable(rec) || rec.isMovable;
    setAttrIfChanged(el, 'data-as-owns-rows', ownsRows ? 'true' : null);

    const rows = drawChildren(el, node.children, seenKeys, 'row');
    rows.forEach((row, i) => markRow(rec, row, node.children[i]!));
  };

  /** What a row of a list says about itself. */
  const markRow = (list: NodeRecord, row: HTMLElement, node: Resolved) => {
    const role = list.el.getAttribute('data-as-list-role') ?? 'list';
    const id = node.row?.id ?? node.key;
    setAttrIfChanged(row, 'data-as-row-id', id);
    setAttrIfChanged(row, 'data-as-selectable', isSelectable(list) ? 'true' : null);
    const isSelected = list.selectionMode === 'none' ? null : String(list.selected.includes(id));
    setAttrIfChanged(row, 'aria-selected', isSelected);
    // A button in a menu or a tree is the item itself. In a plain list it stays a button.
    const staysButton = hasTag(row, 'button') && (role === 'list' || role === 'feed');
    // An article is no control, so nobody would hear that a press on this card does something.
    const isPressable = role === 'feed' && row.getAttribute('data-as-interactive') === 'true';
    setAttrIfChanged(row, 'role', staysButton ? null : isPressable ? 'button' : ROW_ROLES[role]!);
  };

  const drawTabs = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const items = Array.isArray(props.items) ? props.items.map(asRecord) : [];
    const ids = items.map((item) => asString(item.id));
    const names = uniqueNames(ids);
    const activeId = asString(props.active, ids[0] ?? '');
    const tablist = rec.refs.tablist as HTMLElement;
    setAttrIfChanged(tablist, 'aria-label', nameOf(node) || 'Tabs');

    const known = elementsByName<HTMLButtonElement>(tablist);
    const tabs = items.map((item, i) => {
      const id = ids[i]!;
      const name = names[i]!;
      const label = resolveTextFromNode(node, `/props/items/${i}/label`, item.label) || id;
      const isActive = names.indexOf(activeId) === i;
      let tab = known.get(name);
      if (!tab) {
        tab = doc.createElement('button');
        tab.type = 'button';
        tab.className = 'as-tab';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('data-as-tab-id', id);
        tab.setAttribute('data-as-name', name);
      }
      setAttrIfChanged(tab, 'id', makeScopedId('tab', node.key, name));
      setAttrIfChanged(tab, 'aria-controls', makeScopedId('panel', node.key, name));
      setAttrIfChanged(tab, 'aria-selected', String(isActive));
      setAttrIfChanged(tab, 'tabindex', isActive ? '0' : '-1');
      const { count } = item;
      setTextIfChanged(
        tab,
        typeof count === 'number' ? `${isolateText(label, readPageDirection())} (${count})` : label,
      );
      return tab;
    });
    if (tabs.length > 0 && !names.includes(activeId)) setAttrIfChanged(tabs[0]!, 'tabindex', '0');
    placeChildren(tablist, tabs, getActiveElement());

    // One child for each item. A child can also name its item, and then the order does not matter.
    const panels = drawChildren(rec.refs.panels as Element, node.children, seenKeys, 'panel');
    panels.forEach((panel, i) => {
      const child = node.children[i]!;
      const named = ids.findIndex((id) => id === child.key || id === child.row?.id);
      const index = named === -1 ? i : named;
      const name = names[index] ?? child.key;
      setAttrIfChanged(panel, 'role', 'tabpanel');
      setAttrIfChanged(panel, 'id', makeScopedId('panel', node.key, name));
      setAttrIfChanged(panel, 'aria-labelledby', index < tabs.length ? makeScopedId('tab', node.key, name) : null);
      panel.hidden = index < tabs.length ? name !== activeId : i !== 0;
    });
  };

  const drawDisclosure = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const summary = rec.refs.summary as HTMLElement;
    const content = rec.refs.content as HTMLElement;
    const canExpand = props.expandable !== false;
    const name = nameOf(node);
    setAttrIfChanged(summary, 'role', canExpand ? 'button' : name ? 'group' : null);
    setAttrIfChanged(summary, 'data-as-interactive', canExpand ? 'true' : null);
    setAttrIfChanged(summary, 'tabindex', canExpand ? '0' : null);
    setAttrIfChanged(summary, 'aria-label', name || null);
    drawChildren(summary, node.children.slice(0, 1), seenKeys);
    drawChildren(content, node.children.slice(1), seenKeys);
    // The person can open it before the host knows. So only a new value of the host changes it.
    const isOpen = props.open === true;
    if (rec.hostValue !== isOpen) {
      rec.hostValue = isOpen;
      rec.isOpen = shownValue(rec) === true;
    }
    showDisclosure(rec);
  };

  const drawOverlay = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const overlay = rec.overlay!;
    const { panel } = overlay;
    const kind = asString(props.kind, 'popover');
    overlay.kind = kind;
    overlay.open = props.open === true;
    setAttrIfChanged(rec.el, 'data-as-overlay-kind', kind);
    setAttrIfChanged(panel, 'data-as-overlay-kind', kind);
    setAttrIfChanged(panel, 'data-as-size', asString(props.size, 'normal'));
    const role = lookUp({ dialog: 'dialog', menu: 'menu', hint: 'tooltip' }, kind) ?? 'region';
    setAttrIfChanged(panel, 'id', makeScopedId('overlay', node.key));
    setAttrIfChanged(panel, 'role', role);
    setAttrIfChanged(panel, 'aria-modal', kind === 'dialog' ? 'true' : null);
    setAttrIfChanged(panel, 'tabindex', kind === 'hint' ? null : '-1');
    setAttrIfChanged(panel, 'aria-label', nameOf(node) || kind);
    drawChildren(rec.refs.anchor as Element, node.children.slice(0, 1), seenKeys);
    drawChildren(panel, node.children.slice(1), seenKeys);
  };

  // -------------------------------------------------------------- tables

  const drawTable = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const columns = Array.isArray(props.columns) ? props.columns.map(asRecord) : [];
    const rows = Array.isArray(props.rows) ? props.rows.map(asRecord) : [];
    const columnIds = columns.map((column) => asString(column.id));
    const columnNames = uniqueNames(columnIds);
    const sort = props.sort ? asRecord(props.sort) : null;
    const sortColumn = sort ? asString(sort.column) : '';
    rec.tableSort = sortColumn
      ? { column: sortColumn, direction: sort?.direction === 'down' ? 'down' : 'up' }
      : null;
    const table = rec.refs.table as HTMLElement;
    const tbody = rec.refs.tbody as HTMLElement;
    setAttrIfChanged(table, 'aria-label', nameOf(node) || 'Data table');

    const headRow = (rec.refs.thead as HTMLElement).firstElementChild!;
    const knownHeads = elementsByName<HTMLElement>(headRow);
    const heads = columns.map((column, i) => {
      const id = columnIds[i]!;
      const isSortable = column.sortable === true;
      const head = knownHeads.get(columnNames[i]!) ?? createCell('th', columnNames[i]!, id);
      setAttrIfChanged(head, 'scope', 'col');
      setAttrIfChanged(head, 'class', isSortable ? 'as-table-sortable' : null);
      setAttrIfChanged(head, 'data-as-align', column.align === 'end' ? 'end' : null);
      setAttrIfChanged(head, 'data-as-sortable', isSortable ? 'true' : null);
      setAttrIfChanged(head, 'data-as-interactive', isSortable ? 'true' : null);
      setAttrIfChanged(head, 'tabindex', isSortable ? '0' : '-1');
      const direction = rec.tableSort?.column === id ? rec.tableSort.direction : null;
      const sorted = direction === null ? 'none' : direction === 'down' ? 'descending' : 'ascending';
      setAttrIfChanged(head, 'aria-sort', isSortable ? sorted : null);
      setTextIfChanged(head, resolveTextFromNode(node, `/props/columns/${i}/label`, column.label) || id);
      return head;
    });
    placeChildren(headRow, heads, getActiveElement());

    // Two ways to fill the table: `rows` with plain values, or children with any primitive.
    const knownRows = elementsByName<HTMLTableRowElement>(tbody);
    const rowElement = (name: string, id: string): HTMLTableRowElement => {
      const row = knownRows.get(name) ?? doc.createElement('tr');
      setAttrIfChanged(row, 'data-as-name', name);
      setAttrIfChanged(row, 'data-as-row-id', id);
      return row;
    };
    /** What the node of a row says about the full row. */
    const applyRowNode = (row: HTMLElement, rowNode: Resolved) => {
      const { tone } = asRecord(rowNode.props);
      applyNodeAttrs(row, rowNode, rec);
      setAttrIfChanged(row, 'aria-live', rowNode.announce ? 'polite' : null);
      setAttrIfChanged(row, 'aria-label', nameOf(rowNode, rec) || null);
      setAttrIfChanged(row, 'data-as-tone', tone ? normalizeTone(tone) : null);
    };
    const isPressable = hasAction(rec, 'press');
    const drawCells = (row: HTMLElement, count: number, fill: (cell: HTMLElement, i: number) => void) => {
      const known = elementsByName<HTMLElement>(row);
      const cells = Array.from({ length: count }, (_, i) => {
        const name = columnNames[i] ?? `\u0000${i}`;
        // The first column names the row, also after the columns changed their order.
        const tag = i === 0 ? 'th' : 'td';
        const old = known.get(name);
        const cell = old && hasTag(old, tag) ? old : createCell(tag, name, columnIds[i] ?? String(i));
        if (old && old !== cell) moveCell(old, cell);
        setAttrIfChanged(cell, 'scope', i === 0 ? 'row' : null);
        setAttrIfChanged(cell, 'data-as-table-cell', 'true');
        setAttrIfChanged(cell, 'data-as-interactive', isPressable ? 'true' : null);
        setAttrIfChanged(cell, 'data-as-align', columns[i]?.align === 'end' ? 'end' : null);
        fill(cell, i);
        return cell;
      });
      placeChildren(row, cells, getActiveElement());
    };

    let bodyRows: HTMLTableRowElement[];
    if (rows.length > 0 || node.children.length === 0) {
      const ids = rows.map((row) => asString(row.id));
      const names = uniqueNames(ids);
      bodyRows = rows.map((data, at) => {
        const row = rowElement(names[at]!, ids[at]!);
        applyRowNode(row, { ...PLAIN_ROW, props: { tone: data.tone as Json } });
        const cells = asRecord(data.cells);
        drawCells(row, columns.length, (cell, i) => {
          const id = columnIds[i]!;
          const path = `/props/rows/${at}/cells/${pointerPart(id)}`;
          setAttrIfChanged(cell, 'dir', 'auto');
          if (cell.firstElementChild) clearChildren(cell); // An earlier draw put a child here.
          setTextIfChanged(cell, resolveTextFromNode(node, path, Object.hasOwn(cells, id) ? cells[id] : undefined));
        });
        return row;
      });
    } else {
      bodyRows = node.children.map((child) => {
        const row = rowElement(child.key, child.row?.id ?? child.key);
        // A row with no children is its own cell. Only the widths that hide it are for the full row.
        const isCell = child.children.length === 0;
        const { from = null, upTo = null } = child.props;
        applyRowNode(row, isCell ? { ...PLAIN_ROW, props: { from, upTo } } : child);
        const cells = isCell ? [child] : child.children;
        drawCells(row, cells.length, (cell, i) => {
          setAttrIfChanged(cell, 'dir', null); // The child has its own direction.
          drawChildren(cell, [cells[i]!], seenKeys);
        });
        if (child.on && !isCell) emitUnsupportedOnce(rec, 'table.row.on');
        return row;
      });
    }
    placeChildren(tbody, bodyRows, getActiveElement());

    // The Tab key reaches one cell of a table with cells to press, and the arrow keys the others.
    const cells = bodyRows.flatMap((row) => Array.from(row.children));
    const isStop = (cell: Element) => cell.getAttribute('tabindex') === '0';
    const stop = isPressable ? (cells.find(isStop) ?? cells[0]) : null;
    for (const cell of cells) setAttrIfChanged(cell, 'tabindex', cell === stop ? '0' : '-1');
  };

  const createCell = (tag: 'th' | 'td', name: string, columnId: string): HTMLElement => {
    const cell = doc.createElement(tag);
    cell.setAttribute('data-as-name', name);
    cell.setAttribute('data-as-col-id', columnId);
    return cell;
  };

  /** A cell that becomes the first one needs another element. Its content moves and keeps the focus. */
  const moveCell = (from: HTMLElement, to: HTMLElement) => {
    const active = getActiveElement();
    const hasFocus = active !== null && from.contains(active);
    from.replaceWith(to);
    for (const child of Array.from(from.childNodes)) to.appendChild(child);
    if (hasFocus) {
      if (active === from) to.setAttribute('tabindex', '0');
      ((active === from ? to : active) as HTMLElement).focus();
    }
  };

  // -------------------------------------------------------------- pictures, video and sound

  const showBlocked = (rec: NodeRecord, container: Element, text: string, asset: unknown): void => {
    const signature = `blocked:${asString(asset)}:${text}`;
    if (rec.drawn === signature) return;
    rec.drawn = signature;
    clearChildren(container);
    const fallback = doc.createElement('div');
    fallback.className = 'as-media-blocked';
    fallback.textContent = text;
    container.appendChild(fallback);
    emitDiagnostic({ code: 'blocked_image', nodeKey: rec.key, detail: asString(asset) });
  };

  /** Put `el` on a part of the picture. False when this renderer cannot draw the shape. */
  const placeOnPicture = (el: HTMLElement, shape: Record<string, unknown>): boolean => {
    const percent = (value: unknown, fallback: number) => `${clamp01(asNumber(value, fallback)) * 100}%`;
    const isBox = shape.kind === 'box';
    if (!isBox && shape.kind !== 'point') return false;
    el.style.left = percent(shape.x, 0);
    el.style.top = percent(shape.y, 0);
    el.style.width = isBox ? percent(shape.w, 1) : '';
    el.style.height = isBox ? percent(shape.h, 1) : '';
    return true;
  };

  const drawImage = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const frame = rec.refs.frame as HTMLElement;
    const picture = rec.refs.picture as HTMLElement;
    const name = nameOf(node);
    const alt = resolveTextFromNode(node, '/props/alt', props.alt) || name || 'Image';
    const spoken = name || alt;
    const url = resolveSafeMediaUrl(props.asset, options.imagePolicy);
    const region = props.region ? asRecord(props.region) : null;
    const hasRatio = asNumber(props.ratio) > 0;
    frame.style.aspectRatio = hasRatio ? String(props.ratio) : '';
    setAttrIfChanged(frame, 'data-as-ratio', hasRatio ? 'true' : null);
    setAttrIfChanged(frame, 'data-as-region', region ? 'true' : null);
    const isPressable = hasAction(rec, 'press');
    setAttrIfChanged(picture, 'data-as-interactive', isPressable ? 'true' : null);
    setAttrIfChanged(picture, 'role', isPressable ? 'button' : null);
    setAttrIfChanged(picture, 'aria-label', isPressable ? spoken : null);
    setAttrIfChanged(picture, 'tabindex', isPressable ? '0' : null);

    if (!url) {
      delete rec.refs.img;
      placeChildren(frame, [picture], getActiveElement());
      showBlocked(rec, picture, `Image blocked: ${isolateText(alt, 'ltr')}`, props.asset);
      const fallback = picture.firstElementChild!;
      setAttrIfChanged(fallback, 'role', 'img');
      setAttrIfChanged(fallback, 'aria-label', spoken);
      return;
    }
    rec.drawn = url;
    const img = (rec.refs.img as HTMLImageElement | undefined) ?? doc.createElement('img');
    rec.refs.img = img;
    setAttrIfChanged(img, 'class', 'as-image-el');
    setAttrIfChanged(img, 'loading', 'lazy');
    setAttrIfChanged(img, 'referrerpolicy', 'no-referrer');
    setAttrIfChanged(img, 'src', url);
    setAttrIfChanged(img, 'alt', spoken);
    setAttrIfChanged(img, 'data-as-fit', asString(props.fit, 'contain'));

    placeChildren(picture, [img], null);

    const parts: Node[] = [picture];
    img.style.objectPosition = '';
    if (region) {
      const regionEl = (rec.refs.region as HTMLElement | undefined) ?? doc.createElement('div');
      rec.refs.region = regionEl;
      regionEl.className = 'as-image-region';
      setAttrIfChanged(regionEl, 'aria-hidden', 'true');
      setAttrIfChanged(regionEl, 'data-as-region-kind', asString(region.kind));
      if (placeOnPicture(regionEl, region)) {
        const middle = (at: unknown, size: unknown) =>
          `${(clamp01(asNumber(at)) + (region.kind === 'box' ? clamp01(asNumber(size, 1)) / 2 : 0)) * 100}%`;
        img.style.objectPosition = `${middle(region.x, region.w)} ${middle(region.y, region.h)}`;
        parts.push(regionEl);
      } else {
        emitUnsupportedOnce(rec, `image.region.${asString(region.kind)}`);
      }
    }
    const marks = Array.isArray(props.marks) ? props.marks.map(asRecord) : [];
    if (marks.length > 0) {
      const layer = (rec.refs.marks as HTMLElement | undefined) ?? doc.createElement('div');
      rec.refs.marks = layer;
      layer.className = 'as-image-marks';
      parts.push(layer);
      drawMarks(rec, node, layer, marks);
    }
    placeChildren(frame, parts, getActiveElement());
  };

  const drawMarks = (rec: NodeRecord, node: Resolved, layer: HTMLElement, marks: Record<string, unknown>[]) => {
    const known = elementsByName<HTMLButtonElement>(layer);
    const names = uniqueNames(marks.map((mark) => asString(mark.id)));
    const buttons = marks.map((mark, i) => {
      const id = asString(mark.id);
      const label = resolveTextFromNode(node, `/props/marks/${i}/label`, mark.label) || id;
      let button = known.get(names[i]!);
      if (!button) {
        button = doc.createElement('button');
        button.type = 'button';
        button.className = 'as-image-mark';
        button.setAttribute('data-as-mark-id', id);
        button.setAttribute('data-as-name', names[i]!);
      }
      setAttrIfChanged(button, 'data-as-mark-state', mark.state === 'dashed' ? 'dashed' : 'normal');
      setAttrIfChanged(button, 'data-as-selected', mark.selected === true ? 'true' : null);
      setAttrIfChanged(button, 'aria-pressed', mark.selected === true ? 'true' : null);
      setAttrIfChanged(button, 'aria-label', label);
      setAttrIfChanged(button, 'title', label);
      setTextIfChanged(button, label);

      const place = asRecord(mark.place);
      const shape = place.kind === 'region' ? asRecord(place.shape) : {};
      const isPlaced = placeOnPicture(button, shape);
      setAttrIfChanged(button, 'data-as-place-kind', isPlaced ? `region:${asString(shape.kind)}` : null);
      // The label of a pin goes to the side of the picture that has more space.
      const isPin = isPlaced && shape.kind === 'point';
      setAttrIfChanged(button, 'data-as-to-left', isPin && asNumber(shape.x) > 0.5 ? 'true' : null);
      setAttrIfChanged(button, 'data-as-to-top', isPin && asNumber(shape.y) > 0.5 ? 'true' : null);
      if (!isPlaced) {
        button.style.cssText = '';
        if (place.kind === 'region') {
          emitUnsupportedOnce(rec, `image.mark.place.shape.${asString(shape.kind)}`);
        } else if (place.kind !== undefined && place.kind !== 'whole') {
          emitUnsupportedOnce(rec, `image.mark.place.${asString(place.kind)}`);
        }
      }
      return button;
    });
    placeChildren(layer, buttons, getActiveElement());
  };

  const drawMedia = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { el } = rec;
    const kind = props.kind === 'audio' ? 'audio' : 'video';
    const url = resolveSafeMediaUrl(props.asset, options.imagePolicy);
    const name = nameOf(node);
    const label = name || (kind === 'audio' ? 'Audio' : 'Video');
    if (!url) {
      rec.releaseRange?.();
      rec.releaseRange = null;
      delete rec.refs.media;
      showBlocked(rec, el, `Media blocked: ${isolateText(label, 'ltr')}`, props.asset);
      return;
    }
    let media = rec.refs.media as HTMLMediaElement | undefined;
    if (!media || !hasTag(media, kind)) {
      media = doc.createElement(kind);
      media.className = 'as-media-el';
      media.setAttribute('controls', '');
      rec.refs.media = media;
      placeChildren(el, [media], null);
    }
    setAttrIfChanged(media, 'src', url);
    setAttrIfChanged(media, 'aria-label', label);
    setAttrIfChanged(media, 'poster', kind === 'video' ? readAsset(rec, 'poster', props.poster) : null);
    drawCaptions(media, readAsset(rec, 'captions', props.captions));

    const range = asRecord(props.range);
    const start = props.range ? Math.max(0, asNumber(range.start) / 1000) : null;
    const end = start !== null && asNumber(range.end, -1) >= 0 ? Math.max(start, asNumber(range.end) / 1000) : null;
    setAttrIfChanged(media, 'data-as-range-start', start === null ? null : asString(range.start));
    setAttrIfChanged(media, 'data-as-range-end', end === null ? null : asString(range.end));
    // Only a new range or a new file starts the part again. A new caption does not.
    const signature = JSON.stringify([kind, url, start, end]);
    if (rec.drawn === signature) return;
    rec.drawn = signature;
    rec.releaseRange?.();
    rec.releaseRange = start === null ? null : playRange(media, start, end);
  };

  const drawCaptions = (media: HTMLMediaElement, url: string | null) => {
    const track = media.querySelector('track');
    if (!url) {
      track?.remove();
    } else if (track) {
      setAttrIfChanged(track, 'src', url);
    } else {
      const captions = doc.createElement('track');
      captions.setAttribute('kind', 'captions');
      captions.setAttribute('src', url);
      media.appendChild(captions);
    }
  };

  /** A player stops at a frame, so it can stand a little before the end of the part. In seconds. */
  const FRAME_SLACK = 0.05;

  /** Play one part of the file, from `start` to `end` in seconds. */
  const playRange = (media: HTMLMediaElement, start: number, end: number | null): (() => void) => {
    /** The part reached its end, and the player stands there now. */
    let isAtEnd = false;
    const goTo = (time: number) => {
      try {
        media.currentTime = time;
      } catch {
        // Some environments cannot seek before the metadata is there. `loadedmetadata` does it then.
      }
    };
    const onLoaded = () => {
      if (media.currentTime < start) goTo(start);
    };
    const onTimeUpdate = () => {
      const { currentTime } = media;
      if (end === null || currentTime < end) {
        // The person went back into the part. From a place before it, "play" goes to its start.
        if (currentTime >= start && (end === null || currentTime < end - FRAME_SLACK)) isAtEnd = false;
        return;
      }
      // A seek sends `timeupdate` too, and the player stops at the frame beside `end`. So one stop
      // is enough: a seek for each event would never come to rest.
      if (isAtEnd) return;
      isAtEnd = true;
      media.pause();
      if (currentTime > end) goTo(end);
    };
    // The file can end before the part does. "Play" then starts the whole file again.
    const onEnded = () => {
      isAtEnd = true;
    };
    const onPlay = () => {
      if (isAtEnd) {
        isAtEnd = false;
        goTo(start); // Play again plays the part again.
      }
    };
    goTo(start);
    media.addEventListener('loadedmetadata', onLoaded);
    media.addEventListener('timeupdate', onTimeUpdate);
    media.addEventListener('ended', onEnded);
    media.addEventListener('play', onPlay);
    return () => {
      media.removeEventListener('loadedmetadata', onLoaded);
      media.removeEventListener('timeupdate', onTimeUpdate);
      media.removeEventListener('ended', onEnded);
      media.removeEventListener('play', onPlay);
    };
  };

  // -------------------------------------------------------------- words, marks and numbers

  const codeOf = (node: Resolved): string =>
    resolveTextFromNode(node, '/props/text', asRecord(node.props).text, 'exact');

  const drawCode = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const text = codeOf(node);
    const language = asString(props.language);
    setName(rec, nameOf(node), 'group');
    const langEl = rec.refs.lang as HTMLElement;
    const copyButton = rec.refs.copyBtn as HTMLButtonElement;
    const pre = rec.refs.pre as HTMLElement;
    const code = rec.refs.code as HTMLElement;
    setTextIfChanged(langEl, language);
    langEl.hidden = !language;
    // The shell copies. Without it, the button would do nothing.
    const canCopy = props.copyable === true && options.onCopy !== undefined;
    copyButton.hidden = !canCopy;
    if (props.copyable === true && !canCopy) emitUnsupportedOnce(rec, 'code.copyable');
    if (props.ansi === true) emitUnsupportedOnce(rec, 'code.ansi');
    setAttrIfChanged(pre, 'data-as-wrap', typeof props.wrap === 'boolean' ? String(props.wrap) : null);
    const lines = asNumber(props.lines);
    setAttrIfChanged(pre, 'data-as-lines', lines > 0 ? String(lines) : null);
    if (lines > 0) pre.style.setProperty('--as-code-lines', String(lines));
    else pre.style.removeProperty('--as-code-lines');
    setAttrIfChanged(code, 'data-language', language || null);
    const drawn = `${language}\u0000${text}`;
    if (rec.drawn === drawn) return;
    const wasDiff = typeof rec.drawn === 'string' && rec.drawn.startsWith('diff\u0000');
    rec.drawn = drawn;
    if (language === 'diff') {
      if (!wasDiff) clearChildren(code);
      renderDiff(doc, code, text);
    } else {
      if (wasDiff) clearChildren(code);
      setTextIfChanged(code, revealBidiControls(text));
    }
  };

  const drawStatusMark = (mark: HTMLElement, meta: ResolvedStatusMeta) => {
    setAttrIfChanged(mark, 'data-as-tone', meta.tone);
    if (mark.getAttribute('data-as-shape') === meta.shape) return;
    mark.setAttribute('data-as-shape', meta.shape);
    clearChildren(mark);
    mark.appendChild(createStatusMarkSvg(doc, meta.shape));
  };

  /** A small mark and its word beside the main one, for example "Needs input". Null hides it. */
  const drawExtraStatus = (container: HTMLElement, meta: ResolvedStatusMeta | null) => {
    container.hidden = meta === null;
    if (!meta) return;
    let mark = container.firstElementChild as HTMLElement | null;
    if (!mark) {
      mark = doc.createElement('span');
      mark.className = 'as-status-mark';
      mark.setAttribute('aria-hidden', 'true');
      container.append(mark, doc.createElement('span'));
    }
    setAttrIfChanged(container, 'data-as-tone', meta.tone);
    drawStatusMark(mark, meta);
    setTextIfChanged(container.lastElementChild!, meta.label);
  };

  const readStatus = (rec: NodeRecord, kind: unknown, value: unknown, text?: string, tone?: unknown) => {
    const meta = resolveStatusMeta(kind, value, text, tone);
    if (meta.unknown) {
      emitDiagnostic({ code: 'unknown_status', nodeKey: rec.key, detail: asString(value) });
    }
    return meta;
  };

  const drawStatus = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { el } = rec;
    const value = resolveTextFromNode(node, '/props/value', props.value, 'exact');
    const text = resolveTextFromNode(node, '/props/text', props.text);
    const meta = readStatus(rec, props.kind, value, text, props.tone);
    // `none` is the normal state, so it needs no mark.
    const needs = props.attention && props.attention !== 'none' ? props.attention : null;
    const attention = needs === null ? null : readStatus(rec, 'attention', needs);
    // The name goes before the state, so a person hears both.
    const name = nameOf(node);
    const label = attention ? `${meta.label}, ${attention.label}` : meta.label;
    const isHidden = props.label === false;
    setOwnRole(rec, node.announce ? 'status' : name || isHidden ? 'img' : null);
    setAttrIfChanged(el, 'aria-label', name ? `${name}, ${label}` : label);
    setAttrIfChanged(el, 'data-as-tone', meta.tone);
    setAttrIfChanged(el, 'data-as-status-value', value);
    setAttrIfChanged(el, 'data-as-status-attention', needs === null ? null : asString(needs));
    setAttrIfChanged(el, 'data-as-status-unknown', meta.unknown ? 'true' : null);
    drawStatusMark(rec.refs.mark as HTMLElement, meta);
    const textEl = rec.refs.text as HTMLElement;
    textEl.hidden = isHidden;
    setTextIfChanged(textEl, meta.label);
    drawExtraStatus(rec.refs.attention as HTMLElement, attention);
    (rec.refs.diag as HTMLElement).hidden = !meta.unknown;
  };

  const drawAvatar = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { el } = rec;
    const actor = asRecord(props.actor);
    const kind = asString(actor.kind, 'human');
    const name = resolveTextFromNode(node, '/props/actor/name', actor.name) || 'Unknown';
    const activity = props.activity ? readActivity(rec, props.activity) : null;
    if (actor.onBehalfOf) emitUnsupportedOnce(rec, 'avatar.actor.onBehalfOf');
    setAttrIfChanged(el, 'data-as-actor-kind', kind);
    const spoken = nameOf(node) || `${name} (${kind})`;
    setName(rec, activity ? `${spoken}, ${activity.label}` : spoken, 'img');
    setTextIfChanged(rec.refs.name as Element, name);
    drawExtraStatus(rec.refs.activity as HTMLElement, activity);

    const badge = rec.refs.badge as HTMLElement;
    const url = readAsset(rec, 'avatar', actor.avatar);
    const initial = (Array.from(name.trim())[0] ?? '?').toUpperCase();
    const drawn = url ? `url:${url}` : `text:${initial}`;
    if (rec.drawn === drawn) return;
    rec.drawn = drawn;
    if (!url) {
      badge.textContent = initial;
      return;
    }
    clearChildren(badge);
    const img = doc.createElement('img');
    img.className = 'as-avatar-img';
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.alt = '';
    img.src = url;
    badge.appendChild(img);
  };

  /** The activity of an agent has more words than the presence of a person. */
  const readActivity = (rec: NodeRecord, value: unknown): ResolvedStatusMeta => {
    const meta = resolveStatusMeta('activity', value);
    return meta.unknown ? readStatus(rec, 'presence', value) : meta;
  };

  const drawLink = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, href: string | null) => {
    const { el } = rec;
    const label =
      resolveTextFromNode(node, '/props/label', props.label, 'marks') ||
      revealBidiControls(asString(props.href));
    const name = nameOf(node);
    setAttrIfChanged(el, 'data-as-link-blocked', href ? null : 'true');
    const tag = href ? 'a' : 'span';
    const old = el.firstElementChild;
    const link = old && hasTag(old, tag) ? (old as HTMLElement) : doc.createElement(tag);
    setTextIfChanged(link, label);
    setAttrIfChanged(link, 'aria-label', name || null);
    setAttrIfChanged(link, 'role', name && !href ? 'img' : null);
    if (href) {
      link.className = 'as-link';
      setAttrIfChanged(link, 'rel', 'noopener noreferrer');
      setAttrIfChanged(link, 'href', href);
      rec.refs.anchor = link;
    } else {
      link.className = 'as-link-blocked';
      delete rec.refs.anchor;
      if (props.href !== undefined && props.href !== null) {
        emitDiagnostic({ code: 'unsafe_url', nodeKey: rec.key, detail: asString(props.href) });
      }
    }
    if (link !== old) placeChildren(el, [link], null);
  };

  const drawProgress = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { el } = rec;
    const done = asNumber(props.done);
    const failed = asNumber(props.failed);
    const hasTotal = typeof props.total === 'number' && Number.isFinite(props.total);
    const total = Math.max(asNumber(props.total) > 0 ? asNumber(props.total) : done + failed, 0) || 1;
    const unit = resolveTextFromNode(node, '/props/unit', props.unit);
    const withUnit = (text: string) => (unit ? `${text} ${isolateText(unit, 'ltr')}` : text);
    const share = (value: number) => clamp01(value / total) * 100;
    const counts = withUnit(hasTotal ? `${done} of ${asString(props.total)}` : `${done}`);
    const label = failed > 0 ? `${counts}, ${failed} failed` : counts;

    setOwnRole(rec, 'progressbar');
    setAttrIfChanged(el, 'aria-valuemin', '0');
    setAttrIfChanged(el, 'aria-valuemax', String(total));
    setAttrIfChanged(el, 'aria-valuenow', String(Math.min(done, total)));
    setAttrIfChanged(el, 'aria-valuetext', label);
    const changedAt = asString(props.changedAt);
    setAttrIfChanged(el, 'title', changedAt ? `Changed ${formatMoment(changedAt, readLanguage())}` : null);
    setAttrIfChanged(el, 'aria-label', nameOf(node) || label);
    (rec.refs.fill as HTMLElement).style.width = `${share(done)}%`;
    (rec.refs.failedFill as HTMLElement).style.width = `${Math.min(100 - share(done), share(failed))}%`;

    const limitMark = rec.refs.limitMarker as HTMLElement;
    const hasLimit = typeof props.limit === 'number' && Number.isFinite(props.limit);
    setAttrIfChanged(el, 'data-as-limit', hasLimit ? String(props.limit) : null);
    limitMark.hidden = !hasLimit;
    limitMark.style.left = hasLimit ? `${share(asNumber(props.limit))}%` : '';

    const parts = Array.isArray(props.parts) ? props.parts.map(asRecord) : [];
    const partsWrap = rec.refs.partsWrap as HTMLElement;
    const known = elementsByName<HTMLElement>(partsWrap);
    const names = uniqueNames(parts.map((part, i) => asString(part.id, String(i))));
    const chips = parts.map((part, i) => {
      const id = asString(part.id, String(i));
      const chip = known.get(names[i]!) ?? doc.createElement('span');
      setAttrIfChanged(chip, 'class', 'as-progress-part');
      setAttrIfChanged(chip, 'data-as-part-id', id);
      setAttrIfChanged(chip, 'data-as-name', names[i]!);
      const partLabel = resolveTextFromNode(node, `/props/parts/${i}/label`, part.label) || id;
      const amount = withUnit(String(asNumber(part.value)));
      setTextIfChanged(chip, `${isolateText(partLabel, readPageDirection())}: ${amount}`);
      return chip;
    });
    setAttrIfChanged(el, 'data-as-parts', parts.length > 0 ? String(parts.length) : null);
    partsWrap.hidden = parts.length === 0;
    placeChildren(partsWrap, chips, null);
    setTextIfChanged(rec.refs.label as Element, label);
  };

  const drawSparkline = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const values = Array.isArray(props.values)
      ? props.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      : [];
    const unit = resolveTextFromNode(node, '/props/unit', props.unit);
    const latest = `${values.length} points, latest ${values[values.length - 1]}`;
    const summary = values.length === 0 ? 'No data' : unit ? `${latest} ${unit}` : latest;
    setOwnRole(rec, 'img');
    setAttrIfChanged(rec.el, 'data-as-tone', normalizeTone(props.tone));
    setAttrIfChanged(rec.el, 'aria-label', nameOf(node) || summary);
    setAttrIfChanged(rec.refs.polyline as Element, 'points', sparklinePoints(values));
  };

  // -------------------------------------------------------------- time

  const drawTime = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    setOwnRole(rec, nameOf(node) ? 'img' : null);
    // `runClocks` writes the text of all the times at the end of the draw.
    const moment = [props.at, props.since, props.until].find((v) => typeof v === 'string' && v !== '');
    setAttrIfChanged(rec.el, 'datetime', typeof moment === 'string' ? moment : null);
  };

  /** The language of the page around the surface. */
  const readLanguage = (): string | undefined =>
    root.closest('[lang]')?.getAttribute('lang') || doc.documentElement?.lang || undefined;

  /** Show the time and tell how long the text stays right, in milliseconds. */
  const showTime = (rec: NodeRecord, now: number): number => {
    const props = asRecord(rec.node.props);
    const language = readLanguage();
    let text = '';
    let wait = Infinity;
    let title: string | null = null;
    if (typeof props.at === 'string' && props.at) {
      const moment = parseMoment(props.at);
      text = formatMoment(props.at, language);
      if (moment && (props.style === 'relative' || props.style === 'both')) {
        const relative = formatRelative(moment, now, language);
        title = props.style === 'relative' ? text : null;
        text = props.style === 'relative' ? relative : `${text} (${relative})`;
        wait = Math.abs(moment.time - now) < 60_000 ? 1_000 : 30_000;
      }
    } else if (typeof props.ms === 'number') {
      text = formatDuration(props.ms);
    } else {
      const isSince = typeof props.since === 'string' && props.since !== '';
      const source = asString(isSince ? props.since : props.until);
      const moment = parseMoment(source);
      if (!moment) {
        text = source;
      } else {
        const distance = Math.max(0, isSince ? now - moment.time : moment.time - now);
        text = formatDuration(distance);
        title = formatMoment(source, language);
        // From one hour on, the text has no seconds.
        if (isSince || distance > 0) wait = distance < 3_600_000 ? 1_000 : 30_000;
      }
    }
    const name = nameOf(rec.node);
    setTextIfChanged(rec.el, text);
    setAttrIfChanged(rec.el, 'aria-label', name ? `${name}, ${text}` : null);
    setAttrIfChanged(rec.el, 'title', title);
    // A screen reader must not read a clock that runs each second, also in a part that it announces.
    const live = rec.node.announce ? 'polite' : null;
    setAttrIfChanged(rec.el, 'aria-live', wait === Infinity ? live : 'off');
    return wait;
  };

  /** One timer for all the clocks of the surface. It stops when no clock runs. */
  const runClocks = () => {
    if (clock !== null) clearTimeout(clock);
    clock = null;
    const now = Date.now();
    let wait = Infinity;
    for (const rec of records.values()) {
      if (rec.type === 'time') wait = Math.min(wait, showTime(rec, now));
    }
    if (wait !== Infinity) {
      clock = setTimeout(runClocks, wait);
      (clock as { unref?: () => void }).unref?.(); // A clock never keeps a test or a server alive.
    }
  };

  // -------------------------------------------------------------- controls

  const drawButton = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const button = rec.el as HTMLButtonElement;
    const kind = asString(props.kind, 'normal');
    const name = nameOf(node);
    const label = resolveTextFromNode(node, '/props/label', props.label) || name;
    const isBlank = label.trim().length === 0;
    const isIconOnly = props.iconOnly === true;
    if (props.pick) emitUnsupportedOnce(rec, 'button.pick');
    if (isBlank) {
      emitDiagnostic({
        code: 'blank_button_label',
        nodeKey: node.key,
        detail: 'Button has no resolved label and has been disabled.',
      });
    }
    setAttrIfChanged(button, 'data-as-kind', kind);
    setAttrIfChanged(button, 'data-as-icon-only', isIconOnly ? 'true' : null);
    setAttrIfChanged(button, 'data-as-pick', props.pick ? 'true' : null);
    button.disabled = isBlank || isLocked(node, props);
    setAttrIfChanged(button, 'aria-busy', props.busy === true ? 'true' : null);
    setAttrIfChanged(button, 'aria-pressed', typeof props.pressed === 'boolean' ? String(props.pressed) : null);
    setAttrIfChanged(button, 'aria-current', props.current === true ? 'true' : null);
    setAttrIfChanged(button, 'aria-label', name || (isIconOnly ? label : '') || null);
    drawLockReason(rec, node, props);

    const iconSlot = rec.refs.iconSlot as HTMLElement;
    const icon = props.icon ? asString(props.icon) : null;
    iconSlot.hidden = icon === null;
    if (rec.drawn !== icon) {
      rec.drawn = icon;
      clearChildren(iconSlot);
      if (icon !== null) iconSlot.appendChild(createIcon(rec, icon));
    }
    const labelEl = rec.refs.label as HTMLElement;
    labelEl.hidden = isIconOnly;
    setTextIfChanged(labelEl, label);

    const childrenWrap = rec.refs.childrenWrap as HTMLElement;
    const children = kind === 'row' ? node.children : [];
    if (children.length < node.children.length) emitUnsupportedOnce(rec, 'button.children');
    childrenWrap.hidden = children.length === 0;
    drawChildren(childrenWrap, children, seenKeys);
  };

  const drawToggle = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const input = rec.refs.input as HTMLInputElement;
    const label = resolveTextFromNode(node, '/props/label', props.label);
    const style = asString(props.style, 'switch');
    setAttrIfChanged(rec.el, 'data-as-toggle-style', style);
    setAttrIfChanged(input, 'role', style === 'switch' ? 'switch' : 'checkbox');
    input.disabled = isLocked(node, props);
    // The host decides, also while the toggle has the focus. So a refused change goes back.
    rec.hostValue = props.on === true;
    const isOn = shownValue(rec) === true;
    if (input.checked !== isOn) input.checked = isOn;
    setAttrIfChanged(input, 'aria-checked', String(isOn));
    setAttrIfChanged(input, 'aria-label', nameOf(node) || label || 'Toggle');
    setTextIfChanged(rec.refs.label as Element, label);
    drawLockReason(rec, node, props);
  };

  const drawSlider = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const input = rec.refs.input as HTMLInputElement;
    const min = asNumber(props.min, 0);
    const label = nameOf(node);
    rec.hostValue = asNumber(props.value, min);
    setAttrIfChanged(rec.el, 'data-as-unit', resolveTextFromNode(node, '/props/unit', props.unit) || null);
    setAttrIfChanged(input, 'min', String(min));
    setAttrIfChanged(input, 'max', String(asNumber(props.max, 100)));
    setAttrIfChanged(input, 'step', String(asNumber(props.step, 1)));
    input.disabled = isLocked(node, props);
    setAttrIfChanged(input, 'aria-label', label || 'Slider');
    const labelEl = rec.refs.label as HTMLLabelElement;
    labelEl.hidden = !label;
    setTextIfChanged(labelEl, label);
    drawLockReason(rec, node, props);

    // A finger or a key can hold the slider now.
    if (rec.isTouched) showSliderValue(rec);
    else showSlider(rec, asNumber(shownValue(rec), min));
  };

  const drawText = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { el } = rec;
    const role = asString(props.role, 'body');
    const text = resolveTextFromNode(node, '/props/text', props.text, role === 'mono' ? 'marks' : 'words');
    const lines = asNumber(props.lines);
    setName(rec, nameOf(node), 'group');
    setAttrIfChanged(el, 'data-as-text-role', role);
    setAttrIfChanged(el, 'data-as-text-tone', asString(props.tone, 'normal'));
    setAttrIfChanged(el, 'dir', role === 'mono' || role === 'number' ? 'ltr' : 'auto');
    setAttrIfChanged(el, 'data-as-lines', lines > 0 ? String(lines) : null);
    // The full text of a cut text stays available.
    setAttrIfChanged(el, 'title', lines > 0 ? text : null);
    if (lines > 0) el.style.setProperty('--as-line-clamp', String(lines));
    else el.style.removeProperty('--as-line-clamp');
    setTextIfChanged(el, text);
  };

  const drawMarkdown = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const values: TextRange[] = [];
    const text = resolveTextFromNode(node, '/props/text', props.text, 'exact', rec, values);
    const pageDirection = values.length > 0 ? readPageDirection() : undefined;
    setName(rec, nameOf(node), 'group');
    setAttrIfChanged(rec.el, 'data-as-streaming', props.streaming === true ? 'true' : null);
    const drawn = `${optionsRevision}:${pageDirection}:${String(values)}:${text}`;
    if (rec.drawn === drawn) return;
    rec.drawn = drawn;
    renderSafeMarkdown(doc, rec.el, text, {
      values,
      pageDirection,
      imagePolicy: options.imagePolicy,
      onOpenLink: options.onOpenLink ? (href) => options.onOpenLink?.(href, rec.key) : undefined,
      onDiagnostic: (code, detail) => emitDiagnostic({ code, nodeKey: rec.key, detail }),
    });
  };

  const drawIcon = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { el } = rec;
    const label = nameOf(node) || null;
    const icon = asString(props.icon);
    setAttrIfChanged(el, 'data-as-tone', normalizeTone(props.tone));
    setAttrIfChanged(el, 'aria-label', label);
    setAttrIfChanged(el, 'aria-hidden', label ? null : 'true');
    setOwnRole(rec, label ? 'img' : null);
    if (rec.drawn === icon) return;
    rec.drawn = icon;
    clearChildren(el);
    el.appendChild(createIcon(rec, icon));
  };

  // -------------------------------------------------------------- one node of any kind

  const drawLayout = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const { el } = rec;
    setName(rec, nameOf(node), 'group');
    setAttrIfChanged(el, 'data-as-gap', asString(props.gap, 'medium'));
    if (rec.type === 'stack') {
      // `scroll` is a row that scrolls to the side.
      const direction = props.scroll === true ? 'row' : asString(props.direction, 'column');
      setAttrIfChanged(el, 'data-as-direction', direction);
      setAttrIfChanged(el, 'data-as-align', typeof props.align === 'string' ? props.align : null);
      setAttrIfChanged(el, 'data-as-wrap', props.wrap === true ? 'true' : null);
      setAttrIfChanged(el, 'data-as-scroll', props.scroll === true ? 'true' : null);
    } else {
      const columns = asNumber(props.columns);
      const minWidth = asString(props.minWidth, 'medium');
      const minimum = lookUp({ small: '160px', large: '320px' }, minWidth) ?? '240px';
      setAttrIfChanged(el, 'data-as-min-width', minWidth);
      setAttrIfChanged(el, 'data-as-grid-mode', columns > 0 ? 'fixed' : 'auto');
      el.style.setProperty(columns > 0 ? '--as-grid-cols' : '--as-grid-min', columns > 0 ? String(columns) : minimum);
      el.style.removeProperty(columns > 0 ? '--as-grid-min' : '--as-grid-cols');
    }
    drawChildren(el, node.children, seenKeys);
  };

  const drawCard = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const { el } = rec;
    const isSelected = props.selected === true;
    const isPressable = hasAction(rec, 'press');
    setAttrIfChanged(el, 'data-as-selected', isSelected ? 'true' : null);
    setAttrIfChanged(el, 'data-as-tone', normalizeTone(props.tone));
    setAttrIfChanged(el, 'aria-label', nameOf(node) || null);
    setAttrIfChanged(el, 'data-as-interactive', isPressable ? 'true' : null);
    setAttrIfChanged(el, 'aria-pressed', isPressable ? String(isSelected) : null);
    setOwnRole(rec, isPressable ? 'button' : null);
    // A row of a list gets its stop of the Tab key from the list.
    if (rec.place !== 'row') setAttrIfChanged(el, 'tabindex', isPressable ? '0' : null);
    drawChildren(el, node.children, seenKeys);
  };

  const drawGroup = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>, seenKeys: Set<string>) => {
    const { el } = rec;
    const name = nameOf(node);
    const label = resolveTextFromNode(node, '/props/label', props.label) || name;
    const level = props.level === 2 || props.level === 4 ? props.level : 3;
    let heading = rec.refs.heading as HTMLElement;
    if (!hasTag(heading, `h${level}`)) {
      const next = doc.createElement(`h${level}`);
      next.className = heading.className;
      next.setAttribute('dir', 'auto');
      heading.replaceWith(next);
      rec.refs.heading = next;
      heading = next;
    }
    heading.hidden = !label;
    setTextIfChanged(heading, label);
    drawUnknownBadge(rec, node.unknown, heading);
    setAttrIfChanged(el, 'aria-label', name || label || null);
    setOwnRole(rec, label ? 'region' : 'group');
    drawChildren(rec.refs.body as Element, node.children, seenKeys);
  };

  /** An unknown component is a group with its own word beside it. */
  const drawUnknownBadge = (rec: NodeRecord, unknown: string | undefined, heading: Element) => {
    let badge = rec.refs.diagBadge as HTMLElement | undefined;
    if (!unknown) {
      badge?.remove();
      delete rec.refs.diagBadge;
      return;
    }
    if (!badge) {
      badge = doc.createElement('span');
      badge.className = 'as-diagnostic-badge';
      badge.setAttribute('data-as-diagnostic', 'unknown_primitive');
      heading.after(badge);
      rec.refs.diagBadge = badge;
    }
    setTextIfChanged(badge, `Unknown: ${isolateText(unknown, 'ltr')}`);
  };

  const drawBadge = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const { value, max } = props;
    const isOver = typeof value === 'number' && typeof max === 'number' && value > max;
    setAttrIfChanged(rec.el, 'data-as-tone', normalizeTone(props.tone));
    const text = isOver ? `${max}+` : resolveTextFromNode(node, '/props/value', value);
    setTextIfChanged(rec.refs.label as Element, text);
    const name = nameOf(node);
    setName(rec, name && text ? `${name}, ${text}` : name, 'img');
  };

  const drawNode = (rec: NodeRecord, node: Resolved, seenKeys: Set<string>) => {
    const props = asRecord(node.props);
    rec.node = node;
    rec.on = node.on;
    applyCommonNodeAttrs(rec, node);
    reportUnsupported(rec, node);
    drawPrimitive(rec, node, props, seenKeys);
    drawTemplate(rec, node, seenKeys);
  };

  const drawPrimitive = (
    rec: NodeRecord,
    node: Resolved,
    props: Record<string, unknown>,
    seenKeys: Set<string>,
  ) => {
    switch (rec.type) {
      case 'stack':
      case 'grid':
        return drawLayout(rec, node, props, seenKeys);
      case 'list':
        return drawList(rec, node, props, seenKeys);
      case 'card':
        return drawCard(rec, node, props, seenKeys);
      case 'group':
        return drawGroup(rec, node, props, seenKeys);
      case 'tabs':
        return drawTabs(rec, node, props, seenKeys);
      case 'disclosure':
        return drawDisclosure(rec, node, props, seenKeys);
      case 'overlay':
        return drawOverlay(rec, node, props, seenKeys);
      case 'divider':
        setAttrIfChanged(rec.el, 'aria-label', nameOf(node) || null);
        return setOwnRole(rec, 'separator');
      case 'text':
        return drawText(rec, node, props);
      case 'markdown':
        return drawMarkdown(rec, node, props);
      case 'code':
        return drawCode(rec, node, props);
      case 'image':
        return drawImage(rec, node, props);
      case 'icon':
        return drawIcon(rec, node, props);
      case 'media':
        return drawMedia(rec, node, props);
      case 'badge':
        return drawBadge(rec, node, props);
      case 'status':
        return drawStatus(rec, node, props);
      case 'avatar':
        return drawAvatar(rec, node, props);
      case 'link':
        return drawLink(rec, node, props, resolveSafeLinkUrl(props.href));
      case 'progress':
        return drawProgress(rec, node, props);
      case 'sparkline':
        return drawSparkline(rec, node, props);
      case 'table':
        return drawTable(rec, node, props, seenKeys);
      case 'time':
        return drawTime(rec, node, props);
      case 'button':
        return drawButton(rec, node, props, seenKeys);
      case 'field':
        return drawField(rec, node, props);
      case 'editable_text':
        return drawEditableText(rec, node, props);
      case 'toggle':
        return drawToggle(rec, node, props);
      case 'select':
        return drawSelect(rec, node, props);
      case 'slider':
        return drawSlider(rec, node, props);
    }
  };

  /** The content of a component template. It goes away when the root of the template is hidden. */
  const drawTemplate = (rec: NodeRecord, node: Resolved, seenKeys: Set<string>) => {
    let slot = rec.refs.templateBody as HTMLElement | undefined;
    if (!node.body) {
      if (!slot) return;
      slot.remove();
      delete rec.refs.templateBody;
      setName(rec, '', 'group');
      return;
    }
    setName(rec, nameOf(node), 'group');
    if (!slot) {
      slot = doc.createElement('div');
      slot.className = 'as-template-body';
      rec.refs.templateBody = slot;
    }
    if (slot.parentElement !== rec.el) rec.el.appendChild(slot);
    drawChildren(slot, [node.body], seenKeys);
  };

  const typeOf = (node: Resolved): string => (node.unknown ? 'group' : node.type);

  const reconcileNode = (
    node: Resolved,
    seenKeys: Set<string>,
    place: NodeRecord['place'],
  ): NodeRecord => {
    seenKeys.add(node.key);
    let rec = records.get(node.key);
    if (rec && rec.type !== typeOf(node)) {
      destroyRecord(rec);
      rec = undefined;
    }
    rec ??= createRecord(node);
    if (rec.place !== place) {
      const isStop = rec.el.hasAttribute('data-as-scroll-stop');
      const names = [...(rec.place ? PLACE_ATTRS[rec.place] : []), ...(isStop ? SCROLL_STOP_ATTRS : [])];
      for (const name of names) rec.el.removeAttribute(name);
      rec.place = place;
    }
    drawNode(rec, node, seenKeys);
    return rec;
  };

  // -------------------------------------------------------------- draw the surface

  /** The value that the host shows in a control. */
  const hostValueOf = (node: Resolved): Json => {
    const { value, on, open, active, selected, kind } = node.props;
    switch (typeOf(node)) {
      case 'field': {
        const text = resolveTextFromNode(node, '/props/value', value, 'exact');
        if (kind === 'number') return readNumber(text);
        return typeof value === 'number' ? value : text;
      }
      case 'editable_text':
        return resolveTextFromNode(node, '/props/value', value, 'exact');
      case 'slider':
        return typeof value === 'number' ? value : null;
      case 'toggle':
        return on === true;
      case 'disclosure':
        return open === true;
      case 'tabs':
        return asString(active);
      case 'list':
        return readIds(selected);
      default:
        return readIds(value);
    }
  };

  /** The places in the local state where an action writes its own value, not the one of its event. */
  const listWritten = (tree: Resolved | null): ReadonlySet<string> => {
    const paths = new Set<string>();
    const left: Resolved[] = tree ? [tree] : [];
    for (let node = left.pop(); node; node = left.pop()) {
      for (const action of Object.values(node.on ?? {}).flat()) {
        collectTakenDraftPaths(action, paths);
      }
      if (node.body) left.push(node.body);
      for (const child of node.children) left.push(child);
    }
    return paths;
  };

  /**
   * Compare the new tree with the last one before anything changes on the screen. First the values
   * of all controls, because an action anywhere in the tree can hold a copy of one of them.
   */
  const watchTree = (tree: Resolved | null) => {
    const nodes = new Map<string, Resolved>();
    const left: Resolved[] = tree ? [tree] : [];
    const lost: string[] = [];
    let written: ReadonlySet<string> | null = null;
    const isWritten = (path: string) => (written ??= listWritten(tree)).has(path);
    const draw = drafts.start(isRepeated);
    isRepeated = false;
    for (let node = left.pop(); node; node = left.pop()) {
      nodes.set(node.key, node);
      const type = typeOf(node);
      if (lookUp(VALUE_EVENTS, type)) {
        const raw = node.props[VALUE_PROPS[type] ?? 'value'];
        const isLost = drafts.see(node.key, {
          value: hostValueOf(node),
          raw,
          isMissing: raw === undefined && !findText(node, '/props/value'),
          place: findPlace(node.on, isWritten),
          isSaving: hasPendingWrite(node),
          isText: type === 'field' || type === 'editable_text',
        });
        if (isLost) lost.push(node.key);
      }
      if (node.body) left.push(node.body);
      for (const child of node.children) left.push(child);
    }
    const present = new Set(nodes.keys());
    drafts.settle(present);
    guards.start(draw);
    for (const node of nodes.values()) {
      const type = typeOf(node);
      const href = type === 'link' ? resolveSafeLinkUrl(asRecord(node.props).href) : null;
      guards.see(node.key, type, node.on, href);
    }
    guards.settle(present);
    for (const key of lost) {
      keepForWaiting(key, 'host');
      guards.replaced(key);
    }
  };

  const draw = (tree: Resolved | null, updateOpts?: SurfaceRenderUpdateOptions) => {
    if (updateOpts && Object.hasOwn(updateOpts, 'page')) {
      pageData = updateOpts.page ? { ...updateOpts.page } : {};
    }
    if (updateOpts?.complete !== undefined) {
      surfaceComplete = updateOpts.complete;
    }
    banner.hidden = surfaceComplete;
    if (!surfaceComplete) {
      emitDiagnostic({ code: 'incomplete_surface', nodeKey: tree?.key ?? '' });
    }

    const focus = readFocus();
    pageDirection = null;
    const seenKeys = new Set<string>();
    lastTree = tree;
    watchTree(tree);
    drawChildren(mountSlot, tree ? [tree] : [], seenKeys);
    for (const [key, rec] of Array.from(records)) {
      if (!seenKeys.has(key)) destroyRecord(rec);
    }
    settleLists();
    runClocks();
    watchScrollAreas(listScrollAreas().length > 0);
    if (root.querySelector('[data-as-scroll-stop]')) settleScrollAreas();
    watchSelection(
      Array.from(records.values()).some(
        (rec) => (rec.type === 'text' || rec.type === 'markdown') && hasAction(rec, 'select'),
      ),
    );

    // The first draw can answer a press on a button of the host that opens a dialog. So the dialog
    // takes the focus from that button, but never from a text field.
    const isFirst = !hasDrawn;
    hasDrawn = true;
    const takeFromHost = (active: Element | null) =>
      isFirst && !isTextInputLike(active) ? 'dialog' : 'nothing';
    settleFocus(focus, takeFromHost(focus.before));
    if (!root.isConnected) {
      queueMicrotask(() => {
        const later = readFocus();
        if (root.isConnected) settleFocus(later, takeFromHost(later.before));
      });
    }
  };

  /** What has the focus now. A draw can remove it, so a draw reads this before it changes anything. */
  const readFocus = () => {
    const before = getFocusedElement(root, doc);
    return { before, within: overlays.holding(before), isInside: root.contains(before) };
  };

  /**
   * Show the open overlays and move the focus one time, at the end of a draw. A live update never
   * takes the focus from another part of the page: all of its parts can take it only when nothing
   * has it, or when the person works in this surface.
   */
  const settleFocus = (
    { before, within, isInside }: ReturnType<typeof readFocus>,
    fromHost: DrawFocus['mayTake'],
  ) => {
    const view = doc.defaultView;
    // A page that shows this one in a frame can have the focus. This document cannot see where.
    const isElsewhere = view !== null && view.parent !== view && !doc.hasFocus();
    const mayTake = isElsewhere ? 'nothing' : before === null || isInside ? 'all' : fromHost;
    overlays.settle({ before, within, mayTake, takeFields });
    settleComboboxes();
  };

  /** The fields with `focus: true` that are on the screen for the first time. */
  const takeFields = (): HTMLElement[] =>
    Array.from(records.values()).flatMap(({ field }) => {
      const control = field?.control;
      const isAsking =
        control?.getAttribute('data-as-autofocus') === 'true' &&
        !askedFocus.has(control) &&
        isRendered(control, root);
      if (!control || !isAsking) return [];
      askedFocus.add(control);
      return [control];
    });

  const takeQueuedDraw = () => {
    const next = queuedDraw;
    queuedDraw = null;
    return next;
  };

  const render = (tree: Resolved | null, updateOpts?: SurfaceRenderUpdateOptions) => {
    if (isDestroyed) {
      return; // For example a late answer of a server.
    }
    if (isDrawing) {
      // The host answers a diagnostic of this draw with a new tree. This draw must end first.
      queuedDraw = { tree, update: { ...queuedDraw?.update, ...updateOpts } };
      return;
    }
    isDrawing = true;
    takeQueuedDraw(); // A draw that failed can leave an older tree here.
    try {
      draw(tree, updateOpts);
    } finally {
      isDrawing = false;
      if (isDestroyed) cleanUp();
    }
    if (isDestroyed) return;
    const next = takeQueuedDraw();
    if (next) render(next.tree, next.update);
    else sendWaiting();
  };

  const cleanUp = () => {
    stopWaiting();
    const errors: unknown[] = [];
    for (const press of waiting.splice(0)) {
      try {
        if (press.isEdit) sendEdit(press, press.actions, press.unclear);
      } catch (error) {
        errors.push(error); // The host failed. The other edits and the page do not suffer from that.
      }
    }
    drafts.destroy();
    const focus = readFocus();
    for (const rec of Array.from(records.values())) {
      destroyRecord(rec);
    }
    // The focus goes back to the control that opened a dialog of this surface.
    settleFocus(focus, 'nothing');
    overlays.destroy();
    watchSelection(false);
    watchScrollAreas(false);
    if (clock !== null) clearTimeout(clock);
    root.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('keydown', onKeyCapture, true);
    root.removeEventListener('pointerdown', onPointerCapture, true);
    root.removeEventListener('click', onClickEnd);
    root.remove();
    if (errors.length > 0) throw errors[0];
  };

  return {
    element: root,
    render,
    update: render,
    setOptions(next: WebRendererOptionsUpdate) {
      const { imagePolicy, onOpenLink } = options;
      const merged: Record<string, unknown> = { ...options };
      for (const [name, value] of Object.entries(next)) {
        if (value === undefined) {
          delete merged[name];
        } else {
          merged[name] = value;
        }
      }
      options = merged as unknown as WebRendererOptions;
      if (options.imagePolicy !== imagePolicy || options.onOpenLink !== onOpenLink) {
        optionsRevision += 1;
      }
      if (Object.hasOwn(next, 'page')) {
        pageData = next.page ? { ...next.page } : {};
      }
      if (Object.hasOwn(next, 'complete')) {
        surfaceComplete = next.complete ?? true;
      }
      applyRootAttrs();
    },
    destroy() {
      if (isDestroyed) return;
      isDestroyed = true;
      // The host can end the surface in a callback of a draw. This draw must end first.
      if (!isDrawing) cleanUp();
    },
  };
}

/**
 * Convenience helper to mount a resolved surface tree into a host container element.
 *
 * `update` belongs to this first draw. Pass `{ complete: result.complete }` from `resolve()`, so a
 * tree that reached a limit shows the warning at once and sends nothing to the host.
 */
export function mountSurface(
  container: HTMLElement,
  tree: Resolved | null,
  options: WebRendererOptions,
  update?: SurfaceRenderUpdateOptions,
): SurfaceWebRenderer {
  const renderer = createSurfaceRenderer(options);
  container.appendChild(renderer.element);
  renderer.render(tree, update);
  return renderer;
}
