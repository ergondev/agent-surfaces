import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VIEWPORT_BOUNDS,
  VIEWPORT_HEIGHT_BOUNDS,
  formatView,
  parseView,
  viewportHeight,
  viewportWidth,
  type Known,
} from '../catalogue/src/view.js';
import {
  clampViewportHeight,
  clampViewportWidth,
  createViewportHandle,
  formatViewportBadge,
  type ResizeAxis,
  type ViewportSize,
} from '../catalogue/src/viewport-resize.js';

const known: Known = {
  paths: new Map([['workspace', new Set(['normal'])]]),
  skins: new Set(['demo', 'agnostic']),
  home: 'workspace',
  skin: 'demo',
  mode: 'dark',
};

describe('viewport view query params', () => {
  it('round-trips custom width and height and clamps to bounds', () => {
    const base = '/';
    const parsed = parseView('/workspace', '?frame=desktop&w=960&h=640', base, known);
    expect(parsed.width).toBe(960);
    expect(parsed.height).toBe(640);
    expect(viewportWidth(parsed)).toBe(960);
    expect(viewportHeight(parsed)).toBe(640);

    const formatted = formatView(parsed, base);
    expect(formatted).toContain('w=960');
    expect(formatted).toContain('h=640');

    const reparsed = parseView('/workspace', new URL(formatted, 'http://localhost').search, base, known);
    expect(reparsed).toEqual(parsed);

    const clampedLow = parseView('/workspace', '?w=100&h=100', base, known);
    expect(clampedLow.width).toBe(VIEWPORT_BOUNDS[0]);
    expect(clampedLow.height).toBe(VIEWPORT_HEIGHT_BOUNDS[0]);

    const clampedHigh = parseView('/workspace', '?w=5000&h=5000', base, known);
    expect(clampedHigh.width).toBe(VIEWPORT_BOUNDS[1]);
    expect(clampedHigh.height).toBe(VIEWPORT_HEIGHT_BOUNDS[1]);

    const auto = parseView('/workspace', '?frame=fit', base, known);
    expect(auto.width).toBeNull();
    expect(auto.height).toBeNull();
    expect(formatView(auto, base)).not.toContain('&w=');
    expect(formatView(auto, base)).not.toContain('&h=');
  });
});

describe('viewport resize helpers', () => {
  it('clamps width and height and formats live W x H badge text', () => {
    expect(clampViewportWidth(100)).toBe(VIEWPORT_BOUNDS[0]);
    expect(clampViewportWidth(2400)).toBe(VIEWPORT_BOUNDS[1]);
    expect(clampViewportWidth(812.6)).toBe(813);

    expect(clampViewportHeight(50)).toBe(VIEWPORT_HEIGHT_BOUNDS[0]);
    expect(clampViewportHeight(2200)).toBe(VIEWPORT_HEIGHT_BOUNDS[1]);
    expect(clampViewportHeight(533.4)).toBe(533);

    expect(formatViewportBadge(1280, 720, 80)).toBe('1280 × 720px · 80%');
    expect(formatViewportBadge(1280, null, 100)).toBe('1280px · 100%');
    expect(formatViewportBadge(0, 600, 100)).toBe('Auto × 600px');
    expect(formatViewportBadge(0, null, 100)).toBe('Auto');
  });
});

