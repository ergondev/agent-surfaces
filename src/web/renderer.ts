import type { SurfaceImagePolicyOptions } from '../core/contracts.js';
import type { PrimitiveNameV1 } from '../contracts/primitives.v1.js';
import { canonical, type Json } from '../runtime/core.js';
import {
  press,
  type Action,
  type Back,
  type CoreEvent,
  type Resolved,
} from '../runtime/surface.js';
import { createSvgIcon } from './icons.js';
import { renderSafeMarkdown } from './markdown.js';
import {
  resolveSafeLinkUrl,
  resolveSafeMediaUrl,
  revealBidiControls,
  setAttrIfChanged,
  setTextIfChanged,
} from './security.js';
import { normalizeTone, resolveStatusMeta, type StatusShape } from './statuses.js';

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
  // input (5)
  'button',
  'field',
  'toggle',
  'select',
  'slider',
] as const;

export const PRIMITIVE_REGISTRY_V1: Record<PrimitiveNameV1, number[]> = Object.fromEntries(
  PRIMITIVE_NAMES_V1.map((name) => [name, [1]]),
) as Record<PrimitiveNameV1, number[]>;

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface WebRendererDiagnostic {
  readonly code:
    | 'unknown_primitive'
    | 'unknown_status'
    | 'unknown_icon'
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

interface CapturedPress {
  readonly eventName: string;
  readonly actions: Action[] | null;
  readonly signature: string;
  readonly active: true;
}

interface NodeRecord {
  readonly key: string;
  readonly type: string;
  readonly el: HTMLElement;
  readonly refs: Record<string, Element | Node>;
  hasPatched: boolean;
  on: Record<string, Action[]> | undefined;
  actionSignature: string;
  actionChangedAt: number;
  captured: CapturedPress | null;
  lastFireBlocked: boolean;
  lastHref: string | null;
  hrefChangedAt: number;
  capturedHref: string | null;
  capturedHrefActive: boolean;
  lastPropValue: unknown;
  lastMarkdownKey: string | null;
  lastRawCode: string;
  disclosureLastPropOpen: boolean | undefined;
  overlayWasOpen: boolean;
  overlayReturnFocus: HTMLElement | null;
  fieldAutoFocused: boolean;
  fieldControlCleanup: (() => void) | null;
  mediaRangeCleanup: (() => void) | null;
  imageMarksCleanup: (() => void) | null;
  emittedUnsupported: Set<string>;
  listSelected: string[];
  listSelectionMode: 'none' | 'one' | 'many';
  listMovable: boolean;
  tableSort: { column: string; direction: 'up' | 'down' } | null;
  mediaSignature: string | null;
  imageSignature: string | null;
  selectCleanup: (() => void)[];
  tabCleanup: (() => void)[];
  tableCleanup: (() => void)[];
  childKeys: string[];
  cleanup: (() => void)[];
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

const INTERACTIVE_DESCENDANT_SELECTOR =
  'button, a[href], input, select, textarea, summary, label, th, td, audio, video, [data-as-interactive="true"], [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="option"], [role="slider"]';

const ALLOWED_SELECT_VIEWS = new Set(['menu', 'list', 'segments', 'cards']);

function isElementNode(value: unknown): value is Element {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { nodeType?: unknown }).nodeType === 1 &&
    typeof (value as { tagName?: unknown }).tagName === 'string'
  );
}

function isHtmlElementNode(value: unknown): value is HTMLElement {
  return isElementNode(value) && typeof (value as { focus?: unknown }).focus === 'function';
}

function hasTag(value: unknown, tag: string): boolean {
  return isElementNode(value) && value.tagName.toLowerCase() === tag;
}

function getTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') {
    return null;
  }
  if (isElementNode(target)) {
    return target;
  }
  const parent = (target as { parentElement?: unknown }).parentElement;
  return isElementNode(parent) ? parent : null;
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

