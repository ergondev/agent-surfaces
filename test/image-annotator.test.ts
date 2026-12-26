// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_FREEHAND_POINTS_V1,
  MAX_POLYGON_POINTS_V1,
  validateReferenceAnchorV1,
} from '../src/contracts/reference-reply.v1.js';
import { ImageAnnotator } from '../src/react/index.js';
import {
  clientToNormalizedPoint,
  computeRenderedImageBox,
  createImageAnnotator,
  rectFromPoints,
  thinPoints,
  type ImageAnnotationEntry,
  type ImageAnnotatorDiagnostic,
  type ImageAnnotatorMediaPolicy,
  type ImageRegionSubmission,
} from '../src/web/index.js';

const ALLOW_POLICY: ImageAnnotatorMediaPolicy = {
  allowedImageOrigins: ['https://cdn.example.test'],
};

const SAMPLE_URL = 'https://cdn.example.test/sample.png';

function mockStageRect(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
): void {
  const stage = el.querySelector('.as-annotator-stage') as HTMLElement;
  stage.getBoundingClientRect = () => ({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect,
  });
}

function firePointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointerenter' | 'pointerleave',
  clientX: number,
  clientY: number,
): void {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
    clientY,
    isPrimary: true,
  });
  target.dispatchEvent(event);
}

