// Shared viewport resize logic for the catalogue stage frame: horizontal (x), vertical (y), and diagonal (xy) handles.
import { h } from './dom.js';
import { VIEWPORT_BOUNDS, VIEWPORT_HEIGHT_BOUNDS } from './view.js';

export type ResizeAxis = 'x' | 'y' | 'xy';

export interface ViewportSize {
  readonly width: number | null;
  readonly height: number | null;
}

export interface ResizeStart {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

export interface ResizeHandleOptions {
  readonly axis: ResizeAxis;
  readonly width: number;
  readonly height: number;
  readonly getStart: () => ResizeStart;
  readonly getCurrent: () => ViewportSize;
  readonly onResize: (next: Partial<ViewportSize>) => void;
  readonly onReset: (axis: ResizeAxis) => void;
}

const KEY_STEP = 20;
const KEY_STEP_SHIFT = 80;

const clamp = (value: number, [min, max]: readonly [number, number]): number =>
  Math.round(Math.min(max, Math.max(min, value)));

export const clampViewportWidth = (value: number): number => clamp(value, VIEWPORT_BOUNDS);
export const clampViewportHeight = (value: number): number => clamp(value, VIEWPORT_HEIGHT_BOUNDS);

export function formatViewportBadge(width: number, height: number | null, scalePct: number): string {
  if (width > 0 && height !== null && height > 0) return `${width} × ${height}px · ${scalePct}%`;
  if (width > 0) return `${width}px · ${scalePct}%`;
  if (height !== null && height > 0) return `Auto × ${height}px`;
  return 'Auto';
}

function handleMeta(axis: ResizeAxis, width: number, height: number): {
  readonly className: string;
  readonly key: string;
  readonly label: string;
  readonly title: string;
} {
  if (axis === 'y') {
    return {
      className: 'viewport-handle viewport-handle-y',
      key: 'viewport-handle-y',
      label: `Resize viewport height (${height} px). Drag or use arrow keys.`,
      title: 'Drag to resize height (double-click to reset)',
    };
  }
  if (axis === 'xy') {
    return {
      className: 'viewport-handle viewport-handle-xy',
      key: 'viewport-handle-xy',
      label: `Resize viewport (${width} × ${height} px). Drag or use arrow keys.`,
      title: 'Drag to resize width and height (double-click to reset)',
    };
  }
  return {
    className: 'viewport-handle viewport-handle-x',
    key: 'viewport-handle',
    label: `Resize viewport width (${width} px). Drag or use arrow keys.`,
    title: 'Drag to resize width (double-click to reset)',
  };
}

export function startViewportResize(event: PointerEvent, options: ResizeHandleOptions): void {
  if (event.button !== 0) return;
  event.preventDefault();
  const target = event.currentTarget as HTMLElement;
  const activePointerId = event.pointerId;
  target.setPointerCapture?.(activePointerId);
  target.dataset['dragging'] = 'true';
  const startX = event.clientX;
  const startY = event.clientY;
  const { width: startWidth, height: startHeight, scale } = options.getStart();
  const factor = Math.max(0.25, scale);
  const resizesX = options.axis === 'x' || options.axis === 'xy';
  const resizesY = options.axis === 'y' || options.axis === 'xy';

  const onMove = (moveEvent: PointerEvent): void => {
    if (moveEvent.pointerId !== activePointerId) return;
    const current = options.getCurrent();
    const patch: { width?: number; height?: number } = {};
    if (resizesX) {
      const nextWidth = clampViewportWidth(startWidth + (moveEvent.clientX - startX) / factor);
      if (nextWidth !== current.width) patch.width = nextWidth;
    }
    if (resizesY) {
      const nextHeight = clampViewportHeight(startHeight + (moveEvent.clientY - startY) / factor);
      if (nextHeight !== current.height) patch.height = nextHeight;
    }
    if (patch.width !== undefined || patch.height !== undefined) options.onResize(patch);
  };

  const onEnd = (endEvent: PointerEvent): void => {
    if (endEvent.pointerId !== activePointerId) return;
    delete target.dataset['dragging'];
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onEnd);
    target.removeEventListener('pointercancel', onEnd);
  };

  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onEnd);
  target.addEventListener('pointercancel', onEnd);
}

export function handleViewportKeydown(event: KeyboardEvent, options: ResizeHandleOptions): void {
  const step = event.shiftKey ? KEY_STEP_SHIFT : KEY_STEP;
  const resizesX = options.axis === 'x' || options.axis === 'xy';
  const resizesY = options.axis === 'y' || options.axis === 'xy';
  const { width, height } = options.getStart();

  if (resizesX && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault();
    options.onResize({ width: clampViewportWidth(width + (event.key === 'ArrowRight' ? step : -step)) });
    return;
  }
  if (resizesY && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    options.onResize({ height: clampViewportHeight(height + (event.key === 'ArrowDown' ? step : -step)) });
  }
}

export function createViewportHandle(options: ResizeHandleOptions): HTMLElement {
  const meta = handleMeta(options.axis, options.width, options.height);
  return h('button', {
    type: 'button',
    class: meta.className,
    'data-k': meta.key,
    'data-axis': options.axis,
    'aria-label': meta.label,
    title: meta.title,
    onpointerdown: (event: Event) => startViewportResize(event as PointerEvent, options),
    ondblclick: () => options.onReset(options.axis),
    onkeydown: (event: Event) => handleViewportKeydown(event as KeyboardEvent, options),
  });
}
