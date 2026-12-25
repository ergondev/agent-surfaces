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
  readonly page?: Record<string, unknown>;
  readonly complete?: boolean;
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
  on: Record<string, Action[]> | undefined;
  actionSignature: string;
  actionChangedAt: number;
  captured: CapturedPress | null;
  lastPropValue: unknown;
  lastMarkdownKey: string | null;
  lastRawCode: string;
  disclosureLastPropOpen: boolean | undefined;
  overlayWasOpen: boolean;
  overlayReturnFocus: HTMLElement | null;
  fieldAutoFocused: boolean;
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

const INTERACTIVE_DESCENDANT_SELECTOR =
  'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="option"], [role="slider"]';

const ALLOWED_SELECT_VIEWS = new Set(['menu', 'list', 'segments', 'cards']);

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
    if (typeof globalThis.getComputedStyle === 'function') {
      try {
        const cs = globalThis.getComputedStyle(cur);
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
  const tag = el.tagName.toLowerCase();
  if (tag === 'button' || tag === 'input' || tag === 'textarea' || tag === 'select') {
    return !(el as HTMLButtonElement).disabled;
  }
  if (tag === 'a' && el.hasAttribute('href')) {
    return true;
  }
  const tabIndex = el.getAttribute('tabindex');
  return tabIndex === '0';
}

function isFromNestedInteractive(target: EventTarget | null, container: Element): boolean {
  if (!target || !(target instanceof Element) || target === container) {
    return false;
  }
  const match = target.closest(INTERACTIVE_DESCENDANT_SELECTOR);
  return match !== null && match !== container && container.contains(match);
}

function isTextInputLike(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || (target as HTMLElement).isContentEditable === true;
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
  let actionCounter = 0;
  let optionsRevision = 0;
  const instanceId = `as${++rendererInstanceCounter}`;

  const makeScopedId = (prefix: string, rawKey: string): string =>
    `${instanceId}-${prefix}-${rawKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const getActiveElement = (): Element | null => getActiveElementInRoot(root, doc);

  const resolveTextFromNode = (node: Resolved, path: string, rawValue: unknown): string => {
    if (typeof rawValue === 'string' && rawValue.length > 0) {
      return rawValue;
    }
    const entry = node.texts?.find((t) => t.at === path);
    if (!entry) {
      return asString(rawValue);
    }
    if (options.resolveMessage) {
      const resolved = options.resolveMessage(entry.key, entry.args);
      if (typeof resolved === 'string' && resolved.length > 0) {
        return resolved;
      }
    }
    if (options.messages && Object.prototype.hasOwnProperty.call(options.messages, entry.key)) {
      const template = options.messages[entry.key];
      if (typeof template === 'string' && template.length > 0) {
        if (entry.args && typeof entry.args === 'object' && !Array.isArray(entry.args)) {
          return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, k: string) => {
            if (Object.prototype.hasOwnProperty.call(entry.args, k)) {
              return asString((entry.args as Record<string, unknown>)[k]);
            }
            return match;
          });
        }
        return template;
      }
    }
    return '';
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

  const nextActionId = (): string => {
    if (options.actionIdFactory) {
      return options.actionIdFactory();
    }
    actionCounter += 1;
    return `act-${actionCounter}`;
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
    const currentActions = rec.on?.[eventName];
    const captured = rec.captured;
    rec.captured = null;

    if (requireSameCaptured && captured && captured.active && captured.eventName === eventName) {
      if (captured.signature !== rec.actionSignature) {
        emitDiagnostic({
          code: 'action_swapped',
          nodeKey: rec.key,
          detail: `Action for ${eventName} changed before release.`,
        });
        return null;
      }
      // Press was captured when no action existed: never fall back to a later action
      if (!captured.actions || captured.actions.length === 0) {
        return null;
      }
    }

    const actionsToRun =
      captured && captured.active && captured.eventName === eventName
        ? captured.actions
        : currentActions;
    if (!actionsToRun || actionsToRun.length === 0) {
      return null;
    }

    const cooldown = options.actionSwapCooldownMs ?? 250;
    if (cooldown > 0 && rec.actionChangedAt > 0 && Date.now() - rec.actionChangedAt < cooldown) {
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
    if (rec.on !== undefined && nextSig !== rec.actionSignature) {
      rec.actionChangedAt = Date.now();
    }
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
      // Place elements before anchorEl in order directly before anchorEl
      for (let i = 0; i < focusedIdx; i++) {
        const desired = nextEls[i]!;
        if (desired.parentNode !== container || container.childNodes[i] !== desired) {
          container.insertBefore(desired, anchorEl);
        }
      }
      // Place elements after anchorEl in order after anchorEl
      let refNode: Node | null = anchorEl.nextSibling;
      for (let i = focusedIdx + 1; i < nextEls.length; i++) {
        const desired = nextEls[i]!;
        if (refNode === desired) {
          refNode = desired.nextSibling;
        } else {
          container.insertBefore(desired, refNode);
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
      if (isFromNestedInteractive(ev.target, listEl)) {
        const target = ev.target as Element;
        const directItem = Array.from(listEl.children).find((c) => c === target || c.contains(target));
        if (!directItem || target !== directItem) {
          return;
        }
      }
      captureAction(rec, 'select');
    };

    const onClick = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      const items = Array.from(listEl.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement,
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
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      // Do not steal navigation or editing keys from nested inputs/textareas/selects
      if (isTextInputLike(target)) {
        return;
      }
      const items = Array.from(listEl.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement,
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
          nextItem.setAttribute('tabindex', '0');
          if (currentItem && currentItem !== nextItem) {
            currentItem.setAttribute('tabindex', '-1');
          }
          nextItem.focus();
        }
      } else if ((ev.key === 'Enter' || ev.key === ' ') && currentItem) {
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
        // Non-native interactive elements (e.g. clickable card with role="button") need explicit activation
        const tag = el.tagName.toLowerCase();
        if (tag !== 'button' && tag !== 'a' && el.getAttribute('role') === 'button') {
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
        el.appendChild(track);
        const label = doc.createElement('span');
        label.className = 'as-progress-label';
        el.appendChild(label);
        refs.track = track;
        refs.fill = fill;
        refs.failedFill = failedFill;
        refs.label = label;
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
      on: node.on,
      actionSignature: actionSignatureOf(node.on),
      actionChangedAt: 0,
      captured: null,
      lastPropValue: undefined,
      lastMarkdownKey: null,
      lastRawCode: '',
      disclosureLastPropOpen: undefined,
      overlayWasOpen: false,
      overlayReturnFocus: null,
      fieldAutoFocused: false,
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
          ev.preventDefault();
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
        setAttrIfChanged(input, 'aria-checked', String(input.checked));
        fireActions(rec, 'change', input.checked, true);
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
      const onKeyDown = (ev: KeyboardEvent) => {
        if (
          ev.key !== 'ArrowRight' &&
          ev.key !== 'ArrowLeft' &&
          ev.key !== 'ArrowDown' &&
          ev.key !== 'ArrowUp'
        ) {
          return;
        }
        const cell = (ev.target as HTMLElement | null)?.closest('td, th') as HTMLElement | null;
        if (!cell) return;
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
          targetCell.setAttribute('tabindex', '0');
          cell.setAttribute('tabindex', '-1');
          targetCell.focus();
        }
      };
      table.addEventListener('keydown', onKeyDown);
      rec.cleanup.push(() => table.removeEventListener('keydown', onKeyDown));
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
    if (!existing || existing.tagName.toLowerCase() !== desiredTag) {
      const previousValue = existing ? existing.value : undefined;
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
      rec.cleanup.push(() => {
        control.removeEventListener('input', onInput);
        control.removeEventListener('change', onChange);
        control.removeEventListener('blur', onBlur);
        control.removeEventListener('keydown', onKeyDown);
      });

      // Seed newly created control with previous draft or incoming prop value
      if (previousValue !== undefined) {
        control.value = previousValue;
      } else {
        control.value = incomingValue;
        rec.lastPropValue = incomingValue;
      }

      inputWrap.appendChild(control);
      rec.refs.control = control;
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
    if (labelText) {
      labelEl.hidden = false;
      setTextIfChanged(labelEl, labelText);
      setAttrIfChanged(control, 'aria-label', null);
    } else {
      labelEl.hidden = true;
      setAttrIfChanged(control, 'aria-label', asString(props.placeholder, 'Input field'));
    }

    setAttrIfChanged(control, 'placeholder', typeof props.placeholder === 'string' ? props.placeholder : null);
    setAttrIfChanged(control, 'dir', 'auto');

    if (kind === 'number') {
      setAttrIfChanged(control, 'min', props.min !== undefined ? String(props.min) : null);
      setAttrIfChanged(control, 'max', props.max !== undefined ? String(props.max) : null);
      setAttrIfChanged(control, 'step', props.step !== undefined ? String(props.step) : null);
    }

    const locked = props.locked === true || (!surfaceComplete && hasMutateAction(node.on));
    control.disabled = locked;
    const errorEl = rec.refs.errorEl as HTMLElement;
    const errorMsg = typeof props.error === 'string' ? props.error : '';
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
    const reason = props.locked === true && typeof props.reason === 'string' ? props.reason : '';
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

    // Critical: preserve typed text when the control is focused, and only record lastPropValue when applied
    const isFocused = getActiveElement() === control;
    if (!isFocused && (newlyCreated || incomingValue !== rec.lastPropValue)) {
      if (control.value !== incomingValue) {
        control.value = incomingValue;
      }
      rec.lastPropValue = incomingValue;
      if (isDirty) {
        rec.el.removeAttribute('data-as-dirty');
      }
    }

    // Auto-focus once when `focus: true` is requested
    if (props.focus === true && !rec.fieldAutoFocused && !control.disabled) {
      rec.fieldAutoFocused = true;
      control.focus();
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

      // Reconcile option elements in place
      const existingOpts = Array.from(selectEl.options);
      const isFocused = getActiveElement() === selectEl;
      for (let i = 0; i < optionsList.length; i++) {
        const opt = optionsList[i]!;
        const id = asString(opt.id);
        const label = asString(opt.label, id);
        let optEl = existingOpts[i];
        if (!optEl) {
          optEl = doc.createElement('option');
          selectEl.appendChild(optEl);
        }
        if (optEl.value !== id) optEl.value = id;
        setTextIfChanged(optEl, label);
        optEl.disabled = opt.locked === true;
        const shouldSelect = selected.includes(id);
        if (optEl.selected !== shouldSelect && !isFocused) {
          optEl.selected = shouldSelect;
        }
      }
      while (selectEl.options.length > optionsList.length) {
        selectEl.remove(selectEl.options.length - 1);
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
        if (child instanceof HTMLButtonElement) {
          const cid = child.getAttribute('data-as-option-id');
          if (cid !== null) {
            existingById.set(cid, child);
          }
        }
      }

      const desiredBtns: HTMLButtonElement[] = [];
      for (const opt of optionsList) {
        const id = asString(opt.id);
        const label = asString(opt.label, id);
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
        setAttrIfChanged(el, 'aria-label', typeof node.name === 'string' ? node.name : null);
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
        setAttrIfChanged(el, 'aria-label', typeof node.name === 'string' ? node.name : null);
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

        setAttrIfChanged(el, 'role', ariaRole);
        setAttrIfChanged(el, 'data-as-selection', selectionMode);
        setAttrIfChanged(el, 'data-as-movable', rec.listMovable ? 'true' : null);
        setAttrIfChanged(el, 'aria-label', typeof node.name === 'string' ? node.name : null);
        if (selectionMode === 'many') {
          setAttrIfChanged(el, 'aria-multiselectable', 'true');
        } else {
          setAttrIfChanged(el, 'aria-multiselectable', null);
        }
        reconcileChildren(el, node.children, seenKeys, rec);
        const selectedIds = new Set(selectedArr);
        let hasZeroTabStop = false;
        const childEls: HTMLElement[] = [];
        for (let i = 0; i < node.children.length; i++) {
          const child = node.children[i]!;
          const childEl = el.children[i] as HTMLElement | undefined;
          if (!childEl) continue;
          childEls.push(childEl);
          const rowId = child.row?.id ?? child.key;
          setAttrIfChanged(childEl, 'data-as-row-id', rowId);
          // Do not overwrite native <button> role with a generic listitem role
          const isNativeButton = childEl.tagName.toLowerCase() === 'button';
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
        setAttrIfChanged(el, 'aria-label', typeof node.name === 'string' ? node.name : null);
        if (rec.on?.press) {
          setAttrIfChanged(el, 'role', 'button');
          setAttrIfChanged(el, 'tabindex', '0');
          setAttrIfChanged(el, 'aria-pressed', selected ? 'true' : 'false');
        } else {
          setAttrIfChanged(el, 'role', null);
          setAttrIfChanged(el, 'tabindex', null);
          setAttrIfChanged(el, 'aria-pressed', null);
        }
        reconcileChildren(el, node.children, seenKeys, rec);
        break;
      }
      case 'group': {
        const label = typeof props.label === 'string' ? props.label : typeof node.name === 'string' ? node.name : '';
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
        setAttrIfChanged(tablist, 'aria-label', typeof node.name === 'string' ? node.name : 'Tabs');

        // Reconcile tab buttons in place by item id so focus is preserved across updates
        const existingTabs = new Map<string, HTMLButtonElement>();
        for (const child of Array.from(tablist.children)) {
          if (child instanceof HTMLButtonElement) {
            const tid = child.getAttribute('data-as-tab-id');
            if (tid !== null) {
              existingTabs.set(tid, child);
            }
          }
        }

        const desiredTabs: HTMLButtonElement[] = [];
        items.forEach((item) => {
          const id = asString(item.id);
          const label = asString(item.label, id);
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
            const onClick = () => {
              fireActions(rec, 'change', id, false);
            };
            const onKeyDown = (ev: KeyboardEvent) => {
              if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'Home' || ev.key === 'End') {
                ev.preventDefault();
                const allTabs = Array.from(tablist.children).filter(
                  (c): c is HTMLElement => c instanceof HTMLElement,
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
                    fireActions(rec, 'change', targetId, false);
                  }
                }
              }
            };
            btn.addEventListener('click', onClick);
            btn.addEventListener('keydown', onKeyDown);
            rec.tabCleanup.push(() => {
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
        Array.from(panels.children).forEach((child, idx) => {
          const item = items[idx];
          const itemId = item ? asString(item.id) : String(idx);
          const isActive = item ? itemId === activeId : idx === 0;
          setAttrIfChanged(child, 'role', 'tabpanel');
          setAttrIfChanged(child, 'id', makeScopedId('panel', `${node.key}_${itemId}`));
          setAttrIfChanged(child, 'aria-labelledby', makeScopedId('tab', `${node.key}_${itemId}`));
          (child as HTMLElement).hidden = !isActive;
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
        setAttrIfChanged(summary, 'aria-label', typeof node.name === 'string' ? node.name : null);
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
        setAttrIfChanged(panel, 'aria-label', typeof node.name === 'string' ? node.name : kind);
        const wasOpen = rec.overlayWasOpen;
        panel.hidden = !open;
        const firstChild = node.children[0];
        const restChildren = node.children.slice(1);
        reconcileChildren(anchor, firstChild ? [firstChild] : [], seenKeys, rec);
        reconcileChildren(panel, restChildren, seenKeys, rec);
        if (kind === 'dialog') {
          if (open && !wasOpen) {
            const prev = getActiveElement();
            rec.overlayReturnFocus = prev instanceof HTMLElement ? prev : null;
            const focusables = Array.from(panel.querySelectorAll('*')).filter((c) =>
              isInteractiveSelector(c, panel),
            ) as HTMLElement[];
            if (focusables.length > 0) {
              focusables[0]!.focus();
            } else {
              panel.focus();
            }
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
        const sig = JSON.stringify({ safeUrl, alt, fit, ratio, region: props.region ?? null, marks });

        if (ratio !== null) {
          frame.style.aspectRatio = String(ratio);
        } else {
          frame.style.removeProperty('aspect-ratio');
        }
        setAttrIfChanged(frame, 'data-as-region', props.region ? 'true' : null);

        if (rec.imageSignature === sig) {
          break;
        }
        rec.imageSignature = sig;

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

          // Render interactive image marks if present
          let marksLayer = rec.refs.marksLayer as HTMLElement | undefined;
          if (marks.length > 0) {
            if (!marksLayer || marksLayer.parentElement !== frame) {
              marksLayer = doc.createElement('div');
              marksLayer.className = 'as-image-marks';
              frame.appendChild(marksLayer);
              rec.refs.marksLayer = marksLayer;
            }
            while (marksLayer.firstChild) marksLayer.removeChild(marksLayer.firstChild);
            for (const m of marks) {
              const mid = asString(m.id);
              const mlabel = asString(m.label, mid);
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
              mbtn.addEventListener('click', () => {
                fireActions(rec, 'mark', mid, false);
              });
              marksLayer.appendChild(mbtn);
            }
          } else if (marksLayer) {
            marksLayer.remove();
            delete rec.refs.marksLayer;
          }
        } else {
          delete rec.refs.img;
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
        const label = typeof node.name === 'string' ? node.name : null;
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
        const rangeStart = rangeObj && typeof rangeObj.start === 'number' ? rangeObj.start : null;
        const rangeEnd = rangeObj && typeof rangeObj.end === 'number' ? rangeObj.end : null;
        const label = resolveTextFromNode(node, '/name', node.name) || (kind === 'audio' ? 'Audio' : 'Video');
        const sig = JSON.stringify({ kind, safeUrl, safePoster, safeCaptions, rangeStart, rangeEnd, label });

        if (rec.mediaSignature === sig) {
          break;
        }
        rec.mediaSignature = sig;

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
        const meta = resolveStatusMeta(props.kind, props.value, props.text, props.tone);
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
        if (safeHref) {
          let anchor = rec.refs.anchor as HTMLAnchorElement | undefined;
          if (!anchor) {
            while (el.firstChild) el.removeChild(el.firstChild);
            anchor = doc.createElement('a');
            anchor.className = 'as-link';
            anchor.setAttribute('rel', 'noopener noreferrer');
            const onPointerDown = () => captureAction(rec, 'open');
            const onKeyDown = (ev: KeyboardEvent) => {
              if (ev.repeat) return;
              if (ev.key === 'Enter' || ev.key === ' ') {
                captureAction(rec, 'open');
              }
            };
            const onClick = (ev: MouseEvent) => {
              const currentHref = anchor!.getAttribute('href');
              const hadCaptured = rec.captured !== null && rec.captured.active && rec.captured.eventName === 'open';
              const actionSwapped = hadCaptured && rec.captured!.signature !== rec.actionSignature;
              if (actionSwapped) {
                ev.preventDefault();
                fireActions(rec, 'open', null, true);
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
        setAttrIfChanged(el, 'aria-valuemin', '0');
        setAttrIfChanged(el, 'aria-valuemax', String(safeTotal));
        setAttrIfChanged(el, 'aria-valuenow', String(done));
        setAttrIfChanged(el, 'aria-label', asString(node.name, label));
        (rec.refs.fill as HTMLElement).style.width = `${donePct}%`;
        (rec.refs.failedFill as HTMLElement).style.width = `${failedPct}%`;
        if (typeof props.limit === 'number' && Number.isFinite(props.limit)) {
          setAttrIfChanged(el, 'data-as-limit', String(props.limit));
          const limitPct = Math.min(100, Math.max(0, (props.limit / safeTotal) * 100));
          (rec.refs.track as HTMLElement).style.setProperty('--as-progress-limit', `${limitPct}%`);
        } else {
          setAttrIfChanged(el, 'data-as-limit', null);
          (rec.refs.track as HTMLElement).style.removeProperty('--as-progress-limit');
        }
        const rawParts = Array.isArray(props.parts) ? props.parts.map(asRecord) : [];
        if (rawParts.length > 0) {
          setAttrIfChanged(el, 'data-as-parts', String(rawParts.length));
        } else {
          setAttrIfChanged(el, 'data-as-parts', null);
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
        setAttrIfChanged(el, 'aria-label', asString(node.name, summary));
        const polyline = rec.refs.polyline as SVGPolylineElement;
        if (values.length === 0) {
          setAttrIfChanged(polyline, 'points', '');
        } else {
          const min = Math.min(...values);
          const max = Math.max(...values);
          const span = max - min || 1;
          const pts = values
            .map((v, i) => {
              const x = values.length === 1 ? 50 : (i / (values.length - 1)) * 100;
              const y = 20 - ((v - min) / span) * 16;
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join(' ');
          setAttrIfChanged(polyline, 'points', pts);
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
        setAttrIfChanged(table, 'aria-label', typeof node.name === 'string' ? node.name : 'Data table');

        // Reconcile thead row and column <th> elements in place by column id
        let headRow = thead.firstElementChild as HTMLTableRowElement | null;
        if (!headRow) {
          headRow = doc.createElement('tr');
          thead.appendChild(headRow);
        }
        const existingThById = new Map<string, HTMLTableCellElement>();
        for (const cell of Array.from(headRow.children)) {
          if (cell instanceof HTMLTableCellElement) {
            const cid = cell.getAttribute('data-as-col-id');
            if (cid !== null) {
              existingThById.set(cid, cell);
            }
          }
        }
        const desiredThs: HTMLTableCellElement[] = [];
        for (const col of columns) {
          const colId = asString(col.id);
          const colLabel = asString(col.label, colId);
          const sortable = col.sortable === true;
          let th = existingThById.get(colId);
          if (!th) {
            th = doc.createElement('th');
            th.scope = 'col';
            th.setAttribute('data-as-col-id', colId);
            const triggerSort = () => {
              if (th!.getAttribute('data-as-sortable') !== 'true') return;
              const nextDir: 'up' | 'down' =
                rec.tableSort && rec.tableSort.column === colId && rec.tableSort.direction === 'up'
                  ? 'down'
                  : 'up';
              fireActions(rec, 'sort', { column: colId, direction: nextDir }, true);
            };
            const onPointerDown = () => {
              if (th!.getAttribute('data-as-sortable') === 'true') {
                captureAction(rec, 'sort');
              }
            };
            const onKeyDown = (ev: KeyboardEvent) => {
              if (th!.getAttribute('data-as-sortable') !== 'true') return;
              if (ev.repeat) return;
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                captureAction(rec, 'sort');
                triggerSort();
              }
            };
            const onClick = () => {
              triggerSort();
            };
            th.addEventListener('pointerdown', onPointerDown);
            th.addEventListener('keydown', onKeyDown);
            th.addEventListener('click', onClick);
            rec.tableCleanup.push(() => {
              th?.removeEventListener('pointerdown', onPointerDown);
              th?.removeEventListener('keydown', onKeyDown);
              th?.removeEventListener('click', onClick);
            });
          }
          setTextIfChanged(th, colLabel);
          setAttrIfChanged(th, 'data-as-align', col.align === 'end' ? 'end' : null);
          setAttrIfChanged(th, 'data-as-sortable', sortable ? 'true' : null);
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
        }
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
        if (rows.length > 0 || node.children.length === 0) {
          const existingTrById = new Map<string, HTMLTableRowElement>();
          for (const child of Array.from(tbody.children)) {
            if (child instanceof HTMLTableRowElement) {
              const rid = child.getAttribute('data-as-row-id');
              if (rid !== null) {
                existingTrById.set(rid, child);
              }
            }
          }
          const desiredTrs: HTMLTableRowElement[] = [];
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
              if (cell instanceof HTMLTableCellElement) {
                const cid = cell.getAttribute('data-as-col-id');
                if (cid !== null) existingCellByCol.set(cid, cell);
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
                cell.setAttribute('tabindex', '-1');
                cell.setAttribute('dir', 'auto');
                if (cIdx === 0) {
                  cell.setAttribute('scope', 'row');
                }
                const onPointerDown = () => captureAction(rec, 'press');
                const onKeyDown = (ev: KeyboardEvent) => {
                  if (ev.repeat) return;
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    captureAction(rec, 'press');
                    fireActions(rec, 'press', { row: rowId, column: colId }, true);
                  }
                };
                const onClick = () => {
                  fireActions(rec, 'press', { row: rowId, column: colId }, true);
                };
                cell.addEventListener('pointerdown', onPointerDown);
                cell.addEventListener('keydown', onKeyDown);
                cell.addEventListener('click', onClick);
                rec.tableCleanup.push(() => {
                  cell?.removeEventListener('pointerdown', onPointerDown);
                  cell?.removeEventListener('keydown', onKeyDown);
                  cell?.removeEventListener('click', onClick);
                });
              }
              setAttrIfChanged(cell, 'data-as-align', col.align === 'end' ? 'end' : null);
              setTextIfChanged(cell, asString(cells[colId]));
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
        } else {
          // Child rows mode: each child of table is a row, each child of that row is a cell
          const existingTrByKey = new Map<string, HTMLTableRowElement>();
          for (const child of Array.from(tbody.children)) {
            if (child instanceof HTMLTableRowElement) {
              const rkey = child.getAttribute('data-as-row-key');
              if (rkey !== null) existingTrByKey.set(rkey, child);
            }
          }
          const desiredTrs: HTMLTableRowElement[] = [];
          for (const rowNode of node.children) {
            seenKeys.add(rowNode.key);
            let tr = existingTrByKey.get(rowNode.key);
            if (!tr) {
              tr = doc.createElement('tr');
              tr.setAttribute('data-as-row-key', rowNode.key);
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
                td.setAttribute('tabindex', '-1');
              }
              setAttrIfChanged(td, 'data-as-col-id', colId);
              if (col?.align === 'end') {
                setAttrIfChanged(td, 'data-as-align', 'end');
              }
              const cellRec = reconcileNode(cellNode, seenKeys);
              if (td.firstChild !== cellRec.el) {
                while (td.firstChild) td.removeChild(td.firstChild);
                td.appendChild(cellRec.el);
              }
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
        const reason = locked && typeof props.reason === 'string' ? props.reason : '';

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
        if (input.checked !== on) {
          input.checked = on;
        }
        setAttrIfChanged(input, 'aria-checked', String(input.checked));
        setAttrIfChanged(input, 'aria-label', labelText || 'Toggle');
        setTextIfChanged(rec.refs.label as Element, resolveTextFromNode(node, '/props/label', props.label));
        const lockEl = rec.refs.lockEl as HTMLElement;
        const reason = props.locked === true && typeof props.reason === 'string' ? props.reason : '';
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
    if (updateOpts?.page) {
      pageData = { ...updateOpts.page };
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
  };

  return {
    element: root,
    render,
    update: render,
    setOptions(next: WebRendererOptionsUpdate) {
      const merged: Record<string, unknown> = { ...options };
      for (const [k, v] of Object.entries(next)) {
        if (v === undefined) {
          delete merged[k];
        } else {
          merged[k] = v;
        }
      }
      options = merged as unknown as WebRendererOptions;
      optionsRevision += 1;
      if (next.page) {
        pageData = { ...next.page };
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