function fireKey(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('image annotator geometry helpers', () => {
  it('computes object-fit contain letterboxing and cover boxes', () => {
    // 200x100 natural inside 200x200 viewport -> height 100 centered vertically
    const contain = computeRenderedImageBox(
      { left: 10, top: 20, width: 200, height: 200 },
      200,
      100,
      'contain',
    );
    expect(contain).toEqual({ left: 10, top: 70, width: 200, height: 100 });

    const cover = computeRenderedImageBox(
      { left: 0, top: 0, width: 200, height: 200 },
      200,
      100,
      'cover',
    );
    expect(cover).toEqual({ left: -100, top: 0, width: 400, height: 200 });

    const fill = computeRenderedImageBox(
      { left: 5, top: 5, width: 100, height: 50 },
      200,
      200,
      'fill',
    );
    expect(fill).toEqual({ left: 5, top: 5, width: 100, height: 50 });
  });

  it('normalizes client coordinates across viewport sizes, CSS zoom, and letterboxing', () => {
    const viewport = { left: 100, top: 50, width: 400, height: 400 };
    // Natural 2:1 image letterboxed inside 400x400 -> rendered box is 400x200 at top=150
    expect(clientToNormalizedPoint(300, 250, viewport, 1000, 500, 'contain', 1)).toEqual({
      x: 0.5,
      y: 0.5,
    });
    // Outside top letterbox clamps to y=0
    expect(clientToNormalizedPoint(100, 50, viewport, 1000, 500, 'contain', 1)).toEqual({
      x: 0,
      y: 0,
    });
    // CSS zoom=2 halves effective viewport rect
    const zoomed = { left: 0, top: 0, width: 400, height: 200 };
    expect(clientToNormalizedPoint(200, 100, zoomed, 0, 0, 'contain', 2)).toEqual({
      x: 0.5,
      y: 0.5,
    });
  });

  it('thins point arrays to stay within contract caps and preserves endpoints', () => {
    const many = Array.from({ length: MAX_FREEHAND_POINTS_V1 + 500 }, (_, i) => ({
      x: i / (MAX_FREEHAND_POINTS_V1 + 499),
      y: 0.25,
    }));
    const thinned = thinPoints(many, MAX_FREEHAND_POINTS_V1);
    expect(thinned).toHaveLength(MAX_FREEHAND_POINTS_V1);
    expect(thinned[0]).toEqual({ x: 0, y: 0.25 });
    expect(thinned[thinned.length - 1]).toEqual({ x: 1, y: 0.25 });

    const polyThinned = thinPoints(many, MAX_POLYGON_POINTS_V1);
    expect(polyThinned).toHaveLength(MAX_POLYGON_POINTS_V1);
  });

  it('clamps rectFromPoints so x + width <= 1 and y + height <= 1', () => {
    const rect = rectFromPoints({ x: 0.8, y: 0.9 }, { x: 1.5, y: 1.5 });
    expect(rect).not.toBeNull();
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(1);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(1);
    expect(rectFromPoints({ x: 0.5, y: 0.5 }, { x: 0.5005, y: 0.5005 })).toBeNull();
  });
});

describe('createImageAnnotator', () => {
  it('rejects unsafe and disallowed image URLs', () => {
    for (const unsafeUrl of [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg/>',
      'file:///etc/passwd',
      'https://evil.example.test/x.png',
    ]) {
      const diagnostics: ImageAnnotatorDiagnostic[] = [];
      const controller = createImageAnnotator({
        mediaId: 'img-1',
        uri: unsafeUrl,
        imagePolicy: ALLOW_POLICY,
        onDiagnostic: (d) => diagnostics.push(d),
      });
      expect(controller.element.getAttribute('data-as-media-blocked')).toBe('true');
      expect(controller.element.querySelector('img')?.hasAttribute('src')).toBe(false);
      expect(diagnostics.some((d) => d.code === 'blocked_media_url')).toBe(true);
      controller.destroy();
    }
  });

  it('draws rect, attaches note, and emits valid ImageRegionAnchorV1 via direct and tray callbacks', () => {
    const tray: ImageRegionSubmission[] = [];
    const direct: ImageRegionSubmission[] = [];
    let counter = 0;

    const controller = createImageAnnotator({
      mediaId: 'screen-1',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
      tool: 'rect',
      idFactory: () => `id-${++counter}`,
      onAddToTray: (sub) => tray.push(sub),
      onReplyDirect: (sub) => direct.push(sub),
    });
    document.body.appendChild(controller.element);
    mockStageRect(controller.element, { left: 0, top: 0, width: 400, height: 200 });

    const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
    // First rect -> add to tray
    firePointer(svg, 'pointerdown', 40, 20);
    firePointer(svg, 'pointermove', 200, 100);
    firePointer(svg, 'pointerup', 200, 100);

    const note = controller.element.querySelector('textarea.as-annotator-note') as HTMLTextAreaElement;
    note.value = 'Check header contrast';
    (controller.element.querySelector('.as-annotator-tray-btn') as HTMLButtonElement).click();

    expect(tray).toHaveLength(1);
    expect(tray[0]!.noteText).toBe('Check header contrast');
    expect(tray[0]!.annotationId).toBe('id-1');
    const trayValidation = validateReferenceAnchorV1(tray[0]!.anchor);
    expect(trayValidation.ok).toBe(true);
    expect(tray[0]!.anchor.shape).toEqual({
      kind: 'rect',
      x: 0.1,
      y: 0.1,
      width: 0.4,
      height: 0.4,
    });

    // Second rect -> direct reply
    firePointer(svg, 'pointerdown', 200, 100);
    firePointer(svg, 'pointerup', 360, 180);
    note.value = 'Align footer';
    (controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement).click();

    expect(direct).toHaveLength(1);
    expect(direct[0]!.noteText).toBe('Align footer');
    expect(validateReferenceAnchorV1(direct[0]!.anchor).ok).toBe(true);
    controller.destroy();
  });

  it('supports pin placement, polygon multi-click + Enter close, and freehand thinning', () => {
    const submitted: ImageRegionSubmission[] = [];
    const controller = createImageAnnotator({
      mediaId: 'diagram-1',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
      tool: 'pin',
      onReplyDirect: (sub) => submitted.push(sub),
    });
    document.body.appendChild(controller.element);
    mockStageRect(controller.element, { left: 0, top: 0, width: 1000, height: 1000 });

    const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
    const replyBtn = controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement;

    // 1. Pin
    firePointer(svg, 'pointerdown', 250, 750);
    replyBtn.click();
    expect(submitted[0]?.anchor.shape).toEqual({ kind: 'pin', x: 0.25, y: 0.75 });
    expect(validateReferenceAnchorV1(submitted[0]?.anchor).ok).toBe(true);

    // 2. Polygon (3 clicks + Enter)
    controller.setTool('polygon');
    firePointer(svg, 'pointerdown', 100, 100);
    firePointer(svg, 'pointerdown', 500, 100);
    firePointer(svg, 'pointerdown', 300, 500);
    fireKey(controller.element, 'Enter');
    replyBtn.click();
    expect(submitted[1]?.anchor.shape).toEqual({
      kind: 'polygon',
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.5, y: 0.1 },
        { x: 0.3, y: 0.5 },
      ],
    });
    expect(validateReferenceAnchorV1(submitted[1]?.anchor).ok).toBe(true);

    // 3. Freehand (> MAX_FREEHAND_POINTS_V1 pointer moves -> thinned)
    controller.setTool('freehand');
    firePointer(svg, 'pointerdown', 10, 10);
    for (let i = 1; i <= MAX_FREEHAND_POINTS_V1 + 120; i++) {
      firePointer(svg, 'pointermove', (i % 980) + 10, (Math.floor(i / 10) % 980) + 10);
    }
    firePointer(svg, 'pointerup', 900, 900);
    replyBtn.click();

    const freehandShape = submitted[2]?.anchor.shape;
    expect(freehandShape?.kind).toBe('freehand');
    if (freehandShape?.kind === 'freehand') {
      expect(freehandShape.points.length).toBeLessThanOrEqual(MAX_FREEHAND_POINTS_V1);
    }
    expect(validateReferenceAnchorV1(submitted[2]?.anchor).ok).toBe(true);

    controller.destroy();
  });

  it('renders existing agent/user overlays, skips invalid anchors, and handles hover/focus highlight', () => {
    const diagnostics: ImageAnnotatorDiagnostic[] = [];
    const selected: (string | null)[] = [];
    const annotations: ImageAnnotationEntry[] = [
      {
        id: 'agent-1',
        author: { kind: 'agent', id: 'a1', label: 'Reviewer' },
        noteText: 'Overflow risk here',
        readOnly: true,
        anchor: {
          kind: 'image_region',
          mediaId: 'img-1',
          shape: { kind: 'rect', x: 0.2, y: 0.2, width: 0.3, height: 0.25 },
          label: 'Card',
        },
      },
      {
        id: 'bad-1',
        anchor: {
          kind: 'image_region',
          mediaId: 'img-1',
          // Invalid: x + width > 1
          shape: { kind: 'rect', x: 0.8, y: 0.2, width: 0.5, height: 0.2 },
        },
      },
    ];

    const controller = createImageAnnotator({
      mediaId: 'img-1',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
      annotations,
      onDiagnostic: (d) => diagnostics.push(d),
      onSelectAnnotation: (id) => selected.push(id),
    });
    document.body.appendChild(controller.element);

    expect(controller.getAnnotations()).toHaveLength(1);
    expect(diagnostics.some((d) => d.code === 'invalid_anchor' && d.annotationId === 'bad-1')).toBe(true);

    const shapeEl = controller.element.querySelector('[data-as-annotation-id="agent-1"]')!;
    const badge = controller.element.querySelector('.as-annotator-badge[data-as-annotation-id="agent-1"]')!;
    expect(badge.textContent).toContain('Reviewer · Card');
    expect(badge.textContent).toContain('Overflow risk here');

    firePointer(shapeEl, 'pointerenter', 0, 0);
    expect(badge.getAttribute('data-as-highlighted')).toBe('true');
    firePointer(shapeEl, 'pointerleave', 0, 0);
    expect(badge.getAttribute('data-as-highlighted')).toBeNull();

    (badge as HTMLButtonElement).click();
    expect(selected).toEqual(['agent-1']);
    controller.destroy();
  });

  it('preserves normalized anchors across non-destructive transforms and handles keyboard controls', () => {
    const deleted: string[] = [];
    const toolChanges: string[] = [];
    const entry: ImageAnnotationEntry = {
      id: 'user-1',
      author: { kind: 'user', id: 'u1', label: 'Alex' },
      anchor: {
        kind: 'image_region',
        mediaId: 'img-1',
        shape: { kind: 'rect', x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      },
    };
    const roEntry: ImageAnnotationEntry = {
      id: 'agent-ro',
      readOnly: true,
      anchor: {
        kind: 'image_region',
        mediaId: 'img-1',
        shape: { kind: 'pin', x: 0.5, y: 0.5 },
      },
    };

    const controller = createImageAnnotator({
      mediaId: 'img-1',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
      annotations: [entry, roEntry],
      selectedAnnotationId: 'user-1',
      onDeleteAnnotation: (id) => deleted.push(id),
      onToolChange: (tool) => toolChanges.push(tool),
    });
    document.body.appendChild(controller.element);
    mockStageRect(controller.element, { left: 0, top: 0, width: 500, height: 500 });

    controller.setTransform({
      rotationDeg: 90,
      scaleX: -1,
      zoom: 1.5,
      crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    });
    const stage = controller.element.querySelector('.as-annotator-stage') as HTMLElement;
    expect(stage.style.transform).toContain('rotate(90deg)');
    expect(stage.style.transform).toContain('scale(1.5)');
    expect(controller.getAnnotations()[0]?.anchor.shape).toEqual({
      kind: 'rect',
      x: 0.1,
      y: 0.1,
      width: 0.2,
      height: 0.2,
    });

    // Escape cancels active draw
    fireKey(controller.element, '3'); // polygon
    expect(toolChanges).toEqual(['polygon']);
    const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
    firePointer(svg, 'pointerdown', 100, 100);
    firePointer(svg, 'pointerdown', 200, 200);
    expect(controller.element.querySelectorAll('.as-annotator-vertex')).toHaveLength(2);
    fireKey(controller.element, 'Escape');
    expect(controller.element.querySelectorAll('.as-annotator-vertex')).toHaveLength(0);

    // Delete removes mutable selected annotation
    fireKey(controller.element, 'Delete');
    expect(deleted).toEqual(['user-1']);

    // Delete does not remove readOnly annotation
    controller.update({ selectedAnnotationId: 'agent-ro' });
    fireKey(controller.element, 'Backspace');
    expect(deleted).toEqual(['user-1']);

    controller.destroy();
  });

  it('mounts once in React adapter, patches in place, and uses stable callback proxies', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const firstCalls: string[] = [];
    const secondCalls: string[] = [];

    act(() => {
      root.render(
        createElement(ImageAnnotator, {
          mediaId: 'm1',
          uri: SAMPLE_URL,
          imagePolicy: ALLOW_POLICY,
          tool: 'pin',
          onReplyDirect: (sub) => firstCalls.push(sub.anchor.mediaId),
        }),
      );
    });

    const firstAnnotatorEl = container.querySelector('.as-annotator')!;
    expect(firstAnnotatorEl).not.toBeNull();
    mockStageRect(firstAnnotatorEl as HTMLElement, { left: 0, top: 0, width: 200, height: 200 });

    // Re-render with updated callback & prop -> same DOM element kept
    act(() => {
      root.render(
        createElement(ImageAnnotator, {
          mediaId: 'm2',
          uri: SAMPLE_URL,
          imagePolicy: ALLOW_POLICY,
          tool: 'pin',
          onReplyDirect: (sub) => secondCalls.push(sub.anchor.mediaId),
        }),
      );
    });

    expect(container.querySelector('.as-annotator')).toBe(firstAnnotatorEl);

    const svg = firstAnnotatorEl.querySelector('svg.as-annotator-overlay')!;
    firePointer(svg, 'pointerdown', 100, 100);
    (firstAnnotatorEl.querySelector('.as-annotator-reply-btn') as HTMLButtonElement).click();

    expect(firstCalls).toEqual([]);
    expect(secondCalls).toEqual(['m2']);

    act(() => {
      root.unmount();
    });
    expect(container.querySelector('.as-annotator')).toBeNull();
  });
});
