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
    | 'press_problem';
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

export interface WebRendererOptions {
  readonly surfaceId: string;
  readonly page?: Record<string, unknown>;
  readonly imagePolicy?: SurfaceImagePolicyOptions;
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

export interface SurfaceWebRenderer {
  readonly element: HTMLElement;
  render(tree: Resolved | null, update?: SurfaceRenderUpdateOptions): void;
  update(tree: Resolved | null, update?: SurfaceRenderUpdateOptions): void;
  setOptions(next: Partial<WebRendererOptions>): void;
  destroy(): void;
}

interface CapturedPress {
  readonly eventName: string;
  readonly actions: Action[];
  readonly signature: string;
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
  lastMarkdownText: string | null;
  childKeys: string[];
  cleanup: (() => void)[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? fallback : String(value);
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isInteractiveSelector(el: Element): boolean {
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
    if (!actions || actions.length === 0) {
      rec.captured = null;
      return;
    }
    rec.captured = {
      eventName,
      actions,
      signature: rec.actionSignature,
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

    if (requireSameCaptured && captured && captured.eventName === eventName) {
      if (captured.signature !== rec.actionSignature) {
        emitDiagnostic({
          code: 'action_swapped',
          nodeKey: rec.key,
          detail: `Action for ${eventName} changed before release.`,
        });
        return null;
      }
    }

    const actionsToRun =
      captured && captured.eventName === eventName ? captured.actions : currentActions;
    if (!actionsToRun || actionsToRun.length === 0) {
      return null;
    }

    const cooldown = options.actionSwapCooldownMs ?? 0;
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

    const dispatch: SurfacePressDispatch = {
      nodeKey: rec.key,
      eventName,
      actionId,
      time,
      value,
      events: result.events,
      back: result.back,
      problem: result.problem,
    };

    options.onEvent?.(dispatch);
    if (surfaceComplete && options.onAction) {
      for (const ev of result.events) {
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
    const focusables = Array.from(root.querySelectorAll('*')).filter(isInteractiveSelector) as HTMLElement[];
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
    for (const fn of rec.cleanup) {
      fn();
    }
    rec.cleanup.length = 0;
    records.delete(rec.key);
  };

  const applyCommonNodeAttrs = (rec: NodeRecord, node: Resolved) => {
    setAttrIfChanged(rec.el, 'data-as-key', node.key);
    setAttrIfChanged(rec.el, 'data-as-type', node.type);
    setAttrIfChanged(rec.el, 'data-as-density', node.density ?? null);
    setAttrIfChanged(rec.el, 'data-as-write', node.write ?? null);
    setAttrIfChanged(rec.el, 'data-as-first', node.first ? 'true' : null);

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

    for (let i = 0; i < nextEls.length; i++) {
      const desired = nextEls[i]!;
      if (container.childNodes[i] !== desired) {
        container.insertBefore(desired, container.childNodes[i] ?? null);
      }
    }

    while (container.childNodes.length > nextEls.length) {
      const extra = container.lastChild;
      if (extra) {
        container.removeChild(extra);
      } else {
        break;
      }
    }

    parentRec.childKeys = nextKeys;
  };

  const attachListKeyboard = (listEl: HTMLElement, rec: NodeRecord) => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      const items = Array.from(listEl.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement,
      );
      if (items.length === 0) return;

      const isTree = listEl.getAttribute('role') === 'tree';
      const currentItem = items.find((item) => item === target || item.contains(target));
      const idx = currentItem ? items.indexOf(currentItem) : -1;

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
          const focusTarget =
            isInteractiveSelector(nextItem) ? nextItem : nextItem;
          focusTarget.focus();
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
    listEl.addEventListener('keydown', onKeyDown);
    rec.cleanup.push(() => listEl.removeEventListener('keydown', onKeyDown));
  };

  const attachPressGuards = (el: HTMLElement, rec: NodeRecord, eventName: string, getValue: () => Json) => {
    const onPointerDown = () => {
      captureAction(rec, eventName);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        captureAction(rec, eventName);
      }
    };
    const onClick = () => {
      if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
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
        el.setAttribute('role', 'status');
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
      lastMarkdownText: null,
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
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggle();
        }
      };
      summary.addEventListener('click', toggle);
      summary.addEventListener('keydown', onKey);
      rec.cleanup.push(() => {
        summary.removeEventListener('click', toggle);
        summary.removeEventListener('keydown', onKey);
      });
    } else if (type === 'overlay') {
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          fireActions(rec, 'close', null, false);
        }
      };
      el.addEventListener('keydown', onKey);
      rec.cleanup.push(() => el.removeEventListener('keydown', onKey));
    } else if (type === 'toggle') {
      const input = refs.input as HTMLInputElement;
      const onChange = () => {
        fireActions(rec, 'change', input.checked, false);
      };
      input.addEventListener('change', onChange);
      rec.cleanup.push(() => input.removeEventListener('change', onChange));
    } else if (type === 'slider') {
      const input = refs.input as HTMLInputElement;
      const onInput = () => {
        const num = Number(input.value);
        const unit = asString(rec.el.getAttribute('data-as-unit'));
        setTextIfChanged(refs.readout as Element, unit ? `${num} ${unit}` : String(num));
        fireActions(rec, 'change', num, false);
      };
      const onCommit = () => {
        const num = Number(input.value);
        fireActions(rec, 'commit', num, false);
      };
      input.addEventListener('input', onInput);
      input.addEventListener('change', onCommit);
      rec.cleanup.push(() => {
        input.removeEventListener('input', onInput);
        input.removeEventListener('change', onCommit);
      });
    } else if (type === 'code') {
      const copyBtn = refs.copyBtn as HTMLButtonElement;
      const onCopy = () => {
        const text = (refs.code as Element).textContent ?? '';
        options.onCopy?.(text, rec.key);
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

    let control: HTMLInputElement | HTMLTextAreaElement;
    if (!existing || existing.tagName.toLowerCase() !== desiredTag) {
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
      const fieldId = `as-field-${node.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      control.id = fieldId;
      (rec.refs.label as HTMLLabelElement).setAttribute('for', fieldId);

      const parseVal = (): Json =>
        control.getAttribute('data-as-kind') === 'number' ? Number(control.value) : control.value;

      const onInput = () => {
        fireActions(rec, 'change', parseVal(), false);
      };
      const onChange = () => {
        fireActions(rec, 'commit', parseVal(), false);
      };
      const onKeyDown = (evt: Event) => {
        const ev = evt as KeyboardEvent;
        if (ev.key === 'Enter' && !isMultiline) {
          ev.preventDefault();
          fireActions(rec, 'submit', parseVal(), false);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          fireActions(rec, 'cancel', null, false);
        }
      };

      control.addEventListener('input', onInput);
      control.addEventListener('change', onChange);
      control.addEventListener('keydown', onKeyDown);
      rec.cleanup.push(() => {
        control.removeEventListener('input', onInput);
        control.removeEventListener('change', onChange);
        control.removeEventListener('keydown', onKeyDown);
      });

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
    const labelText = asString(node.name);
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

    const locked = props.locked === true;
    control.disabled = locked;
    const errorEl = rec.refs.errorEl as HTMLElement;
    const errorMsg = typeof props.error === 'string' ? props.error : '';
    if (errorMsg) {
      errorEl.hidden = false;
      setTextIfChanged(errorEl, errorMsg);
      setAttrIfChanged(control, 'aria-invalid', 'true');
    } else {
      errorEl.hidden = true;
      setAttrIfChanged(control, 'aria-invalid', null);
    }

    const lockEl = rec.refs.lockEl as HTMLElement;
    const reason = locked && typeof props.reason === 'string' ? props.reason : '';
    lockEl.hidden = !reason;
    if (reason) {
      setTextIfChanged(lockEl, reason);
    }

    // Critical: preserve typed text when the control is focused!
    const incomingValue = props.value === undefined || props.value === null ? '' : String(props.value);
    const isFocused = doc.activeElement === control;
    if (!isFocused && incomingValue !== rec.lastPropValue) {
      if (control.value !== incomingValue) {
        control.value = incomingValue;
      }
    }
    rec.lastPropValue = incomingValue;
  };

  const patchSelect = (rec: NodeRecord, node: Resolved, props: Record<string, unknown>) => {
    const el = rec.el;
    const view = asString(props.view, 'menu');
    const multiple = props.multiple === true;
    const locked = props.locked === true;
    const selected = Array.isArray(props.value) ? props.value.map(String) : [];
    const optionsList = Array.isArray(props.options) ? props.options.map(asRecord) : [];
    const accessibleName = asString(node.name, asString(props.label, 'Select'));

    setAttrIfChanged(el, 'data-as-view', view);
    setAttrIfChanged(el, 'aria-label', accessibleName);

    if (view === 'menu') {
      let selectEl = rec.refs.selectEl as HTMLSelectElement | undefined;
      if (!selectEl) {
        while (el.firstChild) {
          el.removeChild(el.firstChild);
        }
        selectEl = doc.createElement('select');
        selectEl.className = 'as-select-native';
        const onChange = () => {
          const vals = Array.from(selectEl!.selectedOptions).map((o) => o.value);
          fireActions(rec, 'change', vals, false);
        };
        selectEl.addEventListener('change', onChange);
        rec.cleanup.push(() => selectEl?.removeEventListener('change', onChange));
        el.appendChild(selectEl);
        rec.refs.selectEl = selectEl;
      }
      selectEl.multiple = multiple;
      selectEl.disabled = locked;
      setAttrIfChanged(selectEl, 'aria-label', accessibleName);

      // Reconcile option elements in place
      const existingOpts = Array.from(selectEl.options);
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
        if (optEl.selected !== shouldSelect && doc.activeElement !== selectEl) {
          optEl.selected = shouldSelect;
        }
      }
      while (selectEl.options.length > optionsList.length) {
        selectEl.remove(selectEl.options.length - 1);
      }
    } else {
      // list / segments / cards view
      setAttrIfChanged(el, 'role', multiple ? 'group' : 'radiogroup');
      while (el.firstChild) {
        el.removeChild(el.firstChild);
      }
      delete rec.refs.selectEl;
      for (const opt of optionsList) {
        const id = asString(opt.id);
        const label = asString(opt.label, id);
        const isSelected = selected.includes(id);
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `as-select-option as-select-option-${view}`;
        btn.disabled = locked || opt.locked === true;
        btn.setAttribute('role', multiple ? 'checkbox' : 'radio');
        btn.setAttribute('aria-checked', String(isSelected));
        btn.setAttribute('data-as-selected', String(isSelected));
        btn.textContent = label;
        btn.addEventListener('click', () => {
          const next = multiple
            ? isSelected
              ? selected.filter((s) => s !== id)
              : [...selected, id]
            : [id];
          fireActions(rec, 'change', next, false);
        });
        el.appendChild(btn);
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
        setAttrIfChanged(el, 'data-as-gap', asString(props.gap, 'medium'));
        setAttrIfChanged(el, 'data-as-min-width', asString(props.minWidth, 'medium'));
        if (cols > 0) {
          el.style.setProperty('--as-grid-cols', String(cols));
        } else {
          el.style.removeProperty('--as-grid-cols');
        }
        setAttrIfChanged(el, 'aria-label', typeof node.name === 'string' ? node.name : null);
        reconcileChildren(el, node.children, seenKeys, rec);
        break;
      }
      case 'list': {
        const roleProp = asString(props.role, 'list');
        const ariaRole = roleProp === 'options' ? 'listbox' : roleProp;
        setAttrIfChanged(el, 'role', ariaRole);
        setAttrIfChanged(el, 'data-as-selection', asString(props.selection, 'none'));
        setAttrIfChanged(el, 'aria-label', typeof node.name === 'string' ? node.name : null);
        if (props.selection === 'many') {
          setAttrIfChanged(el, 'aria-multiselectable', 'true');
        } else {
          setAttrIfChanged(el, 'aria-multiselectable', null);
        }
        reconcileChildren(el, node.children, seenKeys, rec);
        const selectedIds = new Set(Array.isArray(props.selected) ? props.selected.map(String) : []);
        for (let i = 0; i < node.children.length; i++) {
          const child = node.children[i]!;
          const childEl = el.children[i] as HTMLElement | undefined;
          if (!childEl) continue;
          const rowId = child.row?.id ?? child.key;
          if (ariaRole === 'tree') {
            setAttrIfChanged(childEl, 'role', 'treeitem');
          } else if (ariaRole === 'listbox') {
            setAttrIfChanged(childEl, 'role', 'option');
          } else if (ariaRole === 'menu') {
            setAttrIfChanged(childEl, 'role', 'menuitem');
          } else if (ariaRole === 'list') {
            setAttrIfChanged(childEl, 'role', 'listitem');
          }
          if (props.selection === 'one' || props.selection === 'many') {
            setAttrIfChanged(childEl, 'aria-selected', String(selectedIds.has(rowId)));
          }
          if (!childEl.hasAttribute('tabindex')) {
            setAttrIfChanged(childEl, 'tabindex', i === 0 ? '0' : '-1');
          }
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

        while (tablist.firstChild) {
          tablist.removeChild(tablist.firstChild);
        }
        items.forEach((item, idx) => {
          const id = asString(item.id);
          const label = asString(item.label, id);
          const isActive = id === activeId;
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'as-tab';
          btn.setAttribute('role', 'tab');
          btn.setAttribute('aria-selected', String(isActive));
          btn.setAttribute('tabindex', isActive ? '0' : '-1');
          btn.textContent =
            typeof item.count === 'number' ? `${label} (${item.count})` : label;
          btn.addEventListener('click', () => {
            fireActions(rec, 'change', id, false);
          });
          btn.addEventListener('keydown', (ev) => {
            if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'Home' || ev.key === 'End') {
              ev.preventDefault();
              const nextIdx =
                ev.key === 'Home'
                  ? 0
                  : ev.key === 'End'
                    ? items.length - 1
                    : ev.key === 'ArrowRight'
                      ? (idx + 1) % items.length
                      : (idx - 1 + items.length) % items.length;
              const targetTab = tablist.children[nextIdx] as HTMLElement | undefined;
              targetTab?.focus();
              const targetItem = items[nextIdx];
              if (targetItem) {
                fireActions(rec, 'change', asString(targetItem.id), false);
              }
            }
          });
          tablist.appendChild(btn);
        });

        reconcileChildren(panels, node.children, seenKeys, rec);
        Array.from(panels.children).forEach((child, idx) => {
          const item = items[idx];
          const isActive = item ? asString(item.id) === activeId : idx === 0;
          setAttrIfChanged(child, 'role', 'tabpanel');
          (child as HTMLElement).hidden = !isActive;
        });
        break;
      }
      case 'disclosure': {
        const isOpen = props.open === true;
        const summary = rec.refs.summary as HTMLElement;
        const content = rec.refs.content as HTMLElement;
        setAttrIfChanged(summary, 'aria-expanded', String(isOpen));
        setAttrIfChanged(summary, 'aria-label', typeof node.name === 'string' ? node.name : null);
        content.hidden = !isOpen;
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
        }
        setAttrIfChanged(panel, 'aria-label', typeof node.name === 'string' ? node.name : kind);
        panel.hidden = !open;
        const firstChild = node.children[0];
        const restChildren = node.children.slice(1);
        reconcileChildren(anchor, firstChild ? [firstChild] : [], seenKeys, rec);
        reconcileChildren(panel, restChildren, seenKeys, rec);
        break;
      }
      case 'divider': {
        setAttrIfChanged(el, 'role', 'separator');
        break;
      }
      case 'text': {
        const role = asString(props.role, 'body');
        const tone = asString(props.tone, 'normal');
        const raw = asString(props.text);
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
        const raw = asString(props.text);
        setAttrIfChanged(el, 'data-as-streaming', props.streaming === true ? 'true' : null);
        if (rec.lastMarkdownText !== raw) {
          renderSafeMarkdown(doc, el, raw, {
            imagePolicy: options.imagePolicy,
            onOpenLink: options.onOpenLink
              ? (href) => options.onOpenLink?.(href, node.key)
              : undefined,
          });
          rec.lastMarkdownText = raw;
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
        const alt = asString(props.alt, asString(node.name, 'Image'));
        const safeUrl = resolveSafeMediaUrl(props.asset, options.imagePolicy);
        while (frame.firstChild) {
          frame.removeChild(frame.firstChild);
        }
        if (safeUrl) {
          const img = doc.createElement('img');
          img.className = 'as-image-el';
          img.setAttribute('src', safeUrl);
          img.setAttribute('alt', alt);
          img.setAttribute('loading', 'lazy');
          img.setAttribute('referrerpolicy', 'no-referrer');
          img.setAttribute('data-as-fit', asString(props.fit, 'contain'));
          frame.appendChild(img);
        } else {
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
        const label = asString(node.name, kind === 'audio' ? 'Audio' : 'Video');
        while (el.firstChild) {
          el.removeChild(el.firstChild);
        }
        if (safeUrl) {
          const mediaEl = doc.createElement(kind);
          mediaEl.className = 'as-media-el';
          mediaEl.setAttribute('src', safeUrl);
          mediaEl.setAttribute('controls', '');
          mediaEl.setAttribute('aria-label', label);
          if (kind === 'video' && props.poster) {
            const safePoster = resolveSafeMediaUrl(props.poster, options.imagePolicy);
            if (safePoster) {
              mediaEl.setAttribute('poster', safePoster);
            }
          }
          el.appendChild(mediaEl);
        } else {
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
        const label = asString(props.label, asString(props.href));
        const safeHref = resolveSafeLinkUrl(props.href);
        if (safeHref) {
          let anchor = rec.refs.anchor as HTMLAnchorElement | undefined;
          if (!anchor) {
            while (el.firstChild) el.removeChild(el.firstChild);
            anchor = doc.createElement('a');
            anchor.className = 'as-link';
            anchor.setAttribute('rel', 'noopener noreferrer');
            anchor.addEventListener('click', (ev) => {
              const currentHref = anchor!.getAttribute('href');
              if (options.onOpenLink && currentHref) {
                ev.preventDefault();
                options.onOpenLink(currentHref, node.key);
              }
              fireActions(rec, 'open', null, false);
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
        const thead = rec.refs.thead as HTMLElement;
        const tbody = rec.refs.tbody as HTMLElement;
        const table = rec.refs.table as HTMLElement;
        setAttrIfChanged(table, 'aria-label', typeof node.name === 'string' ? node.name : 'Data table');

        while (thead.firstChild) thead.removeChild(thead.firstChild);
        const headRow = doc.createElement('tr');
        for (const col of columns) {
          const th = doc.createElement('th');
          th.scope = 'col';
          th.textContent = asString(col.label, asString(col.id));
          if (col.align === 'end') {
            th.setAttribute('data-as-align', 'end');
          }
          if (col.sortable === true) {
            th.setAttribute('tabindex', '0');
            th.className = 'as-table-sortable';
            th.addEventListener('click', () => {
              fireActions(rec, 'sort', { column: asString(col.id), direction: 'up' }, false);
            });
          }
          headRow.appendChild(th);
        }
        thead.appendChild(headRow);

        while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
        for (const row of rows) {
          const tr = doc.createElement('tr');
          const rowId = asString(row.id);
          if (row.tone) {
            tr.setAttribute('data-as-tone', normalizeTone(row.tone));
          }
          const cells = asRecord(row.cells);
          columns.forEach((col, cIdx) => {
            const colId = asString(col.id);
            const td = doc.createElement(cIdx === 0 ? 'th' : 'td');
            if (cIdx === 0) {
              td.setAttribute('scope', 'row');
            }
            if (col.align === 'end') {
              td.setAttribute('data-as-align', 'end');
            }
            td.setAttribute('tabindex', '-1');
            td.setAttribute('dir', 'auto');
            td.textContent = asString(cells[colId]);
            td.addEventListener('click', () => {
              fireActions(rec, 'press', { row: rowId, column: colId }, false);
            });
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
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
        const label = asString(props.label, asString(node.name));
        const iconOnly = props.iconOnly === true;
        const locked = props.locked === true;
        const busy = props.busy === true;
        const reason = locked && typeof props.reason === 'string' ? props.reason : '';

        setAttrIfChanged(btn, 'data-as-kind', kind);
        setAttrIfChanged(btn, 'data-as-icon-only', iconOnly ? 'true' : null);
        btn.disabled = locked;
        setAttrIfChanged(btn, 'aria-busy', busy ? 'true' : null);
        setAttrIfChanged(
          btn,
          'aria-pressed',
          typeof props.pressed === 'boolean' ? String(props.pressed) : null,
        );
        setAttrIfChanged(btn, 'aria-current', props.current === true ? 'true' : null);
        setAttrIfChanged(btn, 'aria-label', iconOnly ? asString(node.name, label) : typeof node.name === 'string' ? node.name : null);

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
        const locked = props.locked === true;
        const on = props.on === true;
        const labelText = asString(props.label, asString(node.name));

        setAttrIfChanged(el, 'data-as-toggle-style', style);
        input.disabled = locked;
        setAttrIfChanged(input, 'role', style === 'switch' ? 'switch' : 'checkbox');
        if (doc.activeElement !== input && input.checked !== on) {
          input.checked = on;
        }
        setAttrIfChanged(input, 'aria-checked', String(input.checked));
        setAttrIfChanged(input, 'aria-label', labelText || 'Toggle');
        setTextIfChanged(rec.refs.label as Element, asString(props.label));
        const lockEl = rec.refs.lockEl as HTMLElement;
        const reason = locked && typeof props.reason === 'string' ? props.reason : '';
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
        const label = asString(node.name);
        const locked = props.locked === true;

        setAttrIfChanged(el, 'data-as-unit', unit || null);
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.disabled = locked;
        if (doc.activeElement !== input) {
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
    setOptions(next: Partial<WebRendererOptions>) {
      options = { ...options, ...next };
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