function isElementHiddenOrInert(el: Element, root: Element): boolean {
  let cur: Element | null = el;
  while (cur && cur !== root.parentElement) {
    if ((cur as HTMLElement).hidden || cur.hasAttribute('hidden')) {
      return true;
    }
    if (cur.getAttribute('aria-hidden') === 'true' || cur.hasAttribute('inert')) {
      return true;
    }
    const tag = cur.tagName.toLowerCase();
    if (tag === 'dialog' && !cur.hasAttribute('open')) {
      return true;
    }
    if (tag === 'details' && !cur.hasAttribute('open')) {
      // Only summary inside a closed details is visible
      if (!el.closest('summary')) {
        return true;
      }
    }
    const inlineDisplay = (cur as HTMLElement).style?.display;
    if (inlineDisplay === 'none') {
      return true;
    }
    const getCS = cur.ownerDocument?.defaultView?.getComputedStyle ?? globalThis.getComputedStyle;
    if (typeof getCS === 'function') {
      try {
        const cs = getCS(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden') {
          return true;
        }
      } catch {
        // Ignore in environments where getComputedStyle fails on detached nodes
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

function isInteractiveSelector(el: Element, root?: Element): boolean {
  if (root && isElementHiddenOrInert(el, root)) {
    return false;
  }
  const tabIndexAttr = el.getAttribute('tabindex');
  if (tabIndexAttr !== null) {
    const parsed = Number.parseInt(tabIndexAttr, 10);
    if (!Number.isNaN(parsed) && parsed < 0) {
      return false;
    }
  }
  const tag = el.tagName.toLowerCase();
  if (tag === 'button' || tag === 'input' || tag === 'textarea' || tag === 'select') {
    return !(el as HTMLButtonElement).disabled;
  }
  if (tag === 'a' && el.hasAttribute('href')) {
    return true;
  }
  return tabIndexAttr !== null && Number.parseInt(tabIndexAttr, 10) >= 0;
}

function isFromNestedInteractive(target: EventTarget | null, container: Element): boolean {
  const el = getTargetElement(target);
  if (!el || el === container) {
    return false;
  }
  const match =
    typeof el.closest === 'function' ? el.closest(INTERACTIVE_DESCENDANT_SELECTOR) : null;
  return match !== null && match !== container && container.contains(match);
}

function isTextInputLike(target: EventTarget | null): boolean {
  const el = getTargetElement(target);
  if (!el) {
    return false;
  }
  const tag = el.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    (el as HTMLElement).isContentEditable === true ||
    el.getAttribute('contenteditable') === 'true' ||
    el.getAttribute('contenteditable') === ''
  );
}

function getActiveElementInRoot(root: Element, doc: Document): Element | null {
  const rootNode = typeof root.getRootNode === 'function' ? root.getRootNode() : doc;
  if (rootNode && 'activeElement' in rootNode) {
    return (rootNode as Document | ShadowRoot).activeElement;
  }
  return doc.activeElement;
}

function actionSignatureOf(on: Record<string, Action[]> | undefined): string {
  if (!on) {
    return '';
  }
  try {
    return canonical(on as unknown as Json);
  } catch {
    return JSON.stringify(on);
  }
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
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
  let surfaceComplete = true;
  let optionsRevision = 0;
  const instanceId = `as${++rendererInstanceCounter}`;
  const pendingFocus: (() => void)[] = [];

  const scheduleFocus = (fn: () => void) => {
    pendingFocus.push(fn);
  };

  const makeScopedId = (prefix: string, rawKey: string): string =>
    `${instanceId}-${prefix}-${rawKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const getActiveElement = (): Element | null => getActiveElementInRoot(root, doc);

  const resolveMessageEntry = (key: string, args: Json): string => {
    if (options.resolveMessage) {
      const resolved = options.resolveMessage(key, args);
      if (typeof resolved === 'string' && resolved.length > 0) {
        return resolved;
      }
    }
    if (options.messages && Object.prototype.hasOwnProperty.call(options.messages, key)) {
      const template = options.messages[key];
      if (typeof template === 'string' && template.length > 0) {
        if (args && typeof args === 'object' && !Array.isArray(args)) {
          return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, k: string) => {
            if (Object.prototype.hasOwnProperty.call(args, k)) {
              return asString((args as Record<string, unknown>)[k]);
            }
            return match;
          });
        }
        return template;
      }
    }
    return '';
  };

  const resolveTextFromNode = (node: Resolved, path: string, rawValue: unknown): string => {
    if (typeof rawValue === 'string' && rawValue.length > 0) {
      return rawValue;
    }
    const entry = node.texts?.find((t) => t.at === path);
    if (entry) {
      return resolveMessageEntry(entry.key, entry.args);
    }
    if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      const msgKey = (rawValue as Record<string, unknown>).$msg;
      if (typeof msgKey === 'string' && msgKey.length > 0) {
        const msgArgs = ((rawValue as Record<string, unknown>).args ?? null) as Json;
        return resolveMessageEntry(msgKey, msgArgs);
      }
    }
    return asString(rawValue);
  };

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
  root.setAttribute('data-as-surface-id', options.surfaceId);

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

  const records = new Map<string, NodeRecord>();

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

  const emitUnsupportedOnce = (rec: NodeRecord, feature: string) => {
    if (rec.emittedUnsupported.has(feature)) return;
    rec.emittedUnsupported.add(feature);
    emitDiagnostic({
      code: 'unsupported_feature',
      nodeKey: rec.key,
      detail: feature,
    });
  };

  const nextActionId = (): string => {
    if (options.actionIdFactory) {
      return options.actionIdFactory();
    }
    return defaultActionId();
  };

  const nowIso = (): string => {
    if (options.timeFactory) {
      return options.timeFactory();
    }
    return new Date().toISOString();
  };

  const captureAction = (rec: NodeRecord, eventName: string): void => {
    const actions = rec.on?.[eventName];
    rec.captured = {
      eventName,
      actions: actions && actions.length > 0 ? actions : null,
      signature: rec.actionSignature,
      active: true,
    };
  };

  const fireActions = (
    rec: NodeRecord,
    eventName: string,
    value: Json,
    requireSameCaptured: boolean,
  ): SurfacePressDispatch | null => {
    rec.lastFireBlocked = false;
    const currentActions = rec.on?.[eventName];
    const captured = rec.captured;
    const matchesCaptured =
      captured !== null && captured.active && captured.eventName === eventName;
    if (matchesCaptured) {
      rec.captured = null;
    }

    if (requireSameCaptured && matchesCaptured && captured) {
      if (captured.signature !== rec.actionSignature) {
        rec.lastFireBlocked = true;
        emitDiagnostic({
          code: 'action_swapped',
          nodeKey: rec.key,
          detail: `Action for ${eventName} changed before release.`,
        });
        return null;
      }
      // Press was captured when no action existed: never fall back to a later action
      if (!captured.actions || captured.actions.length === 0) {
        rec.lastFireBlocked = true;
        return null;
      }
    }

    const actionsToRun = matchesCaptured && captured ? captured.actions : currentActions;
    if (!actionsToRun || actionsToRun.length === 0) {
      return null;
    }

    const cooldown = options.actionSwapCooldownMs ?? 250;
    if (cooldown > 0 && rec.actionChangedAt > 0 && Date.now() - rec.actionChangedAt < cooldown) {
      rec.lastFireBlocked = true;
      emitDiagnostic({
        code: 'action_cooldown',
        nodeKey: rec.key,
        detail: `Action for ${eventName} ignored during swap cooldown.`,
      });
      return null;
    }

    const actionId = nextActionId();
    const time = nowIso();
    const result = press(
      actionsToRun,
      { value, actionId, time },
      options.surfaceId,
      pageData as Record<string, Json>,
    );

    if (result.problem) {
      emitDiagnostic({
        code: 'press_problem',
        nodeKey: rec.key,
        detail: result.problem,
      });
    }

    const effectiveEvents = surfaceComplete
      ? result.events
      : result.events.filter((ev) => ev.kind !== 'mutate');

    if (!surfaceComplete && effectiveEvents.length !== result.events.length) {
      emitDiagnostic({
        code: 'incomplete_surface',
        nodeKey: rec.key,
        detail: 'Blocked host mutation while surface is incomplete.',
      });
    }

    const dispatch: SurfacePressDispatch = {
      nodeKey: rec.key,
      eventName,
      actionId,
      time,
      value,
      events: effectiveEvents,
      back: result.back,
      problem: result.problem,
    };

    if (effectiveEvents.length > 0 || result.back.length > 0 || result.problem !== null) {
      options.onEvent?.(dispatch);
    }
    if (surfaceComplete && options.onAction) {
      for (const ev of effectiveEvents) {
        if (ev.kind === 'mutate') {
          options.onAction(ev.mutation);
        }
      }
    }
    return dispatch;
  };

  // TV profile arrow-key navigation across focusable controls inside the surface
  const onSurfaceKeyDown = (ev: KeyboardEvent) => {
    if (options.device !== 'tv') {
      return;
    }
    if (
      ev.key !== 'ArrowDown' &&
      ev.key !== 'ArrowUp' &&
      ev.key !== 'ArrowRight' &&
      ev.key !== 'ArrowLeft'
    ) {
      return;
    }
    if (ev.defaultPrevented) {
      return;
    }
    const target = ev.target as Element | null;
    if (target) {
      const tag = target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        const inputType = (target as HTMLInputElement).type;
        if (tag !== 'input' || inputType === 'text' || inputType === 'search' || inputType === 'number') {
          return;
        }
      }
    }
    const focusables = Array.from(root.querySelectorAll('*')).filter((el) =>
      isInteractiveSelector(el, root),
    ) as HTMLElement[];
    if (focusables.length === 0) {
      return;
    }
    const idx = target ? focusables.indexOf(target as HTMLElement) : -1;
    const forward = ev.key === 'ArrowDown' || ev.key === 'ArrowRight';
    let nextIdx: number;
    if (idx === -1) {
      nextIdx = 0;
    } else if (forward) {
      nextIdx = (idx + 1) % focusables.length;
    } else {
      nextIdx = (idx - 1 + focusables.length) % focusables.length;
    }
    const nextEl = focusables[nextIdx];
    if (nextEl) {
      ev.preventDefault();
      nextEl.focus();
    }
  };
  root.addEventListener('keydown', onSurfaceKeyDown);

  const destroyRecord = (rec: NodeRecord) => {
    if (rec.overlayWasOpen && rec.overlayReturnFocus) {
      const ret = rec.overlayReturnFocus;
      rec.overlayReturnFocus = null;
      rec.overlayWasOpen = false;
      if (ret.isConnected) {
        ret.focus();
      }
    }
    if (rec.fieldControlCleanup) {
      rec.fieldControlCleanup();
      rec.fieldControlCleanup = null;
    }
    if (rec.mediaRangeCleanup) {
      rec.mediaRangeCleanup();
      rec.mediaRangeCleanup = null;
    }
    if (rec.imageMarksCleanup) {
      rec.imageMarksCleanup();
      rec.imageMarksCleanup = null;
    }
    for (const fn of rec.selectCleanup) fn();
    rec.selectCleanup.length = 0;
    for (const fn of rec.tabCleanup) fn();
    rec.tabCleanup.length = 0;
    for (const fn of rec.tableCleanup) fn();
    rec.tableCleanup.length = 0;
    for (const fn of rec.cleanup) {
      fn();
    }
    rec.cleanup.length = 0;
    records.delete(rec.key);
  };

  const applyCommonNodeAttrs = (rec: NodeRecord, node: Resolved) => {
    const props = asRecord(node.props);
    setAttrIfChanged(rec.el, 'data-as-key', node.key);
    setAttrIfChanged(rec.el, 'data-as-type', node.type);
    setAttrIfChanged(rec.el, 'data-as-density', node.density ?? null);
    setAttrIfChanged(rec.el, 'data-as-write', node.write ?? null);
    setAttrIfChanged(rec.el, 'data-as-first', node.first ? 'true' : null);

    // PlacementV1 props: grow, stick, from, upTo
    setAttrIfChanged(rec.el, 'data-as-grow', props.grow === true ? 'true' : null);
    const stick = props.stick === 'start' || props.stick === 'end' ? props.stick : null;
    setAttrIfChanged(rec.el, 'data-as-stick', stick);
    const from =
      props.from === 'narrow' || props.from === 'medium' || props.from === 'wide'
        ? props.from
        : null;
    setAttrIfChanged(rec.el, 'data-as-from', from);
    const upTo =
      props.upTo === 'narrow' || props.upTo === 'medium' || props.upTo === 'wide'
        ? props.upTo
        : null;
    setAttrIfChanged(rec.el, 'data-as-up-to', upTo);

    // Accessible description
    const desc = resolveTextFromNode(node, '/description', node.description);
    setAttrIfChanged(rec.el, 'aria-description', desc || null);
    setAttrIfChanged(rec.el, 'data-as-description', desc || null);

    if (node.announce) {
      setAttrIfChanged(rec.el, 'aria-live', 'polite');
    } else {
      setAttrIfChanged(rec.el, 'aria-live', null);
    }

    if (node.unknown) {
      setAttrIfChanged(rec.el, 'data-as-unknown', 'true');
      emitDiagnostic({
        code: 'unknown_primitive',
        nodeKey: node.key,
        detail: node.unknown,
      });
    } else {
      setAttrIfChanged(rec.el, 'data-as-unknown', null);
    }

    const nextSig = actionSignatureOf(node.on);
    if (rec.hasPatched && nextSig !== rec.actionSignature) {
      rec.actionChangedAt = Date.now();
    }
    rec.hasPatched = true;
    rec.on = node.on;
    rec.actionSignature = nextSig;
  };

  const reconcileChildren = (container: Element, childNodes: readonly Resolved[], seenKeys: Set<string>, parentRec: NodeRecord) => {
    const nextEls: HTMLElement[] = [];
    const nextKeys: string[] = [];

    for (const child of childNodes) {
      const childRec = reconcileNode(child, seenKeys);
      nextEls.push(childRec.el);
      nextKeys.push(child.key);
    }

    const nextSet = new Set<Node>(nextEls);

    // 1. Remove stale children first so remaining elements shift naturally without reinserting them
    for (const existing of Array.from(container.childNodes)) {
      if (!nextSet.has(existing)) {
        container.removeChild(existing);
      }
    }

    // 2. Identify the child containing the currently focused element (if any) so we move siblings around it
    const activeEl = getActiveElement();
    const focusedIdx = activeEl
      ? nextEls.findIndex((el) => el === activeEl || el.contains(activeEl))
      : -1;

    if (focusedIdx !== -1 && nextEls[focusedIdx]!.parentNode === container) {
      const anchorEl = nextEls[focusedIdx]!;
      // Walk backwards from anchorEl, inserting preceding nodes before cursor without moving anchorEl
      let beforeCursor: Node = anchorEl;
      for (let i = focusedIdx - 1; i >= 0; i--) {
        const desired = nextEls[i]!;
        if (desired.nextSibling !== beforeCursor) {
          container.insertBefore(desired, beforeCursor);
        }
        beforeCursor = desired;
      }
      // Walk forwards after anchorEl using a moving cursor
      let afterCursor: Node | null = anchorEl.nextSibling;
      for (let i = focusedIdx + 1; i < nextEls.length; i++) {
        const desired = nextEls[i]!;
        if (afterCursor === desired) {
          afterCursor = desired.nextSibling;
        } else {
          container.insertBefore(desired, afterCursor);
        }
      }
    } else {
      for (let i = 0; i < nextEls.length; i++) {
        const desired = nextEls[i]!;
        if (container.childNodes[i] !== desired) {
          container.insertBefore(desired, container.childNodes[i] ?? null);
        }
      }
    }

    parentRec.childKeys = nextKeys;
  };

  const attachListKeyboard = (listEl: HTMLElement, rec: NodeRecord) => {
    const getRowId = (item: HTMLElement): string =>
      item.getAttribute('data-as-row-id') ?? item.getAttribute('data-as-key') ?? '';

    const triggerSelect = (item: HTMLElement) => {
      if (rec.listSelectionMode === 'none') return;
      const rowId = getRowId(item);
      if (!rowId) return;
      let next: string[];
      if (rec.listSelectionMode === 'many') {
        next = rec.listSelected.includes(rowId)
          ? rec.listSelected.filter((id) => id !== rowId)
          : [...rec.listSelected, rowId];
      } else {
        next = [rowId];
      }
      rec.listSelected = next;
      fireActions(rec, 'select', next, true);
    };

    const onPointerDown = (ev: Event) => {
      const target = getTargetElement(ev.target);
      if (!target) return;
      const directItem = Array.from(listEl.children).find((c) => c === target || c.contains(target));
      if (!directItem) return;
      if (target !== directItem && isFromNestedInteractive(target, directItem)) {
        return;
      }
      captureAction(rec, 'select');
    };

    const onClick = (ev: MouseEvent) => {
      const target = getTargetElement(ev.target);
      if (!target) return;
      const items = Array.from(listEl.children).filter(
        (c): c is HTMLElement => isHtmlElementNode(c),
      );
      const currentItem = items.find((item) => item === target || item.contains(target));
      if (!currentItem) return;
      if (target !== currentItem && isFromNestedInteractive(target, currentItem)) {
        return;
      }
      for (const item of items) {
        setAttrIfChanged(item, 'tabindex', item === currentItem ? '0' : '-1');
      }
      triggerSelect(currentItem);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      const target = getTargetElement(ev.target);
      if (!target) return;
      // Do not steal navigation or editing keys from nested inputs/textareas/selects
      if (isTextInputLike(target)) {
        return;
      }
      const items = Array.from(listEl.children).filter(
        (c): c is HTMLElement => isHtmlElementNode(c),
      );
      if (items.length === 0) return;

      const isTree = listEl.getAttribute('role') === 'tree';
      const currentItem = items.find((item) => item === target || item.contains(target));
      const idx = currentItem ? items.indexOf(currentItem) : -1;

      if (rec.listMovable && ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && currentItem && idx !== -1) {
        const targetIdx = ev.key === 'ArrowUp' ? idx - 1 : idx + 1;
        if (targetIdx >= 0 && targetIdx < items.length) {
          ev.preventDefault();
          const id = getRowId(currentItem);
          const beforeItem = ev.key === 'ArrowUp' ? items[targetIdx] : items[targetIdx + 1];
          const before = beforeItem ? getRowId(beforeItem) : null;
          fireActions(rec, 'move', { id, before, to: rec.key }, false);
        }
        return;
      }

      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End') {
        const nextIdx =
          ev.key === 'Home'
            ? 0
            : ev.key === 'End'
              ? items.length - 1
              : ev.key === 'ArrowDown'
                ? (idx + 1) % items.length
                : (idx - 1 + items.length) % items.length;
        const nextItem = items[nextIdx];
        if (nextItem) {
          ev.preventDefault();
          ev.stopPropagation();
          nextItem.setAttribute('tabindex', '0');
          if (currentItem && currentItem !== nextItem) {
            currentItem.setAttribute('tabindex', '-1');
          }
          nextItem.focus();
        }
      } else if ((ev.key === 'Enter' || ev.key === ' ') && currentItem) {
        if (ev.defaultPrevented) {
          return;
        }
        if (hasTag(currentItem, 'button') || hasTag(target, 'button')) {
          return;
        }
        if (target !== currentItem && isFromNestedInteractive(target, currentItem)) {
          return;
        }
        if (ev.repeat) return;
        if (rec.listSelectionMode !== 'none') {
          ev.preventDefault();
          captureAction(rec, 'select');
          triggerSelect(currentItem);
        }
      } else if (isTree && ev.key === 'ArrowRight' && currentItem) {
        if (currentItem.getAttribute('aria-expanded') === 'false') {
          ev.preventDefault();
          currentItem.setAttribute('aria-expanded', 'true');
        }
      } else if (isTree && ev.key === 'ArrowLeft' && currentItem) {
        if (currentItem.getAttribute('aria-expanded') === 'true') {
          ev.preventDefault();
          currentItem.setAttribute('aria-expanded', 'false');
        }
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        fireActions(rec, 'cancel', null, false);
      }
    };
    listEl.addEventListener('pointerdown', onPointerDown);
    listEl.addEventListener('click', onClick);
    listEl.addEventListener('keydown', onKeyDown);
    rec.cleanup.push(() => {
      listEl.removeEventListener('pointerdown', onPointerDown);
      listEl.removeEventListener('click', onClick);
      listEl.removeEventListener('keydown', onKeyDown);
    });
  };

  const attachPressGuards = (el: HTMLElement, rec: NodeRecord, eventName: string, getValue: () => Json) => {
    const isBlockedControl = () =>
      (el as HTMLButtonElement).disabled ||
      el.getAttribute('aria-disabled') === 'true' ||
      el.getAttribute('aria-busy') === 'true';

    const onPointerDown = (ev: Event) => {
      if (isFromNestedInteractive(ev.target, el)) {
        return;
      }
      captureAction(rec, eventName);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (isFromNestedInteractive(ev.target, el)) {
        return;
      }
      if (ev.repeat) {
        return;
      }
      if (ev.key === 'Enter' || ev.key === ' ') {
        captureAction(rec, eventName);
        // Non-native interactive elements (e.g. clickable card, including inside a list) need explicit activation
        const tag = el.tagName.toLowerCase();
        if (
          tag !== 'button' &&
          tag !== 'a' &&
          (el.getAttribute('data-as-interactive') === 'true' || el.getAttribute('role') === 'button')
        ) {
          ev.preventDefault();
          if (isBlockedControl()) {
            rec.captured = null;
            return;
          }
          fireActions(rec, eventName, getValue(), true);
        }
      }
    };
    const onClick = (ev: MouseEvent) => {
      if (isFromNestedInteractive(ev.target, el)) {
        return;
      }
      if (isBlockedControl()) {
        rec.captured = null;
        return;
      }
      fireActions(rec, eventName, getValue(), true);
    };
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('keydown', onKeyDown);
    el.addEventListener('click', onClick);
    rec.cleanup.push(() => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('keydown', onKeyDown);
      el.removeEventListener('click', onClick);
    });
  };

  const createRecord = (node: Resolved): NodeRecord => {
    const type = node.unknown ? 'group' : node.type;
    let el: HTMLElement;
    const refs: Record<string, Element | Node> = {};
    const cleanup: (() => void)[] = [];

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
        if (node.unknown) {
          const diagBadge = doc.createElement('span');
          diagBadge.className = 'as-diagnostic-badge';
          diagBadge.setAttribute('data-as-diagnostic', 'unknown_primitive');
          diagBadge.textContent = `Unknown: ${node.unknown}`;
          el.appendChild(diagBadge);
          refs.diagBadge = diagBadge;
        }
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
        summary.setAttribute('role', 'button');
        summary.setAttribute('data-as-interactive', 'true');
        summary.setAttribute('tabindex', '0');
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
        const panel = doc.createElement('div');
        panel.className = 'as-overlay-panel';
        el.appendChild(panel);
        refs.anchor = anchor;
        refs.panel = panel;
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
        refs.frame = frame;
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
        refs.mark = mark;
        refs.text = text;
        refs.diag = diag;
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
        el.appendChild(nameEl);
        refs.badge = badge;
        refs.name = nameEl;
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
        el.setAttribute('role', 'progressbar');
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
        el.setAttribute('role', 'img');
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
        el.setAttribute('dir', 'ltr');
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
        const lockReason = doc.createElement('span');
        lockReason.className = 'as-lock-reason';
        lockReason.hidden = true;
        btn.appendChild(lockReason);
        el = btn;
        refs.iconSlot = iconSlot;
        refs.label = label;
        refs.childrenWrap = childrenWrap;
        refs.lockReason = lockReason;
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
        const lockEl = doc.createElement('span');
        lockEl.className = 'as-lock-reason';
        lockEl.hidden = true;
        el.appendChild(lockEl);
        refs.label = label;
        refs.inputWrap = inputWrap;
        refs.errorEl = errorEl;
        refs.lockEl = lockEl;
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
        const lockEl = doc.createElement('span');
        lockEl.className = 'as-lock-reason';
        lockEl.hidden = true;
        el.appendChild(lockEl);
        refs.input = input;
        refs.track = track;
        refs.label = label;
        refs.lockEl = lockEl;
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
      hasPatched: false,
      on: node.on,
      actionSignature: actionSignatureOf(node.on),
      actionChangedAt: 0,
      captured: null,
      lastFireBlocked: false,
      lastHref: null,
      hrefChangedAt: 0,
      capturedHref: null,
      capturedHrefActive: false,
      lastPropValue: undefined,
      lastMarkdownKey: null,
      lastRawCode: '',
      disclosureLastPropOpen: undefined,
      overlayWasOpen: false,
      overlayReturnFocus: null,
      fieldAutoFocused: false,
      fieldControlCleanup: null,
      mediaRangeCleanup: null,
      imageMarksCleanup: null,
      emittedUnsupported: new Set<string>(),
      listSelected: [],
      listSelectionMode: 'none',
      listMovable: false,
      tableSort: null,
      mediaSignature: null,
      imageSignature: null,
      selectCleanup: [],
      tabCleanup: [],
      tableCleanup: [],
      childKeys: [],
      cleanup,
    };

    // Attach one-time listeners per created record
    if (type === 'button') {
      attachPressGuards(el, rec, 'press', () => null);
    } else if (type === 'card') {
      attachPressGuards(el, rec, 'press', () => null);
    } else if (type === 'list') {
      attachListKeyboard(el, rec);
    } else if (type === 'disclosure') {
      const summary = refs.summary as HTMLElement;
      const toggle = () => {
        const isOpen = summary.getAttribute('aria-expanded') === 'true';
        const nextOpen = !isOpen;
        summary.setAttribute('aria-expanded', String(nextOpen));
        (refs.content as HTMLElement).hidden = !nextOpen;
        fireActions(rec, 'change', nextOpen, false);
      };
      const onClick = (ev: MouseEvent) => {
        if (isFromNestedInteractive(ev.target, summary)) {
          return;
        }
        toggle();
      };
      const onKey = (ev: KeyboardEvent) => {
        if (isFromNestedInteractive(ev.target, summary)) {
          return;
        }
        if (ev.repeat) {
          return;
        }
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggle();
        }
      };
      summary.addEventListener('click', onClick);
      summary.addEventListener('keydown', onKey);
      rec.cleanup.push(() => {
        summary.removeEventListener('click', onClick);
        summary.removeEventListener('keydown', onKey);
      });
    } else if (type === 'overlay') {
      const panel = refs.panel as HTMLElement;
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          if (panel.hidden) {
            return;
          }
          ev.preventDefault();
          ev.stopPropagation();
          fireActions(rec, 'close', null, false);
          return;
        }
        if (ev.key === 'Tab' && !panel.hidden && panel.getAttribute('role') === 'dialog') {
          const focusables = Array.from(panel.querySelectorAll('*')).filter((child) =>
            isInteractiveSelector(child, panel),
          ) as HTMLElement[];
          if (focusables.length === 0) {
            ev.preventDefault();
            panel.focus();
            return;
          }
          const active = getActiveElement();
          const first = focusables[0]!;
          const last = focusables[focusables.length - 1]!;
          if (ev.shiftKey) {
            if (active === first || !panel.contains(active)) {
              ev.preventDefault();
              last.focus();
            }
          } else {
            if (active === last || !panel.contains(active)) {
              ev.preventDefault();
              first.focus();
            }
          }
        }
      };
      el.addEventListener('keydown', onKey);
      rec.cleanup.push(() => el.removeEventListener('keydown', onKey));
    } else if (type === 'toggle') {
      const input = refs.input as HTMLInputElement;
      const onPointerDown = () => {
        captureAction(rec, 'change');
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.repeat) return;
        if (ev.key === ' ' || ev.key === 'Enter') {
          captureAction(rec, 'change');
        }
      };
      const onChange = () => {
        const nextChecked = input.checked;
        setAttrIfChanged(input, 'aria-checked', String(nextChecked));
        fireActions(rec, 'change', nextChecked, true);
        if (rec.lastFireBlocked) {
          const modelOn = rec.lastPropValue === true;
          input.checked = modelOn;
          setAttrIfChanged(input, 'aria-checked', String(modelOn));
        }
      };
      el.addEventListener('pointerdown', onPointerDown);
      input.addEventListener('keydown', onKeyDown);
      input.addEventListener('change', onChange);
      rec.cleanup.push(() => {
        el.removeEventListener('pointerdown', onPointerDown);
        input.removeEventListener('keydown', onKeyDown);
        input.removeEventListener('change', onChange);
      });
    } else if (type === 'slider') {
      const input = refs.input as HTMLInputElement;
      const onPointerDown = () => {
        captureAction(rec, 'commit');
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.repeat) return;
        if (
          ev.key === 'ArrowLeft' ||
          ev.key === 'ArrowRight' ||
          ev.key === 'ArrowUp' ||
          ev.key === 'ArrowDown' ||
          ev.key === 'Home' ||
          ev.key === 'End' ||
          ev.key === 'PageUp' ||
          ev.key === 'PageDown'
        ) {
          captureAction(rec, 'commit');
        }
      };
      const onInput = () => {
        const num = Number(input.value);
        const unit = asString(rec.el.getAttribute('data-as-unit'));
        setTextIfChanged(refs.readout as Element, unit ? `${num} ${unit}` : String(num));
        fireActions(rec, 'change', num, false);
      };
      const onCommit = () => {
        const num = Number(input.value);
        fireActions(rec, 'commit', num, true);
      };
      input.addEventListener('pointerdown', onPointerDown);
      input.addEventListener('keydown', onKeyDown);
      input.addEventListener('input', onInput);
      input.addEventListener('change', onCommit);
      rec.cleanup.push(() => {
        input.removeEventListener('pointerdown', onPointerDown);
        input.removeEventListener('keydown', onKeyDown);
        input.removeEventListener('input', onInput);
        input.removeEventListener('change', onCommit);
      });
    } else if (type === 'code') {
      const copyBtn = refs.copyBtn as HTMLButtonElement;
      const onCopy = () => {
        options.onCopy?.(rec.lastRawCode, rec.key);
      };
      copyBtn.addEventListener('click', onCopy);
      rec.cleanup.push(() => copyBtn.removeEventListener('click', onCopy));
    } else if (type === 'table') {
      const table = refs.table as HTMLElement;
      const getTableCell = (target: EventTarget | null): HTMLElement | null => {
        const elTarget = getTargetElement(target);
        if (!elTarget || typeof elTarget.closest !== 'function') return null;
        const cell = elTarget.closest('td, th');
        return isHtmlElementNode(cell) && table.contains(cell) ? cell : null;
      };
      const triggerSort = (th: HTMLElement) => {
        if (th.getAttribute('data-as-sortable') !== 'true') return;
        const colId = th.getAttribute('data-as-col-id');
        if (colId === null) return;
        const nextDir: 'up' | 'down' =
          rec.tableSort && rec.tableSort.column === colId && rec.tableSort.direction === 'up'
            ? 'down'
            : 'up';
        fireActions(rec, 'sort', { column: colId, direction: nextDir }, true);
      };
      const triggerCellPress = (cell: HTMLElement) => {
        const rowEl = cell.parentElement;
        if (!rowEl || !hasTag(rowEl, 'tr')) return;
        const rowId = rowEl.getAttribute('data-as-row-id');
        const colId = cell.getAttribute('data-as-col-id');
        if (rowId === null || colId === null) return;
        fireActions(rec, 'press', { row: rowId, column: colId }, true);
      };
      const onPointerDown = (ev: Event) => {
        const cell = getTableCell(ev.target);
        if (!cell) return;
        if (cell.getAttribute('data-as-sortable') === 'true') {
          captureAction(rec, 'sort');
        } else if (cell.getAttribute('data-as-table-cell') === 'true') {
          if (isFromNestedInteractive(ev.target, cell)) return;
          captureAction(rec, 'press');
        }
      };
      const onClick = (ev: MouseEvent) => {
        const cell = getTableCell(ev.target);
        if (!cell) return;
        if (cell.getAttribute('data-as-sortable') === 'true') {
          triggerSort(cell);
        } else if (cell.getAttribute('data-as-table-cell') === 'true') {
          if (isFromNestedInteractive(ev.target, cell)) return;
          triggerCellPress(cell);
        }
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (isTextInputLike(ev.target)) {
          return;
        }
        const cell = getTableCell(ev.target);
        if (!cell) return;
        if (ev.key === 'Enter' || ev.key === ' ') {
          if (ev.repeat) return;
          if (cell.getAttribute('data-as-sortable') === 'true') {
            ev.preventDefault();
            captureAction(rec, 'sort');
            triggerSort(cell);
            return;
          }
          if (cell.getAttribute('data-as-table-cell') === 'true') {
            if (isFromNestedInteractive(ev.target, cell)) return;
            ev.preventDefault();
            captureAction(rec, 'press');
            triggerCellPress(cell);
            return;
          }
        }
        if (
          ev.key !== 'ArrowRight' &&
          ev.key !== 'ArrowLeft' &&
          ev.key !== 'ArrowDown' &&
          ev.key !== 'ArrowUp'
        ) {
          return;
        }
        const row = cell.parentElement as HTMLTableRowElement | null;
        if (!row) return;
        const allRows = Array.from(table.querySelectorAll('tr'));
        const rIdx = allRows.indexOf(row);
        const cIdx = Array.from(row.cells).indexOf(cell as HTMLTableCellElement);
        let targetCell: HTMLElement | undefined;
        if (ev.key === 'ArrowRight') {
          targetCell = row.cells[cIdx + 1];
        } else if (ev.key === 'ArrowLeft') {
          targetCell = row.cells[cIdx - 1];
        } else if (ev.key === 'ArrowDown') {
          targetCell = allRows[rIdx + 1]?.cells[cIdx];
        } else if (ev.key === 'ArrowUp') {
          targetCell = allRows[rIdx - 1]?.cells[cIdx];
        }
        if (targetCell) {
          ev.preventDefault();
          ev.stopPropagation();
          targetCell.setAttribute('tabindex', '0');
          cell.setAttribute('tabindex', '-1');
          targetCell.focus();
        }
      };
      table.addEventListener('pointerdown', onPointerDown);
      table.addEventListener('click', onClick);
      table.addEventListener('keydown', onKeyDown);
      rec.cleanup.push(() => {
        table.removeEventListener('pointerdown', onPointerDown);
        table.removeEventListener('click', onClick);
        table.removeEventListener('keydown', onKeyDown);
      });
    }

    records.set(node.key, rec);
    return rec;
  };

  const patchFieldControl = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const inputWrap = rec.refs.inputWrap as HTMLElement;
    const isMultiline = props.multiline === true || props.rich === true;
    const kind = asString(props.kind, 'text');
    const desiredTag = isMultiline ? 'textarea' : 'input';
    const existing = rec.refs.control as HTMLInputElement | HTMLTextAreaElement | undefined;
    const incomingValue = props.value === undefined || props.value === null ? '' : asString(props.value);
    let latestServerValue = incomingValue;
    let isDirty = Boolean(rec.el.getAttribute('data-as-dirty') === 'true');
    rec.el.setAttribute('data-as-latest-value', latestServerValue);

    let control: HTMLInputElement | HTMLTextAreaElement;
    let newlyCreated = false;
    let swappedControl = false;
    let swapWasFocused = false;
    let savedSelStart: number | null = null;
    let savedSelEnd: number | null = null;
    let savedSelDir: 'forward' | 'backward' | 'none' | null = null;

    if (props.rich === true) {
      emitUnsupportedOnce(rec, 'field.rich');
    }

    if (!existing || existing.tagName.toLowerCase() !== desiredTag) {
      const previousValue = existing ? existing.value : undefined;
      swappedControl = existing !== undefined;
      if (existing) {
        swapWasFocused = getActiveElement() === existing;
        if (swapWasFocused) {
          try {
            savedSelStart = existing.selectionStart;
            savedSelEnd = existing.selectionEnd;
            savedSelDir = existing.selectionDirection;
          } catch {
            // Input types like number/color do not expose selection range
          }
        }
        if (rec.fieldControlCleanup) {
          rec.fieldControlCleanup();
          rec.fieldControlCleanup = null;
        }
      }
      newlyCreated = true;
      while (inputWrap.firstChild) {
        inputWrap.removeChild(inputWrap.firstChild);
      }
      if (isMultiline) {
        const ta = doc.createElement('textarea');
        ta.className = 'as-field-input as-field-textarea';
        control = ta;
      } else {
        const inp = doc.createElement('input');
        inp.className = 'as-field-input';
        inp.type =
          kind === 'number'
            ? 'number'
            : kind === 'date'
              ? 'date'
              : kind === 'time'
                ? 'time'
                : kind === 'search'
                  ? 'search'
                  : kind === 'colour'
                    ? 'color'
                    : 'text';
        control = inp;
      }
      const fieldId = makeScopedId('field', node.key);
      control.id = fieldId;
      (rec.refs.label as HTMLLabelElement).setAttribute('for', fieldId);
      const errorId = makeScopedId('field-err', node.key);
      (rec.refs.errorEl as HTMLElement).id = errorId;

      const parseVal = (): Json => {
        if (control.getAttribute('data-as-kind') === 'number') {
          const trimmed = control.value.trim();
          if (trimmed === '') {
            return null;
          }
          const num = Number(trimmed);
          return Number.isFinite(num) ? num : null;
        }
        return control.value;
      };

      const onInput = () => {
        rec.el.setAttribute('data-as-dirty', 'true');
        fireActions(rec, 'change', parseVal(), false);
      };
      const onChange = () => {
        fireActions(rec, 'commit', parseVal(), false);
      };
      const onBlur = () => {
        const dirty = rec.el.getAttribute('data-as-dirty') === 'true';
        const latest = rec.el.getAttribute('data-as-latest-value') ?? '';
        if (!dirty && rec.lastPropValue !== latest) {
          if (control.value !== latest) {
            control.value = latest;
          }
          rec.lastPropValue = latest;
        }
      };
      const onKeyDown = (evt: Event) => {
        const ev = evt as KeyboardEvent;
        if (ev.isComposing || ev.keyCode === 229) {
          return;
        }
        if (ev.key === 'Enter' && !isMultiline) {
          if (ev.repeat) {
            return;
          }
          ev.preventDefault();
          fireActions(rec, 'submit', parseVal(), true);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          fireActions(rec, 'cancel', null, false);
        }
      };

      control.addEventListener('input', onInput);
      control.addEventListener('change', onChange);
      control.addEventListener('blur', onBlur);
      control.addEventListener('keydown', onKeyDown);
      rec.fieldControlCleanup = () => {
        control.removeEventListener('input', onInput);
        control.removeEventListener('change', onChange);
        control.removeEventListener('blur', onBlur);
        control.removeEventListener('keydown', onKeyDown);
      };

      // Seed newly created control with previous draft or incoming prop value
      if (previousValue !== undefined) {
        control.value = previousValue;
      } else {
        control.value = incomingValue;
        rec.lastPropValue = incomingValue;
      }

      inputWrap.appendChild(control);
      rec.refs.control = control;

      if (swapWasFocused) {
        control.focus();
        if (savedSelStart !== null && savedSelEnd !== null) {
          try {
            control.setSelectionRange(savedSelStart, savedSelEnd, savedSelDir ?? undefined);
          } catch {
            // Ignore for input types that do not support setSelectionRange
          }
        }
      }
    } else {
      control = existing;
      if (!isMultiline) {
        const expectedType =
          kind === 'number'
            ? 'number'
            : kind === 'date'
              ? 'date'
              : kind === 'time'
                ? 'time'
                : kind === 'search'
                  ? 'search'
                  : kind === 'colour'
                    ? 'color'
                    : 'text';
        setAttrIfChanged(control, 'type', expectedType);
      }
    }

    setAttrIfChanged(control, 'data-as-kind', kind);
    const labelText = resolveTextFromNode(node, '/name', node.name);
    const labelEl = rec.refs.label as HTMLLabelElement;
    const placeholderText = resolveTextFromNode(node, '/props/placeholder', props.placeholder);
    if (labelText) {
      labelEl.hidden = false;
      setTextIfChanged(labelEl, labelText);
      setAttrIfChanged(control, 'aria-label', null);
    } else {
      labelEl.hidden = true;
      setAttrIfChanged(control, 'aria-label', placeholderText || 'Input field');
    }

    setAttrIfChanged(control, 'placeholder', placeholderText || null);
    setAttrIfChanged(control, 'dir', 'auto');

    if (kind === 'number') {
      setAttrIfChanged(control, 'min', props.min !== undefined ? String(props.min) : null);
      setAttrIfChanged(control, 'max', props.max !== undefined ? String(props.max) : null);
      setAttrIfChanged(control, 'step', props.step !== undefined ? String(props.step) : null);
    }

    const locked = props.locked === true || (!surfaceComplete && hasMutateAction(node.on));
    control.disabled = locked;
    const errorEl = rec.refs.errorEl as HTMLElement;
    const errorMsg = resolveTextFromNode(node, '/props/error', props.error);
    if (errorMsg) {
      errorEl.hidden = false;
      setTextIfChanged(errorEl, errorMsg);
      setAttrIfChanged(control, 'aria-invalid', 'true');
      setAttrIfChanged(control, 'aria-describedby', errorEl.id || null);
    } else {
      errorEl.hidden = true;
      setAttrIfChanged(control, 'aria-invalid', null);
      setAttrIfChanged(control, 'aria-describedby', null);
    }

    const lockEl = rec.refs.lockEl as HTMLElement;
    const reason = props.locked === true ? resolveTextFromNode(node, '/props/reason', props.reason) : '';
    lockEl.hidden = !reason;
    if (reason) {
      setTextIfChanged(lockEl, reason);
    }

    // Mentions support (mark attribute for host/autocomplete integration)
    if (Array.isArray(props.mentions) && props.mentions.length > 0) {
      setAttrIfChanged(rec.el, 'data-as-mentions', 'true');
    } else {
      setAttrIfChanged(rec.el, 'data-as-mentions', null);
    }

    // Critical: preserve typed text when the control is focused or swapped across multiline
    const isFocused = getActiveElement() === control;
    if (!isFocused && !swappedControl && (newlyCreated || incomingValue !== rec.lastPropValue)) {
      if (control.value !== incomingValue) {
        control.value = incomingValue;
      }
      rec.lastPropValue = incomingValue;
      if (isDirty) {
        rec.el.removeAttribute('data-as-dirty');
      }
    }

    // Auto-focus once when `focus: true` is requested, deferred until attached to DOM
    if (props.focus === true && !rec.fieldAutoFocused && !control.disabled) {
      rec.fieldAutoFocused = true;
      scheduleFocus(() => {
        if (control.isConnected && !control.disabled) {
          control.focus();
        }
      });
    }
  };

  const patchSelect = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const el = rec.el;
    const rawView = asString(props.view, 'menu');
    const view = ALLOWED_SELECT_VIEWS.has(rawView) ? rawView : 'menu';
    const multiple = props.multiple === true;
    const locked = props.locked === true || (!surfaceComplete && hasMutateAction(node.on));
    const selected = Array.isArray(props.value) ? props.value.map((v) => asString(v)) : [];
    const optionsList = Array.isArray(props.options) ? props.options.map(asRecord) : [];
    const accessibleName =
      resolveTextFromNode(node, '/name', node.name) ||
      resolveTextFromNode(node, '/props/label', props.label) ||
      'Select';

    setAttrIfChanged(el, 'data-as-view', view);
    setAttrIfChanged(el, 'aria-label', accessibleName);

    if (view === 'menu') {
      setAttrIfChanged(el, 'role', null);
      let selectEl = rec.refs.selectEl as HTMLSelectElement | undefined;
      if (!selectEl) {
        for (const fn of rec.selectCleanup) fn();
        rec.selectCleanup.length = 0;
        while (el.firstChild) {
          el.removeChild(el.firstChild);
        }
        selectEl = doc.createElement('select');
        selectEl.className = 'as-select-native';
        const onPointerDown = () => captureAction(rec, 'change');
        const onKeyDown = (ev: KeyboardEvent) => {
          if (ev.repeat) return;
          captureAction(rec, 'change');
        };
        const onChange = () => {
          const vals = Array.from(selectEl!.selectedOptions).map((o) => o.value);
          fireActions(rec, 'change', vals, true);
        };
        selectEl.addEventListener('pointerdown', onPointerDown);
        selectEl.addEventListener('keydown', onKeyDown);
        selectEl.addEventListener('change', onChange);
        rec.selectCleanup.push(() => {
          selectEl?.removeEventListener('pointerdown', onPointerDown);
          selectEl?.removeEventListener('keydown', onKeyDown);
          selectEl?.removeEventListener('change', onChange);
        });
        el.appendChild(selectEl);
        rec.refs.selectEl = selectEl;
      }
      selectEl.multiple = multiple;
      selectEl.disabled = locked;
      setAttrIfChanged(selectEl, 'aria-label', accessibleName);

      // Reconcile option elements in place by option value/id (preserving selection by value even while focused)
      const existingByVal = new Map<string, HTMLOptionElement>();
      for (const optEl of Array.from(selectEl.options)) {
        if (!existingByVal.has(optEl.value)) {
          existingByVal.set(optEl.value, optEl);
        }
      }
      const isFocused = getActiveElement() === selectEl;
      const desiredOpts: HTMLOptionElement[] = [];
      for (let i = 0; i < optionsList.length; i++) {
        const opt = optionsList[i]!;
        const id = asString(opt.id);
        const label = resolveTextFromNode(node, `/props/options/${i}/label`, opt.label) || id;
        let optEl = existingByVal.get(id);
        const isNew = !optEl;
        if (!optEl) {
          optEl = doc.createElement('option');
          optEl.value = id;
        }
        setTextIfChanged(optEl, label);
        optEl.disabled = opt.locked === true;
        const shouldSelect = selected.includes(id);
        if (isNew || (!isFocused && optEl.selected !== shouldSelect)) {
          optEl.selected = shouldSelect;
        }
        desiredOpts.push(optEl);
      }
      const desiredSet = new Set<Node>(desiredOpts);
      for (const child of Array.from(selectEl.childNodes)) {
        if (!desiredSet.has(child)) {
          selectEl.removeChild(child);
        }
      }
      for (let i = 0; i < desiredOpts.length; i++) {
        const desired = desiredOpts[i]!;
        if (selectEl.childNodes[i] !== desired) {
          selectEl.insertBefore(desired, selectEl.childNodes[i] ?? null);
        }
      }
    } else {
      // list / segments / cards view: reconcile buttons in place by option id
      setAttrIfChanged(el, 'role', multiple ? 'group' : 'radiogroup');
      if (rec.refs.selectEl) {
        for (const fn of rec.selectCleanup) fn();
        rec.selectCleanup.length = 0;
        while (el.firstChild) {
          el.removeChild(el.firstChild);
        }
        delete rec.refs.selectEl;
      }

      // Store current selection/multiple state on element data for live click handlers
      rec.listSelected = selected;
      rec.listSelectionMode = multiple ? 'many' : 'one';

      const existingById = new Map<string, HTMLButtonElement>();
      for (const child of Array.from(el.children)) {
        if (hasTag(child, 'button')) {
          const cid = child.getAttribute('data-as-option-id');
          if (cid !== null) {
            existingById.set(cid, child as HTMLButtonElement);
          }
        }
      }

      const desiredBtns: HTMLButtonElement[] = [];
      for (let i = 0; i < optionsList.length; i++) {
        const opt = optionsList[i]!;
        const id = asString(opt.id);
        const label = resolveTextFromNode(node, `/props/options/${i}/label`, opt.label) || id;
        const isSelected = selected.includes(id);
        let btn = existingById.get(id);
        if (!btn) {
          btn = doc.createElement('button');
          btn.type = 'button';
          btn.setAttribute('data-as-option-id', id);
          const onPointerDown = () => captureAction(rec, 'change');
          const onKeyDown = (ev: KeyboardEvent) => {
            if (ev.repeat) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              captureAction(rec, 'change');
            }
          };
          const onClick = () => {
            if (btn!.disabled) {
              rec.captured = null;
              return;
            }
            const curSel = rec.listSelected;
            const isMulti = rec.listSelectionMode === 'many';
            const wasSelected = curSel.includes(id);
            const next = isMulti
              ? wasSelected
                ? curSel.filter((s) => s !== id)
                : [...curSel, id]
              : [id];
            fireActions(rec, 'change', next, true);
          };
          btn.addEventListener('pointerdown', onPointerDown);
          btn.addEventListener('keydown', onKeyDown);
          btn.addEventListener('click', onClick);
          rec.selectCleanup.push(() => {
            btn?.removeEventListener('pointerdown', onPointerDown);
            btn?.removeEventListener('keydown', onKeyDown);
            btn?.removeEventListener('click', onClick);
          });
        }
        const desiredClass = `as-select-option as-select-option-${view}`;
        if (btn.className !== desiredClass) {
          btn.className = desiredClass;
        }
        btn.disabled = locked || opt.locked === true;
        setAttrIfChanged(btn, 'role', multiple ? 'checkbox' : 'radio');
        setAttrIfChanged(btn, 'aria-checked', String(isSelected));
        setAttrIfChanged(btn, 'data-as-selected', String(isSelected));
        setTextIfChanged(btn, label);
        desiredBtns.push(btn);
      }

      const desiredSet = new Set<Node>(desiredBtns);
      for (const child of Array.from(el.childNodes)) {
        if (!desiredSet.has(child)) {
          el.removeChild(child);
        }
      }
      for (let i = 0; i < desiredBtns.length; i++) {
        const desired = desiredBtns[i]!;
        if (el.childNodes[i] !== desired) {
          el.insertBefore(desired, el.childNodes[i] ?? null);
        }
      }
    }
  };

  const patchRecord = (rec: NodeRecord, node: Resolved, seenKeys: Set<string>) => {
    const props = asRecord(node.props);
    applyCommonNodeAttrs(rec, node);
    const el = rec.el;

    switch (rec.type) {
      case 'stack': {
        setAttrIfChanged(el, 'data-as-direction', asString(props.direction, 'column'));
        setAttrIfChanged(el, 'data-as-gap', asString(props.gap, 'medium'));
        setAttrIfChanged(el, 'data-as-align', typeof props.align === 'string' ? props.align : null);
        setAttrIfChanged(el, 'data-as-wrap', props.wrap === true ? 'true' : null);
        setAttrIfChanged(el, 'data-as-scroll', props.scroll === true ? 'true' : null);
        const stackName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(el, 'aria-label', stackName || null);
        reconcileChildren(el, node.children, seenKeys, rec);
        break;
      }
      case 'grid': {
        const cols = asNumber(props.columns, 0);
        const minWidth = asString(props.minWidth, 'medium');
        setAttrIfChanged(el, 'data-as-gap', asString(props.gap, 'medium'));
        setAttrIfChanged(el, 'data-as-min-width', minWidth);
        if (cols > 0) {
          el.style.setProperty('--as-grid-cols', String(cols));
          el.style.removeProperty('--as-grid-min');
          setAttrIfChanged(el, 'data-as-grid-mode', 'fixed');
        } else {
          el.style.removeProperty('--as-grid-cols');
          const minPx = minWidth === 'small' ? '160px' : minWidth === 'large' ? '320px' : '240px';
          el.style.setProperty('--as-grid-min', minPx);
          setAttrIfChanged(el, 'data-as-grid-mode', 'auto');
        }
        const gridName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(el, 'aria-label', gridName || null);
        reconcileChildren(el, node.children, seenKeys, rec);
        break;
      }
      case 'list': {
        const roleProp = asString(props.role, 'list');
        const ariaRole = roleProp === 'options' ? 'listbox' : roleProp;
        const selectionMode =
          props.selection === 'one' || props.selection === 'many' ? props.selection : 'none';
        const selectedArr = Array.isArray(props.selected) ? props.selected.map((v) => asString(v)) : [];
        rec.listSelectionMode = selectionMode;
        rec.listSelected = selectedArr;
        rec.listMovable = props.movable === true;
        if (typeof props.dragGroup === 'string' && props.dragGroup.length > 0) {
          emitUnsupportedOnce(rec, 'list.dragGroup');
        }

        setAttrIfChanged(el, 'role', ariaRole);
        setAttrIfChanged(el, 'data-as-selection', selectionMode);
        setAttrIfChanged(el, 'data-as-movable', rec.listMovable ? 'true' : null);
        const listName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(el, 'aria-label', listName || null);
        if (selectionMode === 'many') {
          setAttrIfChanged(el, 'aria-multiselectable', 'true');
        } else {
          setAttrIfChanged(el, 'aria-multiselectable', null);
        }
        reconcileChildren(el, node.children, seenKeys, rec);
        const selectedIds = new Set(selectedArr);
        let hasZeroTabStop = false;
        const childEls: HTMLElement[] = [];
        for (const child of node.children) {
          const childRec = records.get(child.key);
          const childEl = childRec?.el;
          if (!childEl || childEl.parentElement !== el) continue;
          childEls.push(childEl);
          const rowId = child.row?.id ?? child.key;
          setAttrIfChanged(childEl, 'data-as-row-id', rowId);
          // Do not overwrite native <button> role with a generic listitem role
          const isNativeButton = hasTag(childEl, 'button');
          if (!isNativeButton) {
            if (ariaRole === 'tree') {
              setAttrIfChanged(childEl, 'role', 'treeitem');
            } else if (ariaRole === 'listbox') {
              setAttrIfChanged(childEl, 'role', 'option');
            } else if (ariaRole === 'menu') {
              setAttrIfChanged(childEl, 'role', 'menuitem');
            } else if (ariaRole === 'list') {
              setAttrIfChanged(childEl, 'role', 'listitem');
            }
          }
          if (selectionMode === 'one' || selectionMode === 'many') {
            setAttrIfChanged(childEl, 'aria-selected', String(selectedIds.has(rowId)));
          }
          if (childEl.getAttribute('tabindex') === '0') {
            hasZeroTabStop = true;
          } else if (!childEl.hasAttribute('tabindex')) {
            setAttrIfChanged(childEl, 'tabindex', '-1');
          }
        }
        // Guarantee roving tabindex always has at least one reachable tabstop when items exist
        if (!hasZeroTabStop && childEls.length > 0) {
          setAttrIfChanged(childEls[0]!, 'tabindex', '0');
        }
        break;
      }
      case 'card': {
        const selected = props.selected === true;
        setAttrIfChanged(el, 'data-as-selected', selected ? 'true' : null);
        setAttrIfChanged(el, 'data-as-tone', normalizeTone(props.tone));
        const cardName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(el, 'aria-label', cardName || null);
        if (rec.on?.press) {
          setAttrIfChanged(el, 'role', 'button');
          setAttrIfChanged(el, 'data-as-interactive', 'true');
          setAttrIfChanged(el, 'tabindex', '0');
          setAttrIfChanged(el, 'aria-pressed', selected ? 'true' : 'false');
        } else {
          setAttrIfChanged(el, 'role', null);
          setAttrIfChanged(el, 'data-as-interactive', null);
          setAttrIfChanged(el, 'tabindex', null);
          setAttrIfChanged(el, 'aria-pressed', null);
        }
        reconcileChildren(el, node.children, seenKeys, rec);
        break;
      }
      case 'group': {
        const label =
          resolveTextFromNode(node, '/props/label', props.label) ||
          resolveTextFromNode(node, '/name', node.name);
        const heading = rec.refs.heading as HTMLElement | undefined;
        if (heading) {
          heading.hidden = !label;
          if (label) {
            setTextIfChanged(heading, label);
          }
        }
        if (label) {
          setAttrIfChanged(el, 'aria-label', label);
        }
        setAttrIfChanged(el, 'role', props.combobox === true ? 'combobox' : 'region');
        const body = (rec.refs.body as Element | undefined) ?? el;
        reconcileChildren(body, node.children, seenKeys, rec);
        break;
      }
      case 'tabs': {
        const items = Array.isArray(props.items) ? props.items.map(asRecord) : [];
        const activeId = asString(props.active, items[0] ? asString(items[0].id) : '');
        const tablist = rec.refs.tablist as HTMLElement;
        const panels = rec.refs.panels as HTMLElement;
        const tabsName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(tablist, 'aria-label', tabsName || 'Tabs');

        // Reconcile tab buttons in place by item id so focus is preserved across updates
        const existingTabs = new Map<string, HTMLButtonElement>();
        for (const child of Array.from(tablist.children)) {
          if (hasTag(child, 'button')) {
            const tid = child.getAttribute('data-as-tab-id');
            if (tid !== null) {
              existingTabs.set(tid, child as HTMLButtonElement);
            }
          }
        }

        const desiredTabs: HTMLButtonElement[] = [];
        items.forEach((item, idx) => {
          const id = asString(item.id);
          const label = resolveTextFromNode(node, `/props/items/${idx}/label`, item.label) || id;
          const isActive = id === activeId;
          const tabDomId = makeScopedId('tab', `${node.key}_${id}`);
          const panelDomId = makeScopedId('panel', `${node.key}_${id}`);

          let btn = existingTabs.get(id);
          if (!btn) {
            btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = 'as-tab';
            btn.setAttribute('role', 'tab');
            btn.setAttribute('data-as-tab-id', id);
            const onPointerDown = () => {
              captureAction(rec, 'change');
            };
            const onClick = () => {
              fireActions(rec, 'change', id, true);
            };
            const onKeyDown = (ev: KeyboardEvent) => {
              if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'Home' || ev.key === 'End') {
                ev.preventDefault();
                ev.stopPropagation();
                const allTabs = Array.from(tablist.children).filter(
                  (c): c is HTMLElement => isHtmlElementNode(c),
                );
                if (allTabs.length === 0) return;
                const curIdx = allTabs.indexOf(btn!);
                const nextIdx =
                  ev.key === 'Home'
                    ? 0
                    : ev.key === 'End'
                      ? allTabs.length - 1
                      : ev.key === 'ArrowRight'
                        ? (curIdx + 1) % allTabs.length
                        : (curIdx - 1 + allTabs.length) % allTabs.length;
                const targetTab = allTabs[nextIdx];
                if (targetTab) {
                  targetTab.focus();
                  const targetId = targetTab.getAttribute('data-as-tab-id');
                  if (targetId !== null) {
                    captureAction(rec, 'change');
                    fireActions(rec, 'change', targetId, true);
                  }
                }
              } else if (ev.key === 'Enter' || ev.key === ' ') {
                if (ev.repeat) return;
                captureAction(rec, 'change');
              }
            };
            btn.addEventListener('pointerdown', onPointerDown);
            btn.addEventListener('click', onClick);
            btn.addEventListener('keydown', onKeyDown);
            rec.tabCleanup.push(() => {
              btn?.removeEventListener('pointerdown', onPointerDown);
              btn?.removeEventListener('click', onClick);
              btn?.removeEventListener('keydown', onKeyDown);
            });
          }

          setAttrIfChanged(btn, 'id', tabDomId);
          setAttrIfChanged(btn, 'aria-controls', panelDomId);
          setAttrIfChanged(btn, 'aria-selected', String(isActive));
          setAttrIfChanged(btn, 'tabindex', isActive ? '0' : '-1');
          const tabText = typeof item.count === 'number' ? `${label} (${item.count})` : label;
          setTextIfChanged(btn, tabText);
          desiredTabs.push(btn);
        });

        const desiredTabSet = new Set<Node>(desiredTabs);
        for (const child of Array.from(tablist.childNodes)) {
          if (!desiredTabSet.has(child)) {
            tablist.removeChild(child);
          }
        }
        for (let i = 0; i < desiredTabs.length; i++) {
          const desired = desiredTabs[i]!;
          if (tablist.childNodes[i] !== desired) {
            tablist.insertBefore(desired, tablist.childNodes[i] ?? null);
          }
        }

        reconcileChildren(panels, node.children, seenKeys, rec);
        node.children.forEach((childNode, idx) => {
          const childEl = records.get(childNode.key)?.el;
          if (!childEl || childEl.parentElement !== panels) return;
          const matchedItem =
            items.find((it) => {
              const id = asString(it.id);
              return id === childNode.key || id === childNode.row?.id;
            }) ?? items[idx];
          const itemId = matchedItem ? asString(matchedItem.id) : childNode.key;
          const isActive = matchedItem ? itemId === activeId : idx === 0;
          setAttrIfChanged(childEl, 'role', 'tabpanel');
          setAttrIfChanged(childEl, 'id', makeScopedId('panel', `${node.key}_${itemId}`));
          setAttrIfChanged(childEl, 'aria-labelledby', makeScopedId('tab', `${node.key}_${itemId}`));
          childEl.hidden = !isActive;
        });
        break;
      }
      case 'disclosure': {
        const propOpen = props.open === true;
        const summary = rec.refs.summary as HTMLElement;
        const content = rec.refs.content as HTMLElement;
        // Only overwrite open state on initial render or when server prop `open` actually changes
        if (rec.disclosureLastPropOpen === undefined || rec.disclosureLastPropOpen !== propOpen) {
          setAttrIfChanged(summary, 'aria-expanded', String(propOpen));
          content.hidden = !propOpen;
          rec.disclosureLastPropOpen = propOpen;
        }
        const disclosureName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(summary, 'aria-label', disclosureName || null);
        const firstChild = node.children[0];
        const restChildren = node.children.slice(1);
        reconcileChildren(summary, firstChild ? [firstChild] : [], seenKeys, rec);
        reconcileChildren(content, restChildren, seenKeys, rec);
        break;
      }
      case 'overlay': {
        const kind = asString(props.kind, 'popover');
        const open = props.open === true;
        const panel = rec.refs.panel as HTMLElement;
        const anchor = rec.refs.anchor as HTMLElement;
        setAttrIfChanged(el, 'data-as-overlay-kind', kind);
        setAttrIfChanged(panel, 'data-as-size', asString(props.size, 'normal'));
        setAttrIfChanged(panel, 'role', kind === 'dialog' ? 'dialog' : kind === 'menu' ? 'menu' : 'region');
        if (kind === 'dialog') {
          setAttrIfChanged(panel, 'aria-modal', 'true');
          setAttrIfChanged(panel, 'tabindex', '-1');
        } else {
          setAttrIfChanged(panel, 'aria-modal', null);
          setAttrIfChanged(panel, 'tabindex', null);
        }
        const overlayName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(panel, 'aria-label', overlayName || kind);
        const wasOpen = rec.overlayWasOpen;
        panel.hidden = !open;
        const firstChild = node.children[0];
        const restChildren = node.children.slice(1);
        reconcileChildren(anchor, firstChild ? [firstChild] : [], seenKeys, rec);
        reconcileChildren(panel, restChildren, seenKeys, rec);
        if (kind === 'dialog') {
          if (open && !wasOpen) {
            const prev = getActiveElement();
            rec.overlayReturnFocus = isHtmlElementNode(prev) ? prev : null;
            scheduleFocus(() => {
              if (!panel.isConnected || panel.hidden) return;
              const focusables = Array.from(panel.querySelectorAll('*')).filter((c) =>
                isInteractiveSelector(c, panel),
              ) as HTMLElement[];
              if (focusables.length > 0) {
                focusables[0]!.focus();
              } else {
                panel.focus();
              }
            });
          } else if (!open && wasOpen) {
            const ret = rec.overlayReturnFocus;
            rec.overlayReturnFocus = null;
            if (ret && ret.isConnected) {
              ret.focus();
            }
          }
        }
        rec.overlayWasOpen = open;
        break;
      }
      case 'divider': {
        setAttrIfChanged(el, 'role', 'separator');
        break;
      }
      case 'text': {
        const role = asString(props.role, 'body');
        const tone = asString(props.tone, 'normal');
        const raw = resolveTextFromNode(node, '/props/text', props.text);
        const text = role === 'mono' ? revealBidiControls(raw) : raw;
        setAttrIfChanged(el, 'data-as-text-role', role);
        setAttrIfChanged(el, 'data-as-text-tone', tone);
        setAttrIfChanged(el, 'dir', role === 'mono' || role === 'number' ? 'ltr' : 'auto');
        if (typeof props.lines === 'number' && props.lines > 0) {
          setAttrIfChanged(el, 'data-as-lines', String(props.lines));
          el.style.setProperty('--as-line-clamp', String(props.lines));
        } else {
          setAttrIfChanged(el, 'data-as-lines', null);
          el.style.removeProperty('--as-line-clamp');
        }
        setTextIfChanged(el, text);
        break;
      }
      case 'markdown': {
        const raw = resolveTextFromNode(node, '/props/text', props.text);
        setAttrIfChanged(el, 'data-as-streaming', props.streaming === true ? 'true' : null);
        const cacheKey = `${optionsRevision}:${raw}`;
        if (rec.lastMarkdownKey !== cacheKey) {
          renderSafeMarkdown(doc, el, raw, {
            imagePolicy: options.imagePolicy,
            onOpenLink: options.onOpenLink
              ? (href) => options.onOpenLink?.(href, node.key)
              : undefined,
            onDiagnostic: (code, detail) => emitDiagnostic({ code, nodeKey: node.key, detail }),
          });
          rec.lastMarkdownKey = cacheKey;
        }
        break;
      }
      case 'code': {
        const raw = asString(props.text);
        const lang = asString(props.language);
        const langEl = rec.refs.lang as HTMLElement;
        const copyBtn = rec.refs.copyBtn as HTMLButtonElement;
        const pre = rec.refs.pre as HTMLElement;
        const codeEl = rec.refs.code as HTMLElement;
        rec.lastRawCode = raw;
        setTextIfChanged(langEl, lang);
        langEl.hidden = !lang;
        copyBtn.hidden = props.copyable !== true;
        setAttrIfChanged(pre, 'data-as-wrap', props.wrap === true ? 'true' : null);
        if (props.ansi === true) {
          emitUnsupportedOnce(rec, 'code.ansi');
        }
        setAttrIfChanged(codeEl, 'data-language', lang || null);
        setTextIfChanged(codeEl, revealBidiControls(raw));
        break;
      }
      case 'image': {
        const frame = rec.refs.frame as HTMLElement;
        const alt = resolveTextFromNode(node, '/props/alt', props.alt) || resolveTextFromNode(node, '/name', node.name) || 'Image';
        const safeUrl = resolveSafeMediaUrl(props.asset, options.imagePolicy);
        const fit = asString(props.fit, 'contain');
        const ratio = typeof props.ratio === 'number' && Number.isFinite(props.ratio) && props.ratio > 0 ? props.ratio : null;
        const marks = Array.isArray(props.marks) ? props.marks.map(asRecord) : [];
        const regionObj = props.region ? asRecord(props.region) : null;
        const markLabels = marks.map((m, idx) =>
          resolveTextFromNode(node, `/props/marks/${idx}/label`, m.label) || asString(m.id),
        );
        const sig = JSON.stringify({ safeUrl, alt, fit, ratio, region: regionObj, marks, markLabels });

        if (ratio !== null) {
          frame.style.aspectRatio = String(ratio);
        } else {
          frame.style.removeProperty('aspect-ratio');
        }
        setAttrIfChanged(frame, 'data-as-region', regionObj ? 'true' : null);

        if (rec.imageSignature === sig) {
          break;
        }
        rec.imageSignature = sig;

        if (rec.imageMarksCleanup) {
          rec.imageMarksCleanup();
          rec.imageMarksCleanup = null;
        }

        if (safeUrl) {
          let img = rec.refs.img as HTMLImageElement | undefined;
          if (!img || img.parentElement !== frame) {
            while (frame.firstChild) {
              frame.removeChild(frame.firstChild);
            }
            img = doc.createElement('img');
            img.className = 'as-image-el';
            img.setAttribute('loading', 'lazy');
            img.setAttribute('referrerpolicy', 'no-referrer');
            frame.appendChild(img);
            rec.refs.img = img;
          }
          setAttrIfChanged(img, 'src', safeUrl);
          setAttrIfChanged(img, 'alt', alt);
          setAttrIfChanged(img, 'data-as-fit', fit);

          // Render region overlay / crop indicator if present
          let regionEl = rec.refs.regionEl as HTMLElement | undefined;
          if (regionObj && typeof regionObj.kind === 'string') {
            if (!regionEl || regionEl.parentElement !== frame) {
              regionEl = doc.createElement('div');
              regionEl.className = 'as-image-region';
              regionEl.setAttribute('aria-hidden', 'true');
              frame.appendChild(regionEl);
              rec.refs.regionEl = regionEl;
            }
            const rKind = regionObj.kind;
            setAttrIfChanged(regionEl, 'data-as-region-kind', rKind);
            if (rKind === 'box') {
              const x = clamp01(asNumber(regionObj.x, 0)) * 100;
              const y = clamp01(asNumber(regionObj.y, 0)) * 100;
              const w = clamp01(asNumber(regionObj.w, 1)) * 100;
              const h = clamp01(asNumber(regionObj.h, 1)) * 100;
              regionEl.style.left = `${x}%`;
              regionEl.style.top = `${y}%`;
              regionEl.style.width = `${w}%`;
              regionEl.style.height = `${h}%`;
              img.style.objectPosition = `${x + w / 2}% ${y + h / 2}%`;
            } else if (rKind === 'point') {
              const x = clamp01(asNumber(regionObj.x, 0.5)) * 100;
              const y = clamp01(asNumber(regionObj.y, 0.5)) * 100;
              regionEl.style.left = `${x}%`;
              regionEl.style.top = `${y}%`;
              regionEl.style.width = '12px';
              regionEl.style.height = '12px';
              img.style.objectPosition = `${x}% ${y}%`;
            } else {
              emitUnsupportedOnce(rec, `image.region.${rKind}`);
            }
          } else if (regionEl) {
            regionEl.remove();
            delete rec.refs.regionEl;
            img.style.removeProperty('object-position');
          } else {
            img.style.removeProperty('object-position');
          }

          // Render interactive image marks with swap guard and place positioning
          let marksLayer = rec.refs.marksLayer as HTMLElement | undefined;
          if (marks.length > 0) {
            if (!marksLayer || marksLayer.parentElement !== frame) {
              marksLayer = doc.createElement('div');
              marksLayer.className = 'as-image-marks';
              frame.appendChild(marksLayer);
              rec.refs.marksLayer = marksLayer;
            }
            while (marksLayer.firstChild) marksLayer.removeChild(marksLayer.firstChild);
            const markDisposers: (() => void)[] = [];
            for (let idx = 0; idx < marks.length; idx++) {
              const m = marks[idx]!;
              const mid = asString(m.id);
              const mlabel = markLabels[idx] || mid;
              const mbtn = doc.createElement('button');
              mbtn.type = 'button';
              mbtn.className = 'as-image-mark';
              mbtn.setAttribute('data-as-mark-id', mid);
              mbtn.setAttribute('data-as-mark-state', m.state === 'dashed' ? 'dashed' : 'normal');
              if (m.selected === true) {
                mbtn.setAttribute('data-as-selected', 'true');
                mbtn.setAttribute('aria-pressed', 'true');
              }
              mbtn.setAttribute('aria-label', mlabel);
              mbtn.textContent = mlabel;

              const place = m.place ? asRecord(m.place) : null;
              if (place && place.kind === 'region') {
                const shape = asRecord(place.shape);
                if (shape.kind === 'point') {
                  mbtn.style.left = `${clamp01(asNumber(shape.x, 0)) * 100}%`;
                  mbtn.style.top = `${clamp01(asNumber(shape.y, 0)) * 100}%`;
                  mbtn.setAttribute('data-as-place-kind', 'region:point');
                } else if (shape.kind === 'box') {
                  mbtn.style.left = `${clamp01(asNumber(shape.x, 0)) * 100}%`;
                  mbtn.style.top = `${clamp01(asNumber(shape.y, 0)) * 100}%`;
                  mbtn.style.width = `${clamp01(asNumber(shape.w, 0)) * 100}%`;
                  mbtn.style.height = `${clamp01(asNumber(shape.h, 0)) * 100}%`;
                  mbtn.setAttribute('data-as-place-kind', 'region:box');
                } else if (typeof shape.kind === 'string') {
                  emitUnsupportedOnce(rec, `image.mark.place.shape.${shape.kind}`);
                }
              } else if (place && typeof place.kind === 'string' && place.kind !== 'whole') {
                emitUnsupportedOnce(rec, `image.mark.place.${place.kind}`);
              }

              const onPointerDown = () => captureAction(rec, 'mark');
              const onKeyDown = (ev: KeyboardEvent) => {
                if (ev.repeat) return;
                if (ev.key === 'Enter' || ev.key === ' ') {
                  captureAction(rec, 'mark');
                }
              };
              const onClick = () => {
                fireActions(rec, 'mark', mid, true);
              };
              mbtn.addEventListener('pointerdown', onPointerDown);
              mbtn.addEventListener('keydown', onKeyDown);
              mbtn.addEventListener('click', onClick);
              markDisposers.push(() => {
                mbtn.removeEventListener('pointerdown', onPointerDown);
                mbtn.removeEventListener('keydown', onKeyDown);
                mbtn.removeEventListener('click', onClick);
              });
              marksLayer.appendChild(mbtn);
            }
            rec.imageMarksCleanup = () => {
              for (const fn of markDisposers) fn();
            };
          } else if (marksLayer) {
            marksLayer.remove();
            delete rec.refs.marksLayer;
          }
        } else {
          delete rec.refs.img;
          delete rec.refs.regionEl;
          delete rec.refs.marksLayer;
          while (frame.firstChild) {
            frame.removeChild(frame.firstChild);
          }
          const fallback = doc.createElement('div');
          fallback.className = 'as-media-blocked';
          fallback.setAttribute('role', 'img');
          fallback.setAttribute('aria-label', alt);
          fallback.textContent = `Image blocked: ${alt}`;
          frame.appendChild(fallback);
          emitDiagnostic({
            code: 'blocked_image',
            nodeKey: node.key,
            detail: asString(props.asset),
          });
        }
        break;
      }
      case 'icon': {
        const tone = normalizeTone(props.tone);
        setAttrIfChanged(el, 'data-as-tone', tone);
        const iconName = props.icon;
        if (rec.lastPropValue !== iconName) {
          while (el.firstChild) {
            el.removeChild(el.firstChild);
          }
          const { svg, known } = createSvgIcon(doc, iconName);
          el.appendChild(svg);
          if (!known) {
            emitDiagnostic({
              code: 'unknown_icon',
              nodeKey: node.key,
              detail: asString(iconName),
            });
          }
          rec.lastPropValue = iconName;
        }
        const label = resolveTextFromNode(node, '/name', node.name) || null;
        setAttrIfChanged(el, 'aria-label', label);
        setAttrIfChanged(el, 'aria-hidden', label ? null : 'true');
        if (label) {
          setAttrIfChanged(el, 'role', 'img');
        }
        break;
      }
      case 'media': {
        const kind = props.kind === 'audio' ? 'audio' : 'video';
        const safeUrl = resolveSafeMediaUrl(props.asset, options.imagePolicy);
        const safePoster =
          kind === 'video' && props.poster
            ? resolveSafeMediaUrl(props.poster, options.imagePolicy)
            : null;
        const safeCaptions = props.captions
          ? resolveSafeMediaUrl(props.captions, options.imagePolicy)
          : null;
        const rangeObj = props.range ? asRecord(props.range) : null;
        const rangeStart = rangeObj && typeof rangeObj.start === 'number' && Number.isFinite(rangeObj.start) ? rangeObj.start : null;
        const rangeEnd = rangeObj && typeof rangeObj.end === 'number' && Number.isFinite(rangeObj.end) ? rangeObj.end : null;
        const label = resolveTextFromNode(node, '/name', node.name) || (kind === 'audio' ? 'Audio' : 'Video');
        const sig = JSON.stringify({ kind, safeUrl, safePoster, safeCaptions, rangeStart, rangeEnd, label });

        if (rec.mediaSignature === sig) {
          break;
        }
        rec.mediaSignature = sig;

        if (rec.mediaRangeCleanup) {
          rec.mediaRangeCleanup();
          rec.mediaRangeCleanup = null;
        }

        if (safeUrl) {
          let mediaEl = rec.refs.mediaEl as HTMLMediaElement | undefined;
          if (!mediaEl || mediaEl.tagName.toLowerCase() !== kind || mediaEl.parentElement !== el) {
            while (el.firstChild) {
              el.removeChild(el.firstChild);
            }
            mediaEl = doc.createElement(kind) as HTMLMediaElement;
            mediaEl.className = 'as-media-el';
            mediaEl.setAttribute('controls', '');
            el.appendChild(mediaEl);
            rec.refs.mediaEl = mediaEl;
          }
          if (mediaEl.getAttribute('src') !== safeUrl) {
            mediaEl.setAttribute('src', safeUrl);
          }
          setAttrIfChanged(mediaEl, 'aria-label', label);
          if (kind === 'video') {
            setAttrIfChanged(mediaEl, 'poster', safePoster);
          }
          setAttrIfChanged(mediaEl, 'data-as-range-start', rangeStart !== null ? String(rangeStart) : null);
          setAttrIfChanged(mediaEl, 'data-as-range-end', rangeEnd !== null ? String(rangeEnd) : null);

          if (rangeStart !== null || rangeEnd !== null) {
            const startSec = rangeStart !== null ? Math.max(0, rangeStart / 1000) : 0;
            const endSec = rangeEnd !== null ? Math.max(startSec, rangeEnd / 1000) : null;
            try {
              mediaEl.currentTime = startSec;
            } catch {
              // Some environments disallow setting currentTime before loadedmetadata
            }
            const onLoadedMetadata = () => {
              if (rangeStart !== null && mediaEl!.currentTime < startSec) {
                mediaEl!.currentTime = startSec;
              }
            };
            const onTimeUpdate = () => {
              if (endSec !== null && mediaEl!.currentTime >= endSec) {
                if (typeof mediaEl!.pause === 'function') {
                  mediaEl!.pause();
                }
                mediaEl!.currentTime = endSec;
              }
            };
            mediaEl.addEventListener('loadedmetadata', onLoadedMetadata);
            mediaEl.addEventListener('timeupdate', onTimeUpdate);
            rec.mediaRangeCleanup = () => {
              mediaEl?.removeEventListener('loadedmetadata', onLoadedMetadata);
              mediaEl?.removeEventListener('timeupdate', onTimeUpdate);
            };
          }

          // Reconcile captions track
          const existingTrack = mediaEl.querySelector('track[kind="captions"]');
          if (safeCaptions) {
            if (existingTrack) {
              setAttrIfChanged(existingTrack, 'src', safeCaptions);
            } else {
              const track = doc.createElement('track');
              track.setAttribute('kind', 'captions');
              track.setAttribute('src', safeCaptions);
              mediaEl.appendChild(track);
            }
          } else if (existingTrack) {
            existingTrack.remove();
          }
        } else {
          delete rec.refs.mediaEl;
          while (el.firstChild) {
            el.removeChild(el.firstChild);
          }
          const fallback = doc.createElement('div');
          fallback.className = 'as-media-blocked';
          fallback.textContent = `Media blocked: ${label}`;
          el.appendChild(fallback);
          emitDiagnostic({
            code: 'blocked_image',
            nodeKey: node.key,
            detail: asString(props.asset),
          });
        }
        break;
      }
      case 'badge': {
        const tone = normalizeTone(props.tone);
        setAttrIfChanged(el, 'data-as-tone', tone);
        const raw = props.value;
        const max = typeof props.max === 'number' ? props.max : undefined;
        const display =
          typeof raw === 'number' && max !== undefined && raw > max ? `${max}+` : asString(raw);
        setTextIfChanged(rec.refs.label as Element, display);
        break;
      }
      case 'status': {
        const resolvedCustomText = resolveTextFromNode(node, '/props/text', props.text);
        const meta = resolveStatusMeta(props.kind, props.value, resolvedCustomText || props.text, props.tone);
        setAttrIfChanged(el, 'role', node.announce ? 'status' : null);
        setAttrIfChanged(el, 'data-as-tone', meta.tone);
        setAttrIfChanged(el, 'data-as-status-value', asString(props.value));
        setAttrIfChanged(el, 'data-as-status-unknown', meta.unknown ? 'true' : null);

        const mark = rec.refs.mark as HTMLElement;
        if (rec.lastPropValue !== `${meta.shape}:${meta.tone}`) {
          while (mark.firstChild) {
            mark.removeChild(mark.firstChild);
          }
          mark.appendChild(createStatusMarkSvg(doc, meta.shape));
          rec.lastPropValue = `${meta.shape}:${meta.tone}`;
        }

        const showLabel = props.label !== false;
        const textEl = rec.refs.text as HTMLElement;
        textEl.hidden = !showLabel;
        setTextIfChanged(textEl, meta.label);
        setAttrIfChanged(el, 'aria-label', meta.label);

        const diagEl = rec.refs.diag as HTMLElement;
        diagEl.hidden = !meta.unknown;
        if (meta.unknown) {
          emitDiagnostic({
            code: 'unknown_status',
            nodeKey: node.key,
            detail: asString(props.value),
          });
        }
        break;
      }
      case 'avatar': {
        const actor = asRecord(props.actor);
        const kind = asString(actor.kind, 'human');
        const name = asString(actor.name, 'Unknown');
        setAttrIfChanged(el, 'data-as-actor-kind', kind);
        setAttrIfChanged(el, 'aria-label', `${name} (${kind})`);
        const badge = rec.refs.badge as HTMLElement;
        const safeAvatar = actor.avatar ? resolveSafeMediaUrl(actor.avatar, options.imagePolicy) : null;
        if (safeAvatar) {
          if (rec.lastPropValue !== safeAvatar) {
            while (badge.firstChild) badge.removeChild(badge.firstChild);
            const img = doc.createElement('img');
            img.src = safeAvatar;
            img.alt = name;
            img.className = 'as-avatar-img';
            img.setAttribute('referrerpolicy', 'no-referrer');
            badge.appendChild(img);
            rec.lastPropValue = safeAvatar;
          }
        } else {
          const initial = name.trim().slice(0, 1).toUpperCase() || '?';
          setTextIfChanged(badge, initial);
          rec.lastPropValue = initial;
        }
        setTextIfChanged(rec.refs.name as Element, name);
        break;
      }
      case 'link': {
        const rawLabel =
          resolveTextFromNode(node, '/props/label', props.label) || asString(props.href);
        const label = revealBidiControls(rawLabel);
        const safeHref = resolveSafeLinkUrl(props.href);
        if (rec.lastHref !== null && rec.lastHref !== (safeHref ?? null)) {
          rec.hrefChangedAt = Date.now();
        }
        rec.lastHref = safeHref ?? null;
        if (safeHref) {
          let anchor = rec.refs.anchor as HTMLAnchorElement | undefined;
          if (!anchor) {
            while (el.firstChild) el.removeChild(el.firstChild);
            anchor = doc.createElement('a');
            anchor.className = 'as-link';
            anchor.setAttribute('rel', 'noopener noreferrer');
            const captureLinkPress = () => {
              captureAction(rec, 'open');
              rec.capturedHref = anchor!.getAttribute('href');
              rec.capturedHrefActive = true;
            };
            const onPointerDown = () => captureLinkPress();
            const onKeyDown = (ev: KeyboardEvent) => {
              if (ev.repeat) return;
              if (ev.key === 'Enter' || ev.key === ' ') {
                captureLinkPress();
              }
            };
            const onClick = (ev: MouseEvent) => {
              const currentHref = anchor!.getAttribute('href');
              const hadCapturedHref = rec.capturedHrefActive;
              const capturedHref = rec.capturedHref;
              rec.capturedHrefActive = false;
              rec.capturedHref = null;

              const hadCapturedAction =
                rec.captured !== null && rec.captured.active && rec.captured.eventName === 'open';
              const actionSwapped =
                hadCapturedAction && rec.captured!.signature !== rec.actionSignature;
              const hrefSwapped = hadCapturedHref && capturedHref !== currentHref;

              if (actionSwapped || hrefSwapped) {
                ev.preventDefault();
                if (actionSwapped) {
                  fireActions(rec, 'open', null, true);
                } else {
                  rec.captured = null;
                  emitDiagnostic({
                    code: 'action_swapped',
                    nodeKey: rec.key,
                    detail: 'Link href changed before release.',
                  });
                }
                return;
              }

              const cooldown = options.actionSwapCooldownMs ?? 250;
              const actionCooling =
                cooldown > 0 && rec.actionChangedAt > 0 && Date.now() - rec.actionChangedAt < cooldown;
              const hrefCooling =
                cooldown > 0 && rec.hrefChangedAt > 0 && Date.now() - rec.hrefChangedAt < cooldown;
              if (actionCooling || hrefCooling) {
                ev.preventDefault();
                rec.captured = null;
                emitDiagnostic({
                  code: 'action_cooldown',
                  nodeKey: rec.key,
                  detail: 'Link navigation ignored during swap cooldown.',
                });
                return;
              }

              if (options.onOpenLink && currentHref) {
                ev.preventDefault();
                options.onOpenLink(currentHref, node.key);
              }
              fireActions(rec, 'open', null, true);
            };
            anchor.addEventListener('pointerdown', onPointerDown);
            anchor.addEventListener('keydown', onKeyDown);
            anchor.addEventListener('click', onClick);
            rec.cleanup.push(() => {
              anchor?.removeEventListener('pointerdown', onPointerDown);
              anchor?.removeEventListener('keydown', onKeyDown);
              anchor?.removeEventListener('click', onClick);
            });
            el.appendChild(anchor);
            rec.refs.anchor = anchor;
          }
          setAttrIfChanged(anchor, 'href', safeHref);
          setTextIfChanged(anchor, label);
          setAttrIfChanged(el, 'data-as-link-blocked', null);
        } else {
          delete rec.refs.anchor;
          while (el.firstChild) el.removeChild(el.firstChild);
          const span = doc.createElement('span');
          span.className = 'as-link-blocked';
          span.textContent = label;
          el.appendChild(span);
          setAttrIfChanged(el, 'data-as-link-blocked', 'true');
          if (props.href !== undefined && props.href !== null) {
            emitDiagnostic({
              code: 'unsafe_url',
              nodeKey: node.key,
              detail: asString(props.href),
            });
          }
        }
        break;
      }
      case 'progress': {
        const done = asNumber(props.done, 0);
        const failed = asNumber(props.failed, 0);
        const total = typeof props.total === 'number' && props.total > 0 ? props.total : done + failed;
        const unit = asString(props.unit);
        const safeTotal = total > 0 ? total : 1;
        const donePct = Math.min(100, Math.max(0, (done / safeTotal) * 100));
        const failedPct = Math.min(100 - donePct, Math.max(0, (failed / safeTotal) * 100));

        const parts = [`${done}`];
        if (typeof props.total === 'number') {
          parts[0] = `${done} of ${props.total}`;
        }
        if (unit) {
          parts[0] = `${parts[0]} ${unit}`;
        }
        if (failed > 0) {
          parts.push(`${failed} failed`);
        }
        const label = parts.join(', ');
        const progressName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(el, 'aria-valuemin', '0');
        setAttrIfChanged(el, 'aria-valuemax', String(safeTotal));
        setAttrIfChanged(el, 'aria-valuenow', String(done));
        setAttrIfChanged(el, 'aria-label', progressName || label);
        (rec.refs.fill as HTMLElement).style.width = `${donePct}%`;
        (rec.refs.failedFill as HTMLElement).style.width = `${failedPct}%`;

        const limitMarker = rec.refs.limitMarker as HTMLElement | undefined;
        if (typeof props.limit === 'number' && Number.isFinite(props.limit)) {
          setAttrIfChanged(el, 'data-as-limit', String(props.limit));
          const limitPct = Math.min(100, Math.max(0, (props.limit / safeTotal) * 100));
          (rec.refs.track as HTMLElement).style.setProperty('--as-progress-limit', `${limitPct}%`);
          if (limitMarker) {
            limitMarker.hidden = false;
            limitMarker.style.left = `${limitPct}%`;
          }
        } else {
          setAttrIfChanged(el, 'data-as-limit', null);
          (rec.refs.track as HTMLElement).style.removeProperty('--as-progress-limit');
          if (limitMarker) {
            limitMarker.hidden = true;
          }
        }

        const rawParts = Array.isArray(props.parts) ? props.parts.map(asRecord) : [];
        const partsWrap = rec.refs.partsWrap as HTMLElement | undefined;
        if (rawParts.length > 0) {
          setAttrIfChanged(el, 'data-as-parts', String(rawParts.length));
          if (partsWrap) {
            partsWrap.hidden = false;
            while (partsWrap.firstChild) partsWrap.removeChild(partsWrap.firstChild);
            rawParts.forEach((p, idx) => {
              const pid = asString(p.id, String(idx));
              const plabel = resolveTextFromNode(node, `/props/parts/${idx}/label`, p.label) || pid;
              const pval = asNumber(p.value, 0);
              const chip = doc.createElement('span');
              chip.className = 'as-progress-part';
              chip.setAttribute('data-as-part-id', pid);
              chip.textContent = `${plabel}: ${pval}${unit ? ` ${unit}` : ''}`;
              partsWrap.appendChild(chip);
            });
          }
        } else {
          setAttrIfChanged(el, 'data-as-parts', null);
          if (partsWrap) {
            partsWrap.hidden = true;
            while (partsWrap.firstChild) partsWrap.removeChild(partsWrap.firstChild);
          }
        }
        setTextIfChanged(rec.refs.label as Element, label);
        break;
      }
      case 'sparkline': {
        const values = Array.isArray(props.values)
          ? props.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
          : [];
        const tone = normalizeTone(props.tone);
        setAttrIfChanged(el, 'data-as-tone', tone);
        const unit = asString(props.unit);
        const summary =
          values.length > 0
            ? `${values.length} points, latest ${values[values.length - 1]}${unit ? ` ${unit}` : ''}`
            : 'No data';
        const sparkName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(el, 'aria-label', sparkName || summary);
        const polyline = rec.refs.polyline as SVGPolylineElement;
        if (values.length === 0) {
          setAttrIfChanged(polyline, 'points', '');
        } else {
          let min = values[0]!;
          let max = values[0]!;
          for (let i = 1; i < values.length; i++) {
            const v = values[i]!;
            if (v < min) min = v;
            if (v > max) max = v;
          }
          const span = max - min || 1;
          const maxPoints = 512;
          const step = values.length > maxPoints ? (values.length - 1) / (maxPoints - 1) : 1;
          const count = values.length > maxPoints ? maxPoints : values.length;
          const ptsArr = new Array<string>(count);
          for (let k = 0; k < count; k++) {
            const idx = values.length > maxPoints ? Math.round(k * step) : k;
            const v = values[idx]!;
            const x = count === 1 ? 50 : (k / (count - 1)) * 100;
            const y = 20 - ((v - min) / span) * 16;
            ptsArr[k] = `${x.toFixed(1)},${y.toFixed(1)}`;
          }
          setAttrIfChanged(polyline, 'points', ptsArr.join(' '));
        }
        break;
      }
      case 'table': {
        const columns = Array.isArray(props.columns) ? props.columns.map(asRecord) : [];
        const rows = Array.isArray(props.rows) ? props.rows.map(asRecord) : [];
        const sortObj = props.sort ? asRecord(props.sort) : null;
        const sortCol = sortObj ? asString(sortObj.column) : '';
        const sortDir = sortObj && (sortObj.direction === 'down' || sortObj.direction === 'up') ? sortObj.direction : 'up';
        rec.tableSort = sortCol ? { column: sortCol, direction: sortDir } : null;

        const thead = rec.refs.thead as HTMLElement;
        const tbody = rec.refs.tbody as HTMLElement;
        const table = rec.refs.table as HTMLElement;
        const tableName = resolveTextFromNode(node, '/name', node.name);
        setAttrIfChanged(table, 'aria-label', tableName || 'Data table');

        // Reconcile thead row and column <th> elements in place by column id (delegated listeners on <table>)
        let headRow = thead.firstElementChild as HTMLTableRowElement | null;
        if (!headRow) {
          headRow = doc.createElement('tr');
          thead.appendChild(headRow);
        }
        const existingThById = new Map<string, HTMLTableCellElement>();
        for (const cell of Array.from(headRow.children)) {
          if (hasTag(cell, 'th') || hasTag(cell, 'td')) {
            const cid = cell.getAttribute('data-as-col-id');
            if (cid !== null) {
              existingThById.set(cid, cell as HTMLTableCellElement);
            }
          }
        }
        const desiredThs: HTMLTableCellElement[] = [];
        let hasSortableCol = false;
        columns.forEach((col, colIdx) => {
          const colId = asString(col.id);
          const colLabel = resolveTextFromNode(node, `/props/columns/${colIdx}/label`, col.label) || colId;
          const sortable = col.sortable === true;
          if (sortable) hasSortableCol = true;
          let th = existingThById.get(colId);
          if (!th) {
            th = doc.createElement('th');
            th.scope = 'col';
            th.setAttribute('data-as-col-id', colId);
          }
          setTextIfChanged(th, colLabel);
          setAttrIfChanged(th, 'data-as-align', col.align === 'end' ? 'end' : null);
          setAttrIfChanged(th, 'data-as-sortable', sortable ? 'true' : null);
          setAttrIfChanged(th, 'data-as-interactive', sortable ? 'true' : null);
          if (sortable) {
            setAttrIfChanged(th, 'tabindex', '0');
            if (th.className !== 'as-table-sortable') th.className = 'as-table-sortable';
            const ariaSort =
              sortCol === colId ? (sortDir === 'down' ? 'descending' : 'ascending') : 'none';
            setAttrIfChanged(th, 'aria-sort', ariaSort);
          } else {
            setAttrIfChanged(th, 'tabindex', null);
            if (th.className) th.className = '';
            setAttrIfChanged(th, 'aria-sort', null);
          }
          desiredThs.push(th);
        });
        const desiredThSet = new Set<Node>(desiredThs);
        for (const child of Array.from(headRow.childNodes)) {
          if (!desiredThSet.has(child)) headRow.removeChild(child);
        }
        for (let i = 0; i < desiredThs.length; i++) {
          const desired = desiredThs[i]!;
          if (headRow.childNodes[i] !== desired) {
            headRow.insertBefore(desired, headRow.childNodes[i] ?? null);
          }
        }

        // Reconcile tbody: either data `rows` OR child rows (`node.children`)
        const isPressableTable = Boolean(rec.on?.press);
        if (rows.length > 0 || node.children.length === 0) {
          const existingTrById = new Map<string, HTMLTableRowElement>();
          for (const child of Array.from(tbody.children)) {
            if (hasTag(child, 'tr')) {
              const rid = child.getAttribute('data-as-row-id');
              if (rid !== null) {
                existingTrById.set(rid, child as HTMLTableRowElement);
              }
            }
          }
          const desiredTrs: HTMLTableRowElement[] = [];
          let firstCell: HTMLTableCellElement | null = null;
          let hasZeroCellTabStop = false;
          for (const row of rows) {
            const rowId = asString(row.id);
            let tr = existingTrById.get(rowId);
            if (!tr) {
              tr = doc.createElement('tr');
              tr.setAttribute('data-as-row-id', rowId);
            }
            setAttrIfChanged(tr, 'data-as-tone', row.tone ? normalizeTone(row.tone) : null);
            const cells = asRecord(row.cells);
            const existingCellByCol = new Map<string, HTMLTableCellElement>();
            for (const cell of Array.from(tr.children)) {
              if (hasTag(cell, 'th') || hasTag(cell, 'td')) {
                const cid = cell.getAttribute('data-as-col-id');
                if (cid !== null) existingCellByCol.set(cid, cell as HTMLTableCellElement);
              }
            }
            const desiredCells: HTMLTableCellElement[] = [];
            columns.forEach((col, cIdx) => {
              const colId = asString(col.id);
              const desiredTag = cIdx === 0 ? 'th' : 'td';
              let cell = existingCellByCol.get(colId);
              if (!cell || cell.tagName.toLowerCase() !== desiredTag) {
                cell = doc.createElement(desiredTag) as HTMLTableCellElement;
                cell.setAttribute('data-as-col-id', colId);
                cell.setAttribute('data-as-table-cell', 'true');
                cell.setAttribute('tabindex', '-1');
                cell.setAttribute('dir', 'auto');
                if (cIdx === 0) {
                  cell.setAttribute('scope', 'row');
                }
              }
              setAttrIfChanged(cell, 'data-as-interactive', isPressableTable ? 'true' : null);
              setAttrIfChanged(cell, 'data-as-align', col.align === 'end' ? 'end' : null);
              setTextIfChanged(cell, asString(cells[colId]));
              if (!firstCell) firstCell = cell;
              if (cell.getAttribute('tabindex') === '0') hasZeroCellTabStop = true;
              desiredCells.push(cell);
            });
            const desiredCellSet = new Set<Node>(desiredCells);
            for (const c of Array.from(tr.childNodes)) {
              if (!desiredCellSet.has(c)) tr.removeChild(c);
            }
            for (let i = 0; i < desiredCells.length; i++) {
              const desired = desiredCells[i]!;
              if (tr.childNodes[i] !== desired) {
                tr.insertBefore(desired, tr.childNodes[i] ?? null);
              }
            }
            desiredTrs.push(tr);
          }
          const desiredTrSet = new Set<Node>(desiredTrs);
          for (const child of Array.from(tbody.childNodes)) {
            if (!desiredTrSet.has(child)) tbody.removeChild(child);
          }
          for (let i = 0; i < desiredTrs.length; i++) {
            const desired = desiredTrs[i]!;
            if (tbody.childNodes[i] !== desired) {
              tbody.insertBefore(desired, tbody.childNodes[i] ?? null);
            }
          }
          // Ensure pressable tables without sortable columns have a reachable keyboard tab stop
          if (isPressableTable && !hasSortableCol && !hasZeroCellTabStop && firstCell) {
            setAttrIfChanged(firstCell, 'tabindex', '0');
          }
        } else {
          // Child rows mode: each child of table is a row, each child of that row is a cell
          const existingTrByKey = new Map<string, HTMLTableRowElement>();
          for (const child of Array.from(tbody.children)) {
            if (hasTag(child, 'tr')) {
              const rkey = child.getAttribute('data-as-row-key');
              if (rkey !== null) existingTrByKey.set(rkey, child as HTMLTableRowElement);
            }
          }
          const desiredTrs: HTMLTableRowElement[] = [];
          let firstCell: HTMLTableCellElement | null = null;
          let hasZeroCellTabStop = false;
          for (const rowNode of node.children) {
            seenKeys.add(rowNode.key);
            let tr = existingTrByKey.get(rowNode.key);
            if (!tr) {
              tr = doc.createElement('tr');
              tr.setAttribute('data-as-row-key', rowNode.key);
              tr.setAttribute('data-as-row-id', rowNode.row?.id ?? rowNode.key);
            }
            const cellNodes = rowNode.children.length > 0 ? rowNode.children : [rowNode];
            const desiredCells: HTMLTableCellElement[] = [];
            cellNodes.forEach((cellNode, cIdx) => {
              const col = columns[cIdx];
              const colId = col ? asString(col.id) : String(cIdx);
              const desiredTag = cIdx === 0 ? 'th' : 'td';
              let td = tr!.children[cIdx] as HTMLTableCellElement | undefined;
              if (!td || td.tagName.toLowerCase() !== desiredTag) {
                td = doc.createElement(desiredTag) as HTMLTableCellElement;
                if (cIdx === 0) td.setAttribute('scope', 'row');
                td.setAttribute('data-as-table-cell', 'true');
                td.setAttribute('tabindex', '-1');
              }
              setAttrIfChanged(td, 'data-as-col-id', colId);
              setAttrIfChanged(td, 'data-as-interactive', isPressableTable ? 'true' : null);
              if (col?.align === 'end') {
                setAttrIfChanged(td, 'data-as-align', 'end');
              }
              const cellRec = reconcileNode(cellNode, seenKeys);
              if (td.firstChild !== cellRec.el) {
                while (td.firstChild) td.removeChild(td.firstChild);
                td.appendChild(cellRec.el);
              }
              if (!firstCell) firstCell = td;
              if (td.getAttribute('tabindex') === '0') hasZeroCellTabStop = true;
              desiredCells.push(td);
            });
            const desiredCellSet = new Set<Node>(desiredCells);
            for (const c of Array.from(tr.childNodes)) {
              if (!desiredCellSet.has(c)) tr.removeChild(c);
            }
            for (let i = 0; i < desiredCells.length; i++) {
              const desired = desiredCells[i]!;
              if (tr.childNodes[i] !== desired) {
                tr.insertBefore(desired, tr.childNodes[i] ?? null);
              }
            }
            desiredTrs.push(tr);
          }
          const desiredTrSet = new Set<Node>(desiredTrs);
          for (const child of Array.from(tbody.childNodes)) {
            if (!desiredTrSet.has(child)) tbody.removeChild(child);
          }
          for (let i = 0; i < desiredTrs.length; i++) {
            const desired = desiredTrs[i]!;
            if (tbody.childNodes[i] !== desired) {
              tbody.insertBefore(desired, tbody.childNodes[i] ?? null);
            }
          }
          if (isPressableTable && !hasSortableCol && !hasZeroCellTabStop && firstCell) {
            setAttrIfChanged(firstCell, 'tabindex', '0');
          }
        }
        break;
      }
      case 'time': {
        let display = '';
        let dateTime: string | null = null;
        if (typeof props.at === 'string' && props.at) {
          display = props.at;
          dateTime = props.at;
        } else if (typeof props.ms === 'number') {
          display = formatDuration(props.ms);
        } else if (typeof props.since === 'string' && props.since) {
          display = `Since ${props.since}`;
          dateTime = props.since;
        } else if (typeof props.until === 'string' && props.until) {
          display = `Until ${props.until}`;
          dateTime = props.until;
        }
        setAttrIfChanged(el, 'datetime', dateTime);
        setTextIfChanged(el, display);
        break;
      }
      case 'button': {
        const btn = el as HTMLButtonElement;
        const kind = asString(props.kind, 'normal');
        const resolvedLabel = resolveTextFromNode(node, '/props/label', props.label);
        const resolvedName = resolveTextFromNode(node, '/name', node.name);
        const label = resolvedLabel || resolvedName;
        const blankLabel = label.trim().length === 0;
        const iconOnly = props.iconOnly === true;
        const locked = props.locked === true;
        const busy = props.busy === true;
        const incompleteBlocked = !surfaceComplete && hasMutateAction(node.on);
        const reason = locked ? resolveTextFromNode(node, '/props/reason', props.reason) : '';
        if (props.pick) {
          emitUnsupportedOnce(rec, 'button.pick');
        }

        if (blankLabel) {
          emitDiagnostic({
            code: 'blank_button_label',
            nodeKey: node.key,
            detail: 'Button has no resolved label and has been disabled.',
          });
        }

        setAttrIfChanged(btn, 'data-as-kind', kind);
        setAttrIfChanged(btn, 'data-as-icon-only', iconOnly ? 'true' : null);
        setAttrIfChanged(btn, 'data-as-pick', props.pick ? 'true' : null);
        btn.disabled = locked || blankLabel || incompleteBlocked;
        setAttrIfChanged(btn, 'aria-busy', busy ? 'true' : null);
        setAttrIfChanged(
          btn,
          'aria-pressed',
          typeof props.pressed === 'boolean' ? String(props.pressed) : null,
        );
        setAttrIfChanged(btn, 'aria-current', props.current === true ? 'true' : null);
        setAttrIfChanged(
          btn,
          'aria-label',
          iconOnly ? (resolvedName || label || null) : resolvedName || null,
        );

        const iconSlot = rec.refs.iconSlot as HTMLElement;
        if (props.icon) {
          iconSlot.hidden = false;
          if (rec.lastPropValue !== props.icon) {
            while (iconSlot.firstChild) iconSlot.removeChild(iconSlot.firstChild);
            const { svg, known } = createSvgIcon(doc, props.icon);
            iconSlot.appendChild(svg);
            if (!known) {
              emitDiagnostic({ code: 'unknown_icon', nodeKey: node.key, detail: asString(props.icon) });
            }
            rec.lastPropValue = props.icon;
          }
        } else {
          iconSlot.hidden = true;
        }

        const labelEl = rec.refs.label as HTMLElement;
        labelEl.hidden = iconOnly;
        setTextIfChanged(labelEl, label);

        const lockReasonEl = rec.refs.lockReason as HTMLElement;
        lockReasonEl.hidden = !reason;
        if (reason) {
          setTextIfChanged(lockReasonEl, reason);
        }

        const childrenWrap = rec.refs.childrenWrap as HTMLElement;
        if (kind === 'row' && node.children.length > 0) {
          childrenWrap.hidden = false;
          reconcileChildren(childrenWrap, node.children, seenKeys, rec);
        } else {
          childrenWrap.hidden = true;
        }
        break;
      }
      case 'field': {
        patchFieldControl(rec, node, props);
        break;
      }
      case 'toggle': {
        const input = rec.refs.input as HTMLInputElement;
        const style = asString(props.style, 'switch');
        const locked = props.locked === true || (!surfaceComplete && hasMutateAction(node.on));
        const on = props.on === true;
        const labelText =
          resolveTextFromNode(node, '/props/label', props.label) ||
          resolveTextFromNode(node, '/name', node.name);

        setAttrIfChanged(el, 'data-as-toggle-style', style);
        input.disabled = locked;
        setAttrIfChanged(input, 'role', style === 'switch' ? 'switch' : 'checkbox');
        // Always sync toggle to authoritative server state, even while focused (handles refused toggles)
        rec.lastPropValue = on;
        if (input.checked !== on) {
          input.checked = on;
        }
        setAttrIfChanged(input, 'aria-checked', String(input.checked));
        setAttrIfChanged(input, 'aria-label', labelText || 'Toggle');
        setTextIfChanged(rec.refs.label as Element, resolveTextFromNode(node, '/props/label', props.label));
        const lockEl = rec.refs.lockEl as HTMLElement;
        const reason = props.locked === true ? resolveTextFromNode(node, '/props/reason', props.reason) : '';
        lockEl.hidden = !reason;
        if (reason) {
          setTextIfChanged(lockEl, reason);
        }
        break;
      }
      case 'select': {
        patchSelect(rec, node, props);
        break;
      }
      case 'slider': {
        const input = rec.refs.input as HTMLInputElement;
        const min = asNumber(props.min, 0);
        const max = asNumber(props.max, 100);
        const step = asNumber(props.step, 1);
        const value = asNumber(props.value, min);
        const unit = asString(props.unit);
        const label = resolveTextFromNode(node, '/name', node.name);
        const locked = props.locked === true || (!surfaceComplete && hasMutateAction(node.on));

        setAttrIfChanged(el, 'data-as-unit', unit || null);
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.disabled = locked;
        if (getActiveElement() !== input) {
          input.value = String(value);
        }
        setAttrIfChanged(input, 'aria-label', label || 'Slider');
        const labelEl = rec.refs.label as HTMLLabelElement;
        labelEl.hidden = !label;
        if (label) {
          setTextIfChanged(labelEl, label);
        }
        setTextIfChanged(rec.refs.readout as Element, unit ? `${input.value} ${unit}` : input.value);
        break;
      }
    }

    // Render expanded component template body if present
    if (node.body) {
      let bodySlot = rec.refs.templateBody as HTMLElement | undefined;
      if (!bodySlot) {
        bodySlot = doc.createElement('div');
        bodySlot.className = 'as-template-body';
        el.appendChild(bodySlot);
        rec.refs.templateBody = bodySlot;
      }
      reconcileChildren(bodySlot, [node.body], seenKeys, rec);
    }
  };

  const reconcileNode = (node: Resolved, seenKeys: Set<string>): NodeRecord => {
    seenKeys.add(node.key);
    const effectiveType = node.unknown ? 'group' : node.type;
    let rec = records.get(node.key);
    if (!rec || rec.type !== effectiveType) {
      if (rec) {
        destroyRecord(rec);
      }
      rec = createRecord(node);
    }
    patchRecord(rec, node, seenKeys);
    return rec;
  };

  const render = (tree: Resolved | null, updateOpts?: SurfaceRenderUpdateOptions) => {
    if (updateOpts && Object.prototype.hasOwnProperty.call(updateOpts, 'page')) {
      pageData = updateOpts.page ? { ...updateOpts.page } : {};
    }
    if (updateOpts?.complete !== undefined) {
      surfaceComplete = updateOpts.complete;
    }
    banner.hidden = surfaceComplete;
    if (!surfaceComplete) {
      emitDiagnostic({ code: 'incomplete_surface', nodeKey: tree?.key ?? '' });
    }

    const seenKeys = new Set<string>();
    if (tree) {
      const rootRec = reconcileNode(tree, seenKeys);
      if (mountSlot.firstChild !== rootRec.el) {
        mountSlot.insertBefore(rootRec.el, mountSlot.firstChild);
      }
      while (mountSlot.childNodes.length > 1) {
        if (mountSlot.lastChild) {
          mountSlot.removeChild(mountSlot.lastChild);
        }
      }
    } else {
      while (mountSlot.firstChild) {
        mountSlot.removeChild(mountSlot.firstChild);
      }
    }

    for (const [key, rec] of Array.from(records.entries())) {
      if (!seenKeys.has(key)) {
        destroyRecord(rec);
      }
    }

    if (pendingFocus.length > 0) {
      const fns = pendingFocus.splice(0, pendingFocus.length);
      if (root.isConnected) {
        for (const fn of fns) {
          fn();
        }
      } else {
        queueMicrotask(() => {
          if (root.isConnected) {
            for (const fn of fns) {
              fn();
            }
          }
        });
      }
    }
  };

  return {
    element: root,
    render,
    update: render,
    setOptions(next: WebRendererOptionsUpdate) {
      const prevImagePolicy = options.imagePolicy;
      const prevOnOpenLink = options.onOpenLink;
      const merged: Record<string, unknown> = { ...options };
      for (const [k, v] of Object.entries(next)) {
        if (v === undefined) {
          delete merged[k];
        } else {
          merged[k] = v;
        }
      }
      options = merged as unknown as WebRendererOptions;
      if (options.imagePolicy !== prevImagePolicy || options.onOpenLink !== prevOnOpenLink) {
        optionsRevision += 1;
      }
      if (Object.prototype.hasOwnProperty.call(next, 'page')) {
        pageData = next.page ? { ...next.page } : {};
      }
      applyRootAttrs();
    },
    destroy() {
      root.removeEventListener('keydown', onSurfaceKeyDown);
      for (const rec of Array.from(records.values())) {
        destroyRecord(rec);
      }
      root.remove();
    },
  };
}

/**
 * Convenience helper to mount a resolved surface tree into a host container element.
 */
export function mountSurface(
  container: HTMLElement,
  tree: Resolved | null,
  options: WebRendererOptions,
): SurfaceWebRenderer {
  const renderer = createSurfaceRenderer(options);
  container.appendChild(renderer.element);
  renderer.render(tree, options.page ? { page: options.page } : undefined);
  return renderer;
}