describe('viewport resize handles (DOM pointer + keyboard + reset)', () => {
  let win: Window;
  let prevDocument: typeof globalThis.document;
  let prevNode: typeof globalThis.Node;
  let prevElement: typeof globalThis.Element;
  let prevHTMLElement: typeof globalThis.HTMLElement;
  let prevEvent: typeof globalThis.Event;
  let prevPointerEvent: typeof globalThis.PointerEvent | undefined;
  let prevKeyboardEvent: typeof globalThis.KeyboardEvent;

  beforeEach(() => {
    win = new Window();
    prevDocument = globalThis.document;
    prevNode = globalThis.Node;
    prevElement = globalThis.Element;
    prevHTMLElement = globalThis.HTMLElement;
    prevEvent = globalThis.Event;
    prevPointerEvent = (globalThis as { PointerEvent?: typeof globalThis.PointerEvent }).PointerEvent;
    prevKeyboardEvent = globalThis.KeyboardEvent;

    globalThis.document = win.document as unknown as Document;
    globalThis.Node = win.Node as unknown as typeof Node;
    globalThis.Element = win.Element as unknown as typeof Element;
    globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
    globalThis.Event = win.Event as unknown as typeof Event;
    (globalThis as { PointerEvent?: unknown }).PointerEvent = win.PointerEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent as unknown as typeof KeyboardEvent;
  });

  afterEach(() => {
    globalThis.document = prevDocument;
    globalThis.Node = prevNode;
    globalThis.Element = prevElement;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.Event = prevEvent;
    (globalThis as { PointerEvent?: unknown }).PointerEvent = prevPointerEvent;
    globalThis.KeyboardEvent = prevKeyboardEvent;
    win.happyDOM.close();
  });

  function setupHandle(axis: ResizeAxis, initial: { width: number; height: number; scale?: number }) {
    let current: ViewportSize = { width: null, height: null };
    const onResize = vi.fn((patch: Partial<ViewportSize>) => {
      current = { ...current, ...patch };
    });
    const onReset = vi.fn((resetAxis: ResizeAxis) => {
      if (resetAxis === 'x') current = { ...current, width: null };
      else if (resetAxis === 'y') current = { ...current, height: null };
      else current = { width: null, height: null };
    });
    const el = createViewportHandle({
      axis,
      width: initial.width,
      height: initial.height,
      getStart: () => ({ width: current.width ?? initial.width, height: current.height ?? initial.height, scale: initial.scale ?? 1 }),
      getCurrent: () => current,
      onResize,
      onReset,
    });
    win.document.body.appendChild(el as unknown as Parameters<typeof win.document.body.appendChild>[0]);
    return { el, onResize, onReset, getCurrent: () => current };
  }

  function pointer(type: string, init: { clientX: number; clientY: number; button?: number; pointerId?: number }): Event {
    const ev = new win.PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: init.button ?? 0,
      pointerId: init.pointerId ?? 1,
      clientX: init.clientX,
      clientY: init.clientY,
    });
    return ev as unknown as Event;
  }

  it('resizes horizontally via pointer drag with scale compensation and clamps bounds', () => {
    const { el, onResize, getCurrent } = setupHandle('x', { width: 1000, height: 700, scale: 0.5 });
    el.dispatchEvent(pointer('pointerdown', { clientX: 200, clientY: 100 }));
    expect(el.dataset['dragging']).toBe('true');

    el.dispatchEvent(pointer('pointermove', { clientX: 250, clientY: 220 }));
    expect(onResize).toHaveBeenLastCalledWith({ width: 1100 });
    expect(getCurrent()).toEqual({ width: 1100, height: null });

    el.dispatchEvent(pointer('pointermove', { clientX: 2000, clientY: 220 }));
    expect(getCurrent().width).toBe(VIEWPORT_BOUNDS[1]);

    el.dispatchEvent(pointer('pointerup', { clientX: 2000, clientY: 220 }));
    expect(el.dataset['dragging']).toBeUndefined();
  });

  it('resizes vertically via pointer drag with scale compensation and clamps bounds', () => {
    const { el, onResize, getCurrent } = setupHandle('y', { width: 1000, height: 700, scale: 0.5 });
    el.dispatchEvent(pointer('pointerdown', { clientX: 200, clientY: 100 }));
    expect(el.dataset['dragging']).toBe('true');

    el.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 140 }));
    expect(onResize).toHaveBeenLastCalledWith({ height: 780 });
    expect(getCurrent()).toEqual({ width: null, height: 780 });

    el.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: -2000 }));
    expect(getCurrent().height).toBe(VIEWPORT_HEIGHT_BOUNDS[0]);

    el.dispatchEvent(pointer('pointercancel', { clientX: 400, clientY: -2000 }));
    expect(el.dataset['dragging']).toBeUndefined();
  });

  it('resizes diagonally via pointer drag on both axes simultaneously', () => {
    const { el, onResize, getCurrent } = setupHandle('xy', { width: 900, height: 600, scale: 1 });
    el.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }));
    el.dispatchEvent(pointer('pointermove', { clientX: 220, clientY: 250 }));
    expect(onResize).toHaveBeenLastCalledWith({ width: 1020, height: 750 });
    expect(getCurrent()).toEqual({ width: 1020, height: 750 });

    el.dispatchEvent(pointer('pointerup', { clientX: 220, clientY: 250 }));
    expect(el.dataset['dragging']).toBeUndefined();
  });

  it('ignores non-primary pointer button presses', () => {
    const { el, onResize } = setupHandle('xy', { width: 900, height: 600 });
    el.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100, button: 2 }));
    expect(el.dataset['dragging']).toBeUndefined();
    el.dispatchEvent(pointer('pointermove', { clientX: 200, clientY: 200 }));
    expect(onResize).not.toHaveBeenCalled();
  });

  it('ignores pointermove, pointerup, and pointercancel from a different pointerId', () => {
    const { el, onResize, getCurrent } = setupHandle('xy', { width: 900, height: 600, scale: 1 });
    el.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100, pointerId: 1 }));
    expect(el.dataset['dragging']).toBe('true');

    el.dispatchEvent(pointer('pointermove', { clientX: 200, clientY: 200, pointerId: 2 }));
    expect(onResize).not.toHaveBeenCalled();

    el.dispatchEvent(pointer('pointerup', { clientX: 200, clientY: 200, pointerId: 2 }));
    el.dispatchEvent(pointer('pointercancel', { clientX: 200, clientY: 200, pointerId: 2 }));
    expect(el.dataset['dragging']).toBe('true');

    el.dispatchEvent(pointer('pointermove', { clientX: 150, clientY: 160, pointerId: 1 }));
    expect(onResize).toHaveBeenLastCalledWith({ width: 950, height: 660 });
    expect(getCurrent()).toEqual({ width: 950, height: 660 });

    el.dispatchEvent(pointer('pointerup', { clientX: 150, clientY: 160, pointerId: 1 }));
    expect(el.dataset['dragging']).toBeUndefined();
  });

  it('supports keyboard arrow resizing and Shift coarse steps on all three handles', () => {
    const xHandle = setupHandle('x', { width: 1000, height: 600 });
    xHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight' }) as unknown as Event);
    expect(xHandle.getCurrent()).toEqual({ width: 1020, height: null });
    xHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true }) as unknown as Event);
    expect(xHandle.getCurrent()).toEqual({ width: 940, height: null });
    xHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown' }) as unknown as Event);
    expect(xHandle.getCurrent()).toEqual({ width: 940, height: null });

    const yHandle = setupHandle('y', { width: 1000, height: 600 });
    yHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown' }) as unknown as Event);
    expect(yHandle.getCurrent()).toEqual({ width: null, height: 620 });
    yHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true }) as unknown as Event);
    expect(yHandle.getCurrent()).toEqual({ width: null, height: 540 });
    yHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight' }) as unknown as Event);
    expect(yHandle.getCurrent()).toEqual({ width: null, height: 540 });

    const xyHandle = setupHandle('xy', { width: 1000, height: 600 });
    xyHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }) as unknown as Event);
    xyHandle.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true }) as unknown as Event);
    expect(xyHandle.getCurrent()).toEqual({ width: 1080, height: 680 });
  });

  it('resets the corresponding axes on double-click', () => {
    const xHandle = setupHandle('x', { width: 1000, height: 600 });
    xHandle.el.dispatchEvent(new win.MouseEvent('dblclick') as unknown as Event);
    expect(xHandle.onReset).toHaveBeenCalledWith('x');

    const yHandle = setupHandle('y', { width: 1000, height: 600 });
    yHandle.el.dispatchEvent(new win.MouseEvent('dblclick') as unknown as Event);
    expect(yHandle.onReset).toHaveBeenCalledWith('y');

    const xyHandle = setupHandle('xy', { width: 1000, height: 600 });
    xyHandle.el.dispatchEvent(new win.MouseEvent('dblclick') as unknown as Event);
    expect(xyHandle.onReset).toHaveBeenCalledWith('xy');
  });
});

