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

  it('inverts full transform (zoom, rotationDeg, scaleX, scaleY) about stage centre', () => {
    const W = 400;
    const H = 200;
    const cases = [
      {},
      { zoom: 2 },
      { scaleX: -1 },
      { scaleY: -1 },
      { scaleX: 0.5 },
      { rotationDeg: 90 },
      { rotationDeg: 180 },
      { rotationDeg: 15 },
      { zoom: 1.5, rotationDeg: 90, scaleX: -1 },
    ];

    for (const transform of cases) {
      const submitted: ImageRegionSubmission[] = [];
      const controller = createImageAnnotator({
        mediaId: 'm1',
        uri: SAMPLE_URL,
        imagePolicy: ALLOW_POLICY,
        tool: 'pin',
        transform,
        onReplyDirect: (sub) => submitted.push(sub),
      });
      document.body.appendChild(controller.element);

      const z = transform.zoom ?? 1;
      const r = ((transform.rotationDeg ?? 0) * Math.PI) / 180;
      const sx = transform.scaleX ?? 1;
      const sy = transform.scaleY ?? 1;
      const fwd = (u: number, v: number): [number, number] => {
        const x = (u - 0.5) * W * sx;
        const y = (v - 0.5) * H * sy;
        return [
          W / 2 + z * (x * Math.cos(r) - y * Math.sin(r)),
          H / 2 + z * (x * Math.sin(r) + y * Math.cos(r)),
        ];
      };
      const corners = [fwd(0, 0), fwd(1, 0), fwd(0, 1), fwd(1, 1)];
      const xs = corners.map((p) => p[0]);
      const ys = corners.map((p) => p[1]);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      mockStageRect(controller.element, {
        left,
        top,
        width: Math.max(...xs) - left,
        height: Math.max(...ys) - top,
      });

      const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
      const [px, py] = fwd(0.25, 0.75);
      firePointer(svg, 'pointerdown', px, py);
      (controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement).click();

      const shape = submitted[0]?.anchor.shape;
      expect(shape?.kind).toBe('pin');
      if (shape?.kind === 'pin') {
        expect(shape.x).toBeCloseTo(0.25, 4);
        expect(shape.y).toBeCloseTo(0.75, 4);
      }
      controller.destroy();
    }
  });

  it('cancels pending shape and clears note when mediaId or uri changes', () => {
    const submitted: ImageRegionSubmission[] = [];
    const controller = createImageAnnotator({
      mediaId: 'm1',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
      tool: 'pin',
      onReplyDirect: (sub) => submitted.push(sub),
    });
    document.body.appendChild(controller.element);
    mockStageRect(controller.element, { left: 0, top: 0, width: 400, height: 200 });

    const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
    const note = controller.element.querySelector('textarea.as-annotator-note') as HTMLTextAreaElement;
    const replyBtn = controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement;

    firePointer(svg, 'pointerdown', 100, 50);
    note.value = 'about m1';
    controller.update({ mediaId: 'm2', uri: 'https://cdn.example.test/other.png' });
    expect(note.value).toBe('');
    expect(controller.element.querySelector('.as-annotator-composer')?.hasAttribute('hidden')).toBe(true);
    replyBtn.click();
    expect(submitted).toHaveLength(0);

    // Also cancel when only uri changes
    firePointer(svg, 'pointerdown', 100, 50);
    note.value = 'about url1';
    controller.update({ uri: 'https://cdn.example.test/third.png' });
    expect(note.value).toBe('');
    replyBtn.click();
    expect(submitted).toHaveLength(0);
    controller.destroy();
  });

  it('maps letterboxed and zoomed coordinates accurately and aligns overlay to rendered image box', () => {
    const W = 400;
    const H = 400;
    for (const z of [1, 2]) {
      const submitted: ImageRegionSubmission[] = [];
      const controller = createImageAnnotator({
        mediaId: 'm1',
        uri: SAMPLE_URL,
        imagePolicy: ALLOW_POLICY,
        tool: 'pin',
        transform: { zoom: z },
        onReplyDirect: (sub) => submitted.push(sub),
      });
      document.body.appendChild(controller.element);

      const left = W / 2 - (W * z) / 2;
      const top = H / 2 - (H * z) / 2;
      mockStageRect(controller.element, { left, top, width: W * z, height: H * z });
      const img = controller.element.querySelector('img') as HTMLImageElement;
      Object.defineProperty(img, 'naturalWidth', { value: 1000 });
      Object.defineProperty(img, 'naturalHeight', { value: 500 });

      // Stage 400x400 with 2:1 image => rendered box top=100 (25%), height=200 (50%).
      // Image point (0.5, 0.25) => unzoomed stage (200, 150).
      const px = W / 2 + z * (200 - W / 2);
      const py = H / 2 + z * (150 - H / 2);
      const svg = controller.element.querySelector('svg.as-annotator-overlay') as SVGSVGElement;
      const badges = controller.element.querySelector('.as-annotator-badges') as HTMLElement;
      firePointer(svg, 'pointerdown', px, py);

      expect(svg.style.top).toBe('25%');
      expect(svg.style.height).toBe('50%');
      expect(badges.style.top).toBe('25%');
      expect(badges.style.height).toBe('50%');

      const draftCircle = controller.element.querySelector('.as-annotator-layer-draft circle')!;
      expect(draftCircle.getAttribute('cy')).toBe('250');

      (controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement).click();
      expect(submitted[0]?.anchor.shape).toEqual({ kind: 'pin', x: 0.5, y: 0.25 });
      controller.destroy();
    }
  });

  it('omits anchor.uri for host-resolved asset IDs and rejects malformed or mismatched entries', () => {
    const submitted: ImageRegionSubmission[] = [];
    const diagnostics: ImageAnnotatorDiagnostic[] = [];
    const controller = createImageAnnotator({
      mediaId: 'm1',
      uri: 'asset:screen-1',
      defaultLabel: '   ',
      imagePolicy: {
        resolveAssetUrl: () => 'https://cdn.example.test/a.png?X-Signature=abc',
      },
      tool: 'pin',
      annotations: [
        null as unknown as ImageAnnotationEntry,
        {
          id: 'bad-author',
          author: { kind: 'agent', id: 'a1', label: 5 as unknown as string },
          anchor: {
            kind: 'image_region',
            mediaId: 'm1',
            shape: { kind: 'pin', x: 0.2, y: 0.2 },
          },
        },
        {
          id: 'wrong-media',
          anchor: {
            kind: 'image_region',
            mediaId: 'other-media',
            shape: { kind: 'pin', x: 0.5, y: 0.5 },
          },
        },
        {
          id: 'bidi-author',
          author: { kind: 'agent', id: 'a2', label: 'Bot\u202Egnp' },
          anchor: {
            kind: 'image_region',
            mediaId: 'm1',
            shape: { kind: 'pin', x: 0.4, y: 0.4 },
          },
        },
      ],
      onReplyDirect: (sub) => submitted.push(sub),
      onDiagnostic: (d) => diagnostics.push(d),
    });
    document.body.appendChild(controller.element);
    mockStageRect(controller.element, { left: 0, top: 0, width: 400, height: 200 });

    // Only m1 valid entries kept (null and wrong-media skipped)
    expect(controller.getAnnotations().map((a) => a.id)).toEqual(['bad-author', 'bidi-author']);
    expect(diagnostics.some((d) => d.code === 'invalid_anchor' && d.annotationId === 'wrong-media')).toBe(true);

    const bidiBadge = controller.element.querySelector('.as-annotator-badge[data-as-annotation-id="bidi-author"]')!;
    expect(bidiBadge.textContent).toContain('[U+202E]');
    expect(bidiBadge.textContent).toContain('(agent)');

    // Host-resolved signed URL must NOT be copied to anchor.uri; whitespace defaultLabel omitted
    const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
    firePointer(svg, 'pointerdown', 100, 50);
    (controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement).click();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.anchor.uri).toBeUndefined();
    expect(submitted[0]?.anchor.label).toBeUndefined();
    controller.destroy();
  });

  it('clears stuck drags on pointercancel and deduplicates polygon double-click final vertex', () => {
    const submitted: ImageRegionSubmission[] = [];
    const controller = createImageAnnotator({
      mediaId: 'm1',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
      tool: 'rect',
      onReplyDirect: (sub) => submitted.push(sub),
    });
    document.body.appendChild(controller.element);
    mockStageRect(controller.element, { left: 0, top: 0, width: 400, height: 200 });

    const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
    firePointer(svg, 'pointerdown', 10, 10);
    firePointer(svg, 'pointermove', 200, 100);
    expect(controller.element.querySelectorAll('.as-annotator-layer-draft rect')).toHaveLength(1);
    svg.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, cancelable: true }));
    expect(controller.element.querySelectorAll('.as-annotator-layer-draft rect')).toHaveLength(0);
    firePointer(svg, 'pointermove', 300, 150);
    expect(controller.element.querySelectorAll('.as-annotator-layer-draft rect')).toHaveLength(0);

    // Polygon double-click should not duplicate the final vertex
    controller.setTool('polygon');
    firePointer(svg, 'pointerdown', 10, 10);
    firePointer(svg, 'pointerdown', 100, 10);
    firePointer(svg, 'pointerdown', 100, 100);
    firePointer(svg, 'pointerdown', 100, 100);
    svg.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    (controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement).click();

    const shape = submitted[0]?.anchor.shape;
    expect(shape?.kind).toBe('polygon');
    if (shape?.kind === 'polygon') {
      expect(shape.points).toHaveLength(3);
    }
    controller.destroy();
  });

  it('sets referrerpolicy="no-referrer" before src (mo-lwaicn)', () => {
    const controller = createImageAnnotator({
      mediaId: 'm-ref',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
    });
    const img = controller.element.querySelector('img.as-annotator-image')!;
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img.getAttribute('src')).toBe(SAMPLE_URL);
    controller.destroy();
  });

  it('compensates for scaled CSS ancestors when mapping pointer coordinates (mo-lwaicn)', () => {
    // Layout stage is 400x200, ancestor applies scale(0.5) so visual rect is 200x100.
    const pt = clientToNormalizedPoint(
      150,
      75,
      { left: 0, top: 0, width: 200, height: 100 },
      400,
      200,
      'fill',
      1,
      { stageWidth: 400, stageHeight: 200 },
    );
    expect(pt.x).toBeCloseTo(0.75, 4);
    expect(pt.y).toBeCloseTo(0.75, 4);
  });

  it('handles non-square 45-degree synthetic-rect fallback without distorting center (mo-lwaicn)', () => {
    // 400x200 image rotated 45 deg has bounding box ~424.26x424.26.
    const side = (400 + 200) * Math.SQRT1_2;
    const center = clientToNormalizedPoint(
      side / 2,
      side / 2,
      { left: 0, top: 0, width: side, height: side },
      400,
      200,
      'contain',
      1,
      { transform: { rotationDeg: 45 } },
    );
    expect(center.x).toBeCloseTo(0.5, 4);
    expect(center.y).toBeCloseTo(0.5, 4);

    // Non-square synthetic rect at 45 deg still maps its center accurately.
    const nonSquareCenter = clientToNormalizedPoint(
      200,
      100,
      { left: 0, top: 0, width: 400, height: 200 },
      400,
      200,
      'contain',
      1,
      { transform: { rotationDeg: 45 } },
    );
    expect(nonSquareCenter.x).toBeCloseTo(0.5, 4);
    expect(nonSquareCenter.y).toBeCloseTo(0.5, 4);
  });

  it('ignores secondary pointers so another touch cannot hijack an active drag (mo-lwaicn)', () => {
    const submitted: ImageRegionSubmission[] = [];
    const controller = createImageAnnotator({
      mediaId: 'm-ptr',
      uri: SAMPLE_URL,
      imagePolicy: ALLOW_POLICY,
      tool: 'rect',
      onReplyDirect: (sub) => submitted.push(sub),
    });
    document.body.appendChild(controller.element);
    mockStageRect(controller.element, { left: 0, top: 0, width: 400, height: 200 });

    const svg = controller.element.querySelector('svg.as-annotator-overlay')!;
    svg.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 40, clientY: 20, bubbles: true }));
    // Secondary pointer tries to move/end the drag — must be ignored.
    svg.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, button: 0, clientX: 380, clientY: 180, bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, button: 0, clientX: 380, clientY: 180, bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 2, bubbles: true }));

    // Original pointer finishes at (200, 100) => rect (0.1, 0.1) to (0.5, 0.5).
    svg.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, clientX: 200, clientY: 100, bubbles: true }));
    (controller.element.querySelector('.as-annotator-reply-btn') as HTMLButtonElement).click();

    expect(submitted).toHaveLength(1);
    const shape = submitted[0]?.anchor.shape;
    expect(shape).toEqual({ kind: 'rect', x: 0.1, y: 0.1, width: 0.4, height: 0.4 });
    controller.destroy();
  });
});