describe('viewport resize CSS rules', () => {
  it('defines ew-resize, ns-resize, and nwse-resize handles with overflow-x clip containment', () => {
    const css = readFileSync(new URL('../catalogue/src/studio.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.viewport-handle\s*\{[^}]*cursor:\s*ew-resize;/);
    expect(css).toMatch(/\.viewport-handle-y\s*\{[^}]*cursor:\s*ns-resize;/);
    expect(css).toMatch(/\.viewport-handle-xy\s*\{[^}]*cursor:\s*nwse-resize;/);
    expect(css).toMatch(/^\.room\s*\{[^}]*height:\s*auto;/m);
    expect(css).toMatch(/^\.room\s*\{[^}]*overflow-x:\s*clip;/m);
    expect(css).toMatch(/\.room\[style\*='--tall'\]\s*\{[^}]*height:\s*calc\(var\(--tall\)\s*\+\s*18px\);/);
    expect(css).toMatch(/\.stage\[data-custom-height\]\s*>\s*\.workspace\s*\{[^}]*--window:\s*100%;/);
    expect(css).toMatch(/\.stage\[data-custom-height\]\s*>\s*\.shown\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*height:\s*100%;/);
    expect(css).toMatch(/\.stage\[data-custom-height\]\s*>\s*\.shown\s*>\s*\.thread\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*height:\s*100%;/);
    expect(css).toMatch(/\.page-studio\s*>\s*\.canvas\s*>\s*\.room\[data-explicit\]\s*>\s*\.viewport-shell\s*\{[^}]*margin-block:\s*0 auto;/);
  });

  it('excludes both data-explicit and data-custom-height from the narrow-viewport auto-frame workspace lock rules', () => {
    const css = readFileSync(new URL('../catalogue/src/studio.css', import.meta.url), 'utf8');
    const match = css.match(/\/\* The preview and the toolbar share the space below the header on a phone\. \*\/\s*@media\s*\(width < 1180px\)\s*\{([\s\S]*?)\n\}/);
    expect(match).not.toBeNull();
    const block = match![1];

    expect(block).toContain('#app:has(.page-studio [data-room="workspace"]:not([data-explicit]):not([data-custom-height]))');
    expect(block).toContain('.page-studio[data-page="workspace"]:has(.room:not([data-explicit]):not([data-custom-height]))');
    expect(block).toContain('.page-studio > .canvas:has([data-room="workspace"]:not([data-explicit]):not([data-custom-height]))');
    expect(block).toContain('.page-studio [data-room="workspace"]:not([data-explicit]):not([data-custom-height]) :is(.stage, .workspace)');
    expect(block).not.toMatch(/:not\(\[data-explicit\]\)(?!:not\(\[data-custom-height\]\))/);
  });
});
