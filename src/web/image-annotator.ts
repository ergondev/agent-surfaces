import {
  MAX_FREEHAND_POINTS_V1,
  MAX_POLYGON_POINTS_V1,
  MIN_FREEHAND_POINTS_V1,
  MIN_POLYGON_POINTS_V1,
  validateReferenceAnchorV1,
  type ImageRegionAnchorV1,
  type NormalizedPointV1,
  type RectShapeV1,
  type ReplyAuthorV1,
  type SpatialShapeKindV1,
  type SpatialShapeV1,
} from '../contracts/reference-reply.v1.js';
import { isSafeSurfaceUrl, type SurfaceImagePolicyOptions } from '../core/contracts.js';
import { SVG_NS, clearChildren, isTextInputLike } from './dom.js';
import {
  resolveSafeMediaUrl,
  revealBidiControls,
  setAttrIfChanged,
  setTextIfChanged,
} from './security.js';

export type ImageAnnotatorMediaPolicy = SurfaceImagePolicyOptions & {
  readonly resolveAssetUrl?: (assetId: string) => string | boolean | null | undefined;
};

export interface ImageAnnotatorCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Non-destructive visual transform applied to the viewport media layer.
 * Stored `ImageRegionAnchorV1` shapes remain in canonical `[0..1]` image coordinates.
 */
export interface ImageAnnotatorTransform {
  readonly rotationDeg?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly zoom?: number;
  readonly crop?: ImageAnnotatorCrop;
}

export interface ImageAnnotationEntry {
  readonly id: string;
  readonly anchor: ImageRegionAnchorV1;
  readonly author?: ReplyAuthorV1;
  readonly noteText?: string;
  readonly readOnly?: boolean;
  readonly selected?: boolean;
}

export interface ImageRegionSubmission {
  readonly anchor: ImageRegionAnchorV1;
  readonly noteText?: string;
  readonly annotationId?: string;
}

export interface ImageAnnotatorDiagnostic {
  readonly code:
    | 'blocked_media_url'
    | 'invalid_anchor'
    | 'invalid_shape';
  readonly message: string;
  readonly annotationId?: string;
}

export interface ImageAnnotatorOptionsUpdate {
  readonly mediaId: string;
  readonly uri: string;
  readonly alt?: string | undefined;
  readonly imagePolicy?: ImageAnnotatorMediaPolicy | undefined;
  readonly objectFit?: 'contain' | 'cover' | 'fill' | undefined;
  readonly tool?: SpatialShapeKindV1 | undefined;
  readonly readOnly?: boolean | undefined;
  readonly annotations?: readonly ImageAnnotationEntry[] | undefined;
  readonly selectedAnnotationId?: string | null | undefined;
  readonly transform?: ImageAnnotatorTransform | undefined;
  readonly defaultLabel?: string | undefined;
  readonly notePlaceholder?: string | undefined;
  readonly onAddToTray?: ((submission: ImageRegionSubmission) => void) | undefined;
  readonly onReplyDirect?: ((submission: ImageRegionSubmission) => void) | undefined;
  readonly onSelectAnnotation?:
    | ((annotationId: string | null, entry: ImageAnnotationEntry | null) => void)
    | undefined;
  readonly onDeleteAnnotation?:
    | ((annotationId: string, entry: ImageAnnotationEntry) => void)
    | undefined;
  readonly onToolChange?: ((tool: SpatialShapeKindV1) => void) | undefined;
  readonly onDiagnostic?: ((diagnostic: ImageAnnotatorDiagnostic) => void) | undefined;
  readonly idFactory?: (() => string) | undefined;
}

export interface ImageAnnotatorOptions extends ImageAnnotatorOptionsUpdate {
  readonly document?: Document;
}

export interface ImageAnnotatorController {
  readonly element: HTMLElement;
  update(patch: Partial<ImageAnnotatorOptionsUpdate>): void;
  setTool(tool: SpatialShapeKindV1): void;
  setTransform(transform: ImageAnnotatorTransform | undefined): void;
  getAnnotations(): readonly ImageAnnotationEntry[];
  destroy(): void;
}

export interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const TOOL_LABELS: Readonly<Record<SpatialShapeKindV1, string>> = {
  rect: 'Rectangle',
  pin: 'Pin',
  polygon: 'Polygon',
  freehand: 'Freehand',
};

const TOOL_ORDER: readonly SpatialShapeKindV1[] = ['rect', 'pin', 'polygon', 'freehand'];

const MIN_RECT_SIZE = 0.002;
const VIEWBOX_SIZE = 1000;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function roundCoord(value: number): number {
  return Math.round(clamp01(value) * 1_000_000) / 1_000_000;
}

/**
 * Compute the rendered image box inside a viewport element, accounting for
 * `object-fit: contain` letterboxing or `object-fit: cover` cropping.
 */
export function computeRenderedImageBox(
  viewportRect: RectLike,
  naturalWidth: number,
  naturalHeight: number,
  objectFit: 'contain' | 'cover' | 'fill' = 'contain',
): RectLike {
  const vw = Number.isFinite(viewportRect.width) && viewportRect.width > 0 ? viewportRect.width : 0;
  const vh = Number.isFinite(viewportRect.height) && viewportRect.height > 0 ? viewportRect.height : 0;
  if (
    vw === 0 ||
    vh === 0 ||
    objectFit === 'fill' ||
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return {
      left: viewportRect.left,
      top: viewportRect.top,
      width: vw,
      height: vh,
    };
  }

  const naturalAspect = naturalWidth / naturalHeight;
  const viewAspect = vw / vh;

  let width = vw;
  let height = vh;
  if (objectFit === 'contain') {
    if (naturalAspect > viewAspect) {
      height = vw / naturalAspect;
    } else {
      width = vh * naturalAspect;
    }
  } else {
    // cover
    if (naturalAspect > viewAspect) {
      width = vh * naturalAspect;
    } else {
      height = vw / naturalAspect;
    }
  }

  return {
    left: viewportRect.left + (vw - width) / 2,
    top: viewportRect.top + (vh - height) / 2,
    width,
    height,
  };
}

export interface ClientToNormalizedOptions {
  readonly transform?: ImageAnnotatorTransform | undefined;
  readonly stageWidth?: number | undefined;
  readonly stageHeight?: number | undefined;
}

function getNormalizedTransform(transform: ImageAnnotatorTransform | undefined): {
  zoom: number;
  rotationDeg: number;
  scaleX: number;
  scaleY: number;
} {
  const zoom =
    typeof transform?.zoom === 'number' && Number.isFinite(transform.zoom) && transform.zoom > 0
      ? transform.zoom
      : 1;
  const rotationDeg =
    typeof transform?.rotationDeg === 'number' && Number.isFinite(transform.rotationDeg)
      ? transform.rotationDeg
      : 0;
  const scaleX =
    typeof transform?.scaleX === 'number' && Number.isFinite(transform.scaleX)
      ? transform.scaleX
      : 1;
  const scaleY =
    typeof transform?.scaleY === 'number' && Number.isFinite(transform.scaleY)
      ? transform.scaleY
      : 1;
  return { zoom, rotationDeg, scaleX, scaleY };
}

function inferUntransformedStageSize(
  bboxRect: RectLike,
  transform: { zoom: number; rotationDeg: number; scaleX: number; scaleY: number },
  explicitWidth?: number,
  explicitHeight?: number,
  naturalAspect?: number,
): { width: number; height: number } {
  if (
    typeof explicitWidth === 'number' &&
    Number.isFinite(explicitWidth) &&
    explicitWidth > 0 &&
    typeof explicitHeight === 'number' &&
    Number.isFinite(explicitHeight) &&
    explicitHeight > 0
  ) {
    return { width: explicitWidth, height: explicitHeight };
  }
  const absSx = Math.abs(transform.scaleX);
  const absSy = Math.abs(transform.scaleY);
  if (absSx === 0 || absSy === 0 || transform.zoom <= 0) {
    return { width: 0, height: 0 };
  }
  const rad = (transform.rotationDeg * Math.PI) / 180;
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));
  const det = absCos * absCos - absSin * absSin;
  if (Math.abs(det) > 1e-6) {
    const scaledW = (bboxRect.width * absCos - bboxRect.height * absSin) / det;
    const scaledH = (bboxRect.height * absCos - bboxRect.width * absSin) / det;
    if (scaledW > 0 && scaledH > 0) {
      return {
        width: scaledW / (transform.zoom * absSx),
        height: scaledH / (transform.zoom * absSy),
      };
    }
  }
  // Degenerate 45° (|cos| === |sin|) or non-square synthetic-rect fallback:
  // use the symmetric average extent and, when known, preserve the natural aspect ratio.
  const denom = absCos + absSin || 1;
  const avgExtent = (bboxRect.width + bboxRect.height) / 2;
  if (typeof naturalAspect === 'number' && Number.isFinite(naturalAspect) && naturalAspect > 0) {
    const scaledSum = (avgExtent * 2) / (transform.zoom * denom);
    const height = scaledSum / (naturalAspect * absSx + absSy);
    return {
      width: height * naturalAspect,
      height,
    };
  }
  return {
    width: avgExtent / (transform.zoom * absSx * denom),
    height: avgExtent / (transform.zoom * absSy * denom),
  };
}

/**
 * Convert client viewport coordinates into canonical normalized `[0..1]` image coordinates,
 * inverting the full stage transform (`zoom`, `rotationDeg`, `scaleX`, `scaleY`) about the
 * stage centre, compensating for scaled CSS ancestors, and accounting for aspect-ratio letterboxing.
 */
export function clientToNormalizedPoint(
  clientX: number,
  clientY: number,
  viewportRect: RectLike,
  naturalWidth = 0,
  naturalHeight = 0,
  objectFit: 'contain' | 'cover' | 'fill' = 'contain',
  zoom = 1,
  options?: ClientToNormalizedOptions,
): NormalizedPointV1 {
  const effectiveTransform = getNormalizedTransform(
    options?.transform ?? (zoom !== 1 ? { zoom } : undefined),
  );
  if (
    effectiveTransform.scaleX === 0 ||
    effectiveTransform.scaleY === 0 ||
    effectiveTransform.zoom <= 0
  ) {
    return { x: 0, y: 0 };
  }

  const naturalAspect =
    Number.isFinite(naturalWidth) &&
    Number.isFinite(naturalHeight) &&
    naturalWidth > 0 &&
    naturalHeight > 0
      ? naturalWidth / naturalHeight
      : undefined;
  const stageSize = inferUntransformedStageSize(
    viewportRect,
    effectiveTransform,
    options?.stageWidth,
    options?.stageHeight,
    naturalAspect,
  );
  if (stageSize.width <= 0 || stageSize.height <= 0) {
    return { x: 0, y: 0 };
  }

  // Forward CSS transform order (right-to-left around centre):
  // scale(scaleX, scaleY) -> rotate(rotationDeg) -> scale(zoom)
  const rad = (effectiveTransform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);
  const localScaledW = stageSize.width * Math.abs(effectiveTransform.scaleX);
  const localScaledH = stageSize.height * Math.abs(effectiveTransform.scaleY);
  const expectedW = (localScaledW * absCos + localScaledH * absSin) * effectiveTransform.zoom;
  const expectedH = (localScaledW * absSin + localScaledH * absCos) * effectiveTransform.zoom;
  const ancestorScaleX =
    expectedW > 0 && viewportRect.width > 0 ? viewportRect.width / expectedW : 1;
  const ancestorScaleY =
    expectedH > 0 && viewportRect.height > 0 ? viewportRect.height / expectedH : 1;

  const cx = viewportRect.left + viewportRect.width / 2;
  const cy = viewportRect.top + viewportRect.height / 2;
  const dx = (clientX - cx) / (ancestorScaleX * effectiveTransform.zoom);
  const dy = (clientY - cy) / (ancestorScaleY * effectiveTransform.zoom);
  const ux = dx * cos + dy * sin;
  const uy = -dx * sin + dy * cos;
  const localX = ux / effectiveTransform.scaleX + stageSize.width / 2;
  const localY = uy / effectiveTransform.scaleY + stageSize.height / 2;

  const box = computeRenderedImageBox(
    { left: 0, top: 0, width: stageSize.width, height: stageSize.height },
    naturalWidth,
    naturalHeight,
    objectFit,
  );
  if (box.width <= 0 || box.height <= 0) {
    return { x: 0, y: 0 };
  }
  const x = (localX - box.left) / box.width;
  const y = (localY - box.top) / box.height;
  return {
    x: roundCoord(x),
    y: roundCoord(y),
  };
}

/**
 * Uniformly thin a point sequence to stay within `maxPoints` while preserving
 * both endpoints.
 */
export function thinPoints(
  points: readonly NormalizedPointV1[],
  maxPoints: number,
): NormalizedPointV1[] {
  if (maxPoints <= 0) {
    return [];
  }
  if (points.length <= maxPoints) {
    return points.map((pt) => ({ x: roundCoord(pt.x), y: roundCoord(pt.y) }));
  }
  if (maxPoints === 1) {
    const first = points[0]!;
    return [{ x: roundCoord(first.x), y: roundCoord(first.y) }];
  }
  const out: NormalizedPointV1[] = [];
  const lastIndex = points.length - 1;
  const step = lastIndex / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? lastIndex : Math.round(i * step);
    const pt = points[idx]!;
    out.push({ x: roundCoord(pt.x), y: roundCoord(pt.y) });
  }
  return out;
}

/**
 * Build a strictly valid `RectShapeV1` guaranteed to satisfy `x + width <= 1` and `y + height <= 1`.
 */
export function rectFromPoints(
  start: NormalizedPointV1,
  end: NormalizedPointV1,
): RectShapeV1 | null {
  const sx = roundCoord(start.x);
  const sy = roundCoord(start.y);
  const ex = roundCoord(end.x);
  const ey = roundCoord(end.y);
  const x = Math.min(sx, ex);
  const y = Math.min(sy, ey);
  let width = roundCoord(Math.abs(ex - sx));
  let height = roundCoord(Math.abs(ey - sy));
  if (width < MIN_RECT_SIZE || height < MIN_RECT_SIZE) {
    return null;
  }
  if (x + width > 1) {
    width = Math.max(0, roundCoord(1 - x));
  }
  if (y + height > 1) {
    height = Math.max(0, roundCoord(1 - y));
  }
  if (width <= 0 || height <= 0) {
    return null;
  }
  return { kind: 'rect', x, y, width, height };
}

function toViewBox(coord: number): string {
  return String(Math.round(clamp01(coord) * VIEWBOX_SIZE * 100) / 100);
}

function pointsToSvgString(points: readonly NormalizedPointV1[]): string {
  return points.map((pt) => `${toViewBox(pt.x)},${toViewBox(pt.y)}`).join(' ');
}

function shapeAnchorPosition(shape: SpatialShapeV1): NormalizedPointV1 {
  switch (shape.kind) {
    case 'pin':
      return { x: shape.x, y: shape.y };
    case 'rect':
      return { x: shape.x + shape.width, y: shape.y };
    case 'polygon':
    case 'freehand': {
      let maxX = 0;
      let minY = 1;
      for (const pt of shape.points) {
        if (pt.x >= maxX) {
          maxX = pt.x;
        }
        if (pt.y <= minY) {
          minY = pt.y;
        }
      }
      return { x: maxX, y: minY };
    }
  }
}

function authorBadgeText(author: ReplyAuthorV1 | undefined, label: string | undefined): string {
  const parts: string[] = [];
  if (author && typeof author === 'object') {
    const rawLabel = typeof author.label === 'string' ? author.label.trim() : '';
    const rawKind = typeof author.kind === 'string' ? author.kind.trim() : '';
    const base = rawLabel || rawKind;
    if (base) {
      parts.push(revealBidiControls(base));
    }
  }
  if (typeof label === 'string' && label.trim()) {
    parts.push(revealBidiControls(label.trim()));
  }
  return parts.join(' · ') || 'Annotation';
}

function authorKindSuffix(author: ReplyAuthorV1 | undefined): string {
  if (!author || typeof author !== 'object') {
    return '';
  }
  const rawLabel = typeof author.label === 'string' ? author.label.trim() : '';
  const rawKind = typeof author.kind === 'string' ? author.kind.trim() : '';
  if (!rawLabel || !rawKind || rawLabel.toLowerCase() === rawKind.toLowerCase()) {
    return '';
  }
  return revealBidiControls(rawKind);
}

function buildTransformStyle(transform: ImageAnnotatorTransform | undefined): string {
  if (!transform) {
    return '';
  }
  const fns: string[] = [];
  if (typeof transform.zoom === 'number' && Number.isFinite(transform.zoom) && transform.zoom > 0 && transform.zoom !== 1) {
    fns.push(`scale(${transform.zoom})`);
  }
  if (typeof transform.rotationDeg === 'number' && Number.isFinite(transform.rotationDeg) && transform.rotationDeg !== 0) {
    fns.push(`rotate(${transform.rotationDeg}deg)`);
  }
  const sx = typeof transform.scaleX === 'number' && Number.isFinite(transform.scaleX) ? transform.scaleX : 1;
  const sy = typeof transform.scaleY === 'number' && Number.isFinite(transform.scaleY) ? transform.scaleY : 1;
  if (sx !== 1 || sy !== 1) {
    fns.push(`scale(${sx}, ${sy})`);
  }
  return fns.join(' ');
}

function buildCropClipPath(transform: ImageAnnotatorTransform | undefined): string {
  const crop = transform?.crop;
  if (!crop) {
    return '';
  }
  const top = Math.round(clamp01(crop.y) * 10000) / 100;
  const left = Math.round(clamp01(crop.x) * 10000) / 100;
  const right = Math.round(clamp01(1 - (crop.x + crop.width)) * 10000) / 100;
  const bottom = Math.round(clamp01(1 - (crop.y + crop.height)) * 10000) / 100;
  return `inset(${top}% ${right}% ${bottom}% ${left}%)`;
}

function getSafeAnchorUri(rawUri: string | undefined): string | undefined {
  if (typeof rawUri !== 'string') {
    return undefined;
  }
  const trimmed = rawUri.trim();
  if (!trimmed || !/^https?:\/\/[^/?#]/i.test(trimmed) || !isSafeSurfaceUrl(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Zero-dependency DOM image region annotation surface backed by `agent-surfaces.reference-reply.v1`.
 */
export function createImageAnnotator(initial: ImageAnnotatorOptions): ImageAnnotatorController {
  const doc = initial.document ?? globalThis.document;
  let state: ImageAnnotatorOptionsUpdate = {
    objectFit: 'contain',
    tool: 'rect',
    readOnly: false,
    annotations: [],
    selectedAnnotationId: null,
    ...initial,
  };

  let activeTool: SpatialShapeKindV1 = state.tool ?? 'rect';
  let selectedId: string | null = state.selectedAnnotationId ?? null;
  let highlightedId: string | null = null;
  let destroyed = false;
  let seq = 0;

  // Active drawing state
  let dragStart: NormalizedPointV1 | null = null;
  let dragCurrent: NormalizedPointV1 | null = null;
  let activePointerId: number | null = null;
  let freehandPoints: NormalizedPointV1[] = [];
  let polygonPoints: NormalizedPointV1[] = [];
  let pendingShape: SpatialShapeV1 | null = null;
  let pendingMediaId: string | null = null;
  let pendingUri: string | null = null;

  const root = doc.createElement('div');
  root.className = 'as-annotator';
  root.setAttribute('data-as-image-annotator', 'true');
  root.tabIndex = 0;

  // Toolbar
  const toolbar = doc.createElement('div');
  toolbar.className = 'as-annotator-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Image annotation tools');

  const toolButtons = new Map<SpatialShapeKindV1, HTMLButtonElement>();
  for (const kind of TOOL_ORDER) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'as-button as-annotator-tool';
    btn.setAttribute('data-as-tool', kind);
    btn.setAttribute('aria-pressed', kind === activeTool ? 'true' : 'false');
    btn.textContent = TOOL_LABELS[kind];
    btn.addEventListener('click', () => {
      if (state.readOnly) {
        return;
      }
      setTool(kind);
    });
    toolButtons.set(kind, btn);
    toolbar.appendChild(btn);
  }

  const polygonFinishBtn = doc.createElement('button');
  polygonFinishBtn.type = 'button';
  polygonFinishBtn.className = 'as-button as-annotator-finish';
  polygonFinishBtn.textContent = 'Close polygon';
  polygonFinishBtn.hidden = true;
  polygonFinishBtn.addEventListener('click', () => {
    commitPolygon();
  });
  toolbar.appendChild(polygonFinishBtn);

  // Viewport + non-destructive transform stage
  const viewport = doc.createElement('div');
  viewport.className = 'as-annotator-viewport';

  const stage = doc.createElement('div');
  stage.className = 'as-annotator-stage';

  const img = doc.createElement('img');
  img.className = 'as-annotator-image';
  img.setAttribute('referrerpolicy', 'no-referrer');
  img.draggable = false;

  const blocked = doc.createElement('div');
  blocked.className = 'as-media-blocked as-annotator-blocked';
  blocked.setAttribute('role', 'status');
  blocked.hidden = true;

  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'as-annotator-overlay');
  svg.setAttribute('viewBox', `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Image region overlay');

  const existingLayer = doc.createElementNS(SVG_NS, 'g');
  existingLayer.setAttribute('class', 'as-annotator-layer-existing');
  const draftLayer = doc.createElementNS(SVG_NS, 'g');
  draftLayer.setAttribute('class', 'as-annotator-layer-draft');
  svg.appendChild(existingLayer);
  svg.appendChild(draftLayer);

  const badgesLayer = doc.createElement('div');
  badgesLayer.className = 'as-annotator-badges';

  stage.appendChild(img);
  stage.appendChild(svg);
  stage.appendChild(badgesLayer);
  viewport.appendChild(stage);
  viewport.appendChild(blocked);

  // Note composer panel (visible when a region has been drawn and is pending submit)
  const composer = doc.createElement('div');
  composer.className = 'as-annotator-composer';
  composer.setAttribute('role', 'region');
  composer.setAttribute('aria-label', 'Annotation note');
  composer.hidden = true;

  const noteInput = doc.createElement('textarea');
  noteInput.className = 'as-field-input as-annotator-note';
  noteInput.rows = 2;
  noteInput.placeholder = state.notePlaceholder ?? 'Add a note for this region...';
  noteInput.setAttribute('aria-label', 'Region note');

  const composerActions = doc.createElement('div');
  composerActions.className = 'as-annotator-composer-actions';

  const addToTrayBtn = doc.createElement('button');
  addToTrayBtn.type = 'button';
  addToTrayBtn.className = 'as-button as-annotator-tray-btn';
  addToTrayBtn.textContent = 'Add to tray';
  addToTrayBtn.addEventListener('click', () => {
    submitPending('tray');
  });

  const replyDirectBtn = doc.createElement('button');
  replyDirectBtn.type = 'button';
  replyDirectBtn.className = 'as-button as-annotator-reply-btn';
  replyDirectBtn.setAttribute('data-as-kind', 'primary');
  replyDirectBtn.textContent = 'Reply';
  replyDirectBtn.addEventListener('click', () => {
    submitPending('direct');
  });

  const cancelBtn = doc.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'as-button as-annotator-cancel-btn';
  cancelBtn.setAttribute('data-as-kind', 'quiet');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => {
    cancelDrawing();
  });

  composerActions.appendChild(addToTrayBtn);
  composerActions.appendChild(replyDirectBtn);
  composerActions.appendChild(cancelBtn);
  composer.appendChild(noteInput);
  composer.appendChild(composerActions);

  root.appendChild(toolbar);
  root.appendChild(viewport);
  root.appendChild(composer);

  let resolvedUrl: string | null = null;
  let validEntries: ImageAnnotationEntry[] = [];

  function emitDiagnostic(diagnostic: ImageAnnotatorDiagnostic): void {
    state.onDiagnostic?.(diagnostic);
  }

  function nextId(): string {
    if (state.idFactory) {
      const provided = state.idFactory();
      if (provided) {
        return provided;
      }
    }
    seq += 1;
    return `ann-${seq}`;
  }

  function getStageLayoutSize(rect: RectLike): { width: number; height: number } {
    const offsetW = stage.offsetWidth;
    const offsetH = stage.offsetHeight;
    if (offsetW > 0 && offsetH > 0) {
      return { width: offsetW, height: offsetH };
    }
    return inferUntransformedStageSize(rect, getNormalizedTransform(state.transform));
  }

  function syncOverlayBox(): void {
    const rect = stage.getBoundingClientRect();
    const stageSize = getStageLayoutSize(rect);
    if (stageSize.width <= 0 || stageSize.height <= 0) {
      return;
    }
    const contentBox = computeRenderedImageBox(
      { left: 0, top: 0, width: stageSize.width, height: stageSize.height },
      img.naturalWidth || 0,
      img.naturalHeight || 0,
      state.objectFit ?? 'contain',
    );
    const leftPct = `${(contentBox.left / stageSize.width) * 100}%`;
    const topPct = `${(contentBox.top / stageSize.height) * 100}%`;
    const widthPct = `${(contentBox.width / stageSize.width) * 100}%`;
    const heightPct = `${(contentBox.height / stageSize.height) * 100}%`;
    if (svg.style.left !== leftPct) {
      svg.style.left = leftPct;
    }
    if (svg.style.top !== topPct) {
      svg.style.top = topPct;
    }
    if (svg.style.width !== widthPct) {
      svg.style.width = widthPct;
    }
    if (svg.style.height !== heightPct) {
      svg.style.height = heightPct;
    }
    if (badgesLayer.style.left !== leftPct) {
      badgesLayer.style.left = leftPct;
    }
    if (badgesLayer.style.top !== topPct) {
      badgesLayer.style.top = topPct;
    }
    if (badgesLayer.style.width !== widthPct) {
      badgesLayer.style.width = widthPct;
    }
    if (badgesLayer.style.height !== heightPct) {
      badgesLayer.style.height = heightPct;
    }
  }

  function getPointFromPointer(event: PointerEvent | MouseEvent): NormalizedPointV1 {
    const rect = stage.getBoundingClientRect();
    const offsetW = stage.offsetWidth;
    const offsetH = stage.offsetHeight;
    return clientToNormalizedPoint(
      event.clientX,
      event.clientY,
      rect,
      img.naturalWidth || 0,
      img.naturalHeight || 0,
      state.objectFit ?? 'contain',
      state.transform?.zoom ?? 1,
      {
        transform: state.transform,
        ...(offsetW > 0 && offsetH > 0 ? { stageWidth: offsetW, stageHeight: offsetH } : {}),
      },
    );
  }

  function syncTransform(): void {
    const transformStr = buildTransformStyle(state.transform);
    if (stage.style.transform !== transformStr) {
      stage.style.transform = transformStr;
    }
    const clipPath = buildCropClipPath(state.transform);
    if (img.style.clipPath !== clipPath) {
      img.style.clipPath = clipPath;
    }
    syncOverlayBox();
  }

  function syncMedia(): void {
    const safe = resolveSafeMediaUrl(state.uri, state.imagePolicy);
    resolvedUrl = safe;
    if (!safe) {
      img.removeAttribute('src');
      img.hidden = true;
      svg.setAttribute('aria-hidden', 'true');
      blocked.hidden = false;
      setTextIfChanged(blocked, 'Blocked unsafe or disallowed image URL');
      root.setAttribute('data-as-media-blocked', 'true');
      emitDiagnostic({
        code: 'blocked_media_url',
        message: 'Image URL rejected by media safety policy.',
      });
      return;
    }
    root.removeAttribute('data-as-media-blocked');
    blocked.hidden = true;
    img.hidden = false;
    svg.removeAttribute('aria-hidden');
    setAttrIfChanged(img, 'referrerpolicy', 'no-referrer');
    setAttrIfChanged(img, 'src', safe);
    setAttrIfChanged(img, 'alt', state.alt ?? 'Annotatable image');
    setAttrIfChanged(img, 'data-as-fit', state.objectFit ?? 'contain');
    syncTransform();
  }

  function syncToolbar(): void {
    setAttrIfChanged(root, 'data-as-tool', activeTool);
    setAttrIfChanged(root, 'data-as-readonly', state.readOnly ? 'true' : 'false');
    toolbar.hidden = Boolean(state.readOnly);
    for (const [kind, btn] of toolButtons) {
      setAttrIfChanged(btn, 'aria-pressed', kind === activeTool ? 'true' : 'false');
      btn.disabled = Boolean(state.readOnly);
    }
    polygonFinishBtn.hidden = Boolean(
      state.readOnly || activeTool !== 'polygon' || polygonPoints.length < MIN_POLYGON_POINTS_V1,
    );
  }

  function syncComposer(): void {
    setAttrIfChanged(noteInput, 'placeholder', state.notePlaceholder ?? 'Add a note for this region...');
    const hasPending = pendingShape !== null && !state.readOnly && resolvedUrl !== null;
    composer.hidden = !hasPending;
    addToTrayBtn.hidden = !state.onAddToTray;
    replyDirectBtn.hidden = !state.onReplyDirect;
  }

  function createShapeElement(shape: SpatialShapeV1, extraClass: string): SVGElement {
    switch (shape.kind) {
      case 'rect': {
        const el = doc.createElementNS(SVG_NS, 'rect');
        el.setAttribute('class', extraClass);
        el.setAttribute('x', toViewBox(shape.x));
        el.setAttribute('y', toViewBox(shape.y));
        el.setAttribute('width', toViewBox(shape.width));
        el.setAttribute('height', toViewBox(shape.height));
        return el;
      }
      case 'pin': {
        const el = doc.createElementNS(SVG_NS, 'circle');
        el.setAttribute('class', extraClass);
        el.setAttribute('cx', toViewBox(shape.x));
        el.setAttribute('cy', toViewBox(shape.y));
        el.setAttribute('r', '14');
        return el;
      }
      case 'polygon': {
        const el = doc.createElementNS(SVG_NS, 'polygon');
        el.setAttribute('class', extraClass);
        el.setAttribute('points', pointsToSvgString(shape.points));
        return el;
      }
      case 'freehand': {
        const el = doc.createElementNS(SVG_NS, 'polyline');
        el.setAttribute('class', extraClass);
        el.setAttribute('points', pointsToSvgString(shape.points));
        return el;
      }
    }
  }

  function renderDraftLayer(): void {
    syncOverlayBox();
    clearChildren(draftLayer);
    if (pendingShape) {
      draftLayer.appendChild(createShapeElement(pendingShape, 'as-annotator-shape as-annotator-shape-draft'));
      return;
    }
    if (dragStart && dragCurrent && activeTool === 'rect') {
      const rect = rectFromPoints(dragStart, dragCurrent);
      if (rect) {
        draftLayer.appendChild(createShapeElement(rect, 'as-annotator-shape as-annotator-shape-draft'));
      }
      return;
    }
    if (activeTool === 'freehand' && freehandPoints.length >= MIN_FREEHAND_POINTS_V1) {
      const shape: SpatialShapeV1 = {
        kind: 'freehand',
        points: thinPoints(freehandPoints, MAX_FREEHAND_POINTS_V1),
      };
      draftLayer.appendChild(createShapeElement(shape, 'as-annotator-shape as-annotator-shape-draft'));
      return;
    }
    if (activeTool === 'polygon' && polygonPoints.length > 0) {
      const preview = doc.createElementNS(SVG_NS, polygonPoints.length >= 3 ? 'polygon' : 'polyline');
      preview.setAttribute('class', 'as-annotator-shape as-annotator-shape-draft');
      preview.setAttribute('points', pointsToSvgString(polygonPoints));
      draftLayer.appendChild(preview);
      for (const pt of polygonPoints) {
        const vertex = doc.createElementNS(SVG_NS, 'circle');
        vertex.setAttribute('class', 'as-annotator-vertex');
        vertex.setAttribute('cx', toViewBox(pt.x));
        vertex.setAttribute('cy', toViewBox(pt.y));
        vertex.setAttribute('r', '8');
        draftLayer.appendChild(vertex);
      }
    }
  }

  function setHighlighted(id: string | null): void {
    if (highlightedId === id) {
      return;
    }
    highlightedId = id;
    for (const node of Array.from(existingLayer.children)) {
      const isMatch = id !== null && node.getAttribute('data-as-annotation-id') === id;
      setAttrIfChanged(node, 'data-as-highlighted', isMatch ? 'true' : null);
    }
    for (const badge of Array.from(badgesLayer.children)) {
      const isMatch = id !== null && badge.getAttribute('data-as-annotation-id') === id;
      setAttrIfChanged(badge, 'data-as-highlighted', isMatch ? 'true' : null);
    }
  }

  function selectAnnotation(entry: ImageAnnotationEntry | null): void {
    selectedId = entry ? entry.id : null;
    for (const node of Array.from(existingLayer.children)) {
      const isSelected = selectedId !== null && node.getAttribute('data-as-annotation-id') === selectedId;
      setAttrIfChanged(node, 'data-as-selected', isSelected ? 'true' : null);
    }
    for (const badge of Array.from(badgesLayer.children)) {
      const isSelected = selectedId !== null && badge.getAttribute('data-as-annotation-id') === selectedId;
      setAttrIfChanged(badge, 'data-as-selected', isSelected ? 'true' : null);
    }
    state.onSelectAnnotation?.(selectedId, entry);
  }

  function renderAnnotations(): void {
    syncOverlayBox();
    clearChildren(existingLayer);
    clearChildren(badgesLayer);
    validEntries = [];

    const source = Array.isArray(state.annotations) ? state.annotations : [];
    for (const entry of source) {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id) {
        emitDiagnostic({
          code: 'invalid_anchor',
          message: 'Annotation entry must be an object with a non-empty string id.',
        });
        continue;
      }
      const check = validateReferenceAnchorV1(entry.anchor, `annotations[${entry.id}]`);
      if (!check.ok || check.value.kind !== 'image_region') {
        emitDiagnostic({
          code: 'invalid_anchor',
          annotationId: entry.id,
          message: check.ok ? 'Expected an image_region anchor.' : check.error,
        });
        continue;
      }
      if (check.value.mediaId !== state.mediaId) {
        emitDiagnostic({
          code: 'invalid_anchor',
          annotationId: entry.id,
          message: `Anchor mediaId "${check.value.mediaId}" does not match active mediaId "${state.mediaId}".`,
        });
        continue;
      }
      validEntries.push(entry);
      const { shape } = check.value;
      const isSelected = entry.selected === true || selectedId === entry.id;
      const isHighlighted = highlightedId === entry.id;

      const shapeEl = createShapeElement(shape, 'as-annotator-shape');
      shapeEl.setAttribute('data-as-annotation-id', entry.id);
      shapeEl.setAttribute('data-as-shape-kind', shape.kind);
      if (entry.author && typeof entry.author.kind === 'string') {
        shapeEl.setAttribute('data-as-author-kind', entry.author.kind);
      }
      if (entry.readOnly) {
        shapeEl.setAttribute('data-as-readonly', 'true');
      }
      if (isSelected) {
        shapeEl.setAttribute('data-as-selected', 'true');
      }
      if (isHighlighted) {
        shapeEl.setAttribute('data-as-highlighted', 'true');
      }
      shapeEl.setAttribute('tabindex', '0');
      shapeEl.setAttribute('role', 'button');
      const badgeLabel = authorBadgeText(entry.author, check.value.label);
      const kindSuffix = authorKindSuffix(entry.author);
      const safeNoteText = typeof entry.noteText === 'string' ? revealBidiControls(entry.noteText) : '';
      const ariaBase = kindSuffix ? `${badgeLabel} (${kindSuffix})` : badgeLabel;
      shapeEl.setAttribute('aria-label', safeNoteText ? `${ariaBase}: ${safeNoteText}` : ariaBase);

      shapeEl.addEventListener('pointerenter', () => setHighlighted(entry.id));
      shapeEl.addEventListener('pointerleave', () => setHighlighted(null));
      shapeEl.addEventListener('focus', () => setHighlighted(entry.id));
      shapeEl.addEventListener('blur', () => setHighlighted(null));
      shapeEl.addEventListener('click', (event) => {
        event.stopPropagation();
        selectAnnotation(entry);
      });
      shapeEl.addEventListener('keydown', (event) => {
        const kb = event as KeyboardEvent;
        if (kb.key === 'Enter' || kb.key === ' ') {
          kb.preventDefault();
          kb.stopPropagation();
          selectAnnotation(entry);
        }
      });

      existingLayer.appendChild(shapeEl);

      // Author attribution badge + optional note tooltip
      const anchorPos = shapeAnchorPosition(shape);
      const badge = doc.createElement('button');
      badge.type = 'button';
      badge.className = 'as-annotator-badge';
      badge.setAttribute('data-as-annotation-id', entry.id);
      if (entry.author && typeof entry.author.kind === 'string') {
        badge.setAttribute('data-as-author-kind', entry.author.kind);
      }
      if (isSelected) {
        badge.setAttribute('data-as-selected', 'true');
      }
      if (isHighlighted) {
        badge.setAttribute('data-as-highlighted', 'true');
      }
      badge.style.left = `${roundCoord(anchorPos.x) * 100}%`;
      badge.style.top = `${roundCoord(anchorPos.y) * 100}%`;

      const authorSpan = doc.createElement('span');
      authorSpan.className = 'as-annotator-badge-author';
      authorSpan.textContent = badgeLabel;
      badge.appendChild(authorSpan);

      if (kindSuffix) {
        const kindSpan = doc.createElement('span');
        kindSpan.className = 'as-annotator-badge-kind';
        kindSpan.textContent = ` (${kindSuffix})`;
        badge.appendChild(kindSpan);
      }

      if (safeNoteText) {
        const noteSpan = doc.createElement('span');
        noteSpan.className = 'as-annotator-badge-note';
        noteSpan.textContent = safeNoteText;
        badge.appendChild(noteSpan);
      }

      badge.addEventListener('pointerenter', () => setHighlighted(entry.id));
      badge.addEventListener('pointerleave', () => setHighlighted(null));
      badge.addEventListener('focus', () => setHighlighted(entry.id));
      badge.addEventListener('blur', () => setHighlighted(null));
      badge.addEventListener('click', (event) => {
        event.stopPropagation();
        selectAnnotation(entry);
      });

      badgesLayer.appendChild(badge);
    }
  }

  function finishPendingShape(shape: SpatialShapeV1): void {
    const safeAnchorUri = getSafeAnchorUri(state.uri);
    const trimmedLabel = state.defaultLabel?.trim();
    const candidateAnchor: ImageRegionAnchorV1 = {
      kind: 'image_region',
      mediaId: state.mediaId,
      ...(safeAnchorUri ? { uri: safeAnchorUri } : {}),
      shape,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
    };
    const check = validateReferenceAnchorV1(candidateAnchor, 'pendingAnchor');
    if (!check.ok) {
      emitDiagnostic({
        code: 'invalid_shape',
        message: check.error,
      });
      return;
    }
    pendingShape = shape;
    pendingMediaId = state.mediaId;
    pendingUri = state.uri;
    noteInput.value = '';
    renderDraftLayer();
    syncToolbar();
    syncComposer();
    noteInput.focus();
  }

  function releaseActivePointerCapture(): void {
    if (activePointerId !== null) {
      const id = activePointerId;
      activePointerId = null;
      try {
        svg.releasePointerCapture?.(id);
      } catch {
        // Ignore if capture was not active or unsupported.
      }
    }
  }

  function commitPolygon(): void {
    if (polygonPoints.length < MIN_POLYGON_POINTS_V1) {
      return;
    }
    const pts = thinPoints(polygonPoints, MAX_POLYGON_POINTS_V1);
    polygonPoints = [];
    finishPendingShape({ kind: 'polygon', points: pts });
  }

  function cancelDrawing(): void {
    releaseActivePointerCapture();
    dragStart = null;
    dragCurrent = null;
    freehandPoints = [];
    polygonPoints = [];
    pendingShape = null;
    pendingMediaId = null;
    pendingUri = null;
    noteInput.value = '';
    renderDraftLayer();
    syncToolbar();
    syncComposer();
  }

  function submitPending(mode: 'tray' | 'direct'): void {
    if (!pendingShape || state.readOnly || !resolvedUrl) {
      return;
    }
    if (pendingMediaId !== state.mediaId || pendingUri !== state.uri) {
      cancelDrawing();
      return;
    }
    const safeAnchorUri = getSafeAnchorUri(state.uri);
    const trimmedLabel = state.defaultLabel?.trim();
    const anchor: ImageRegionAnchorV1 = {
      kind: 'image_region',
      mediaId: state.mediaId,
      ...(safeAnchorUri ? { uri: safeAnchorUri } : {}),
      shape: pendingShape,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
    };
    const check = validateReferenceAnchorV1(anchor, 'submissionAnchor');
    if (!check.ok || check.value.kind !== 'image_region') {
      emitDiagnostic({
        code: 'invalid_anchor',
        message: check.ok ? 'Expected image_region anchor.' : check.error,
      });
      return;
    }
    const trimmedNote = noteInput.value.trim();
    const submission: ImageRegionSubmission = {
      anchor: check.value,
      ...(trimmedNote.length > 0 ? { noteText: trimmedNote } : {}),
      annotationId: nextId(),
    };
    pendingShape = null;
    pendingMediaId = null;
    pendingUri = null;
    noteInput.value = '';
    renderDraftLayer();
    syncComposer();
    if (mode === 'tray') {
      state.onAddToTray?.(submission);
    } else {
      state.onReplyDirect?.(submission);
    }
  }

  function setTool(tool: SpatialShapeKindV1): void {
    if (activeTool === tool) {
      return;
    }
    releaseActivePointerCapture();
    activeTool = tool;
    dragStart = null;
    dragCurrent = null;
    freehandPoints = [];
    polygonPoints = [];
    renderDraftLayer();
    syncToolbar();
    state.onToolChange?.(tool);
  }

  function setTransform(transform: ImageAnnotatorTransform | undefined): void {
    state = { ...state, transform };
    syncTransform();
  }

  function handlePointerDown(event: PointerEvent): void {
    if (destroyed || state.readOnly || !resolvedUrl) {
      return;
    }
    if (event.button !== 0) {
      return;
    }
    if (activePointerId !== null && activePointerId !== event.pointerId) {
      return;
    }
    const target = event.target as Element | null;
    if (target && (target.closest('.as-annotator-badge') || target.getAttribute('data-as-annotation-id'))) {
      return;
    }

    const pt = getPointFromPointer(event);
    if (activeTool === 'pin') {
      event.preventDefault();
      finishPendingShape({ kind: 'pin', x: pt.x, y: pt.y });
      return;
    }
    if (activeTool === 'polygon') {
      event.preventDefault();
      const last = polygonPoints[polygonPoints.length - 1];
      if (
        polygonPoints.length < MAX_POLYGON_POINTS_V1 &&
        (!last || last.x !== pt.x || last.y !== pt.y)
      ) {
        polygonPoints.push(pt);
      }
      renderDraftLayer();
      syncToolbar();
      return;
    }
    if (activeTool === 'rect') {
      event.preventDefault();
      dragStart = pt;
      dragCurrent = pt;
      activePointerId = event.pointerId;
      try {
        svg.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable for synthetic events.
      }
      renderDraftLayer();
      return;
    }
    if (activeTool === 'freehand') {
      event.preventDefault();
      freehandPoints = [pt];
      activePointerId = event.pointerId;
      try {
        svg.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable for synthetic events.
      }
      renderDraftLayer();
    }
  }

  function handlePointerMove(event: PointerEvent): void {
    if (destroyed || state.readOnly || !resolvedUrl) {
      return;
    }
    if (activePointerId !== null && event.pointerId !== activePointerId) {
      return;
    }
    if (activeTool === 'rect' && dragStart) {
      dragCurrent = getPointFromPointer(event);
      renderDraftLayer();
      return;
    }
    if (activeTool === 'freehand' && freehandPoints.length > 0) {
      const pt = getPointFromPointer(event);
      const last = freehandPoints[freehandPoints.length - 1]!;
      if (pt.x !== last.x || pt.y !== last.y) {
        freehandPoints.push(pt);
        renderDraftLayer();
      }
    }
  }

  function handlePointerUp(event: PointerEvent): void {
    if (destroyed || state.readOnly || !resolvedUrl) {
      return;
    }
    if (activePointerId !== null && event.pointerId !== activePointerId) {
      return;
    }
    if (activeTool === 'rect' && dragStart) {
      releaseActivePointerCapture();
      const end = getPointFromPointer(event);
      const rect = rectFromPoints(dragStart, end);
      dragStart = null;
      dragCurrent = null;
      if (rect) {
        finishPendingShape(rect);
      } else {
        renderDraftLayer();
      }
      return;
    }
    if (activeTool === 'freehand' && freehandPoints.length > 0) {
      releaseActivePointerCapture();
      const end = getPointFromPointer(event);
      const last = freehandPoints[freehandPoints.length - 1]!;
      if (end.x !== last.x || end.y !== last.y) {
        freehandPoints.push(end);
      }
      const raw = freehandPoints;
      freehandPoints = [];
      if (raw.length >= MIN_FREEHAND_POINTS_V1) {
        const thinned = thinPoints(raw, MAX_FREEHAND_POINTS_V1);
        finishPendingShape({ kind: 'freehand', points: thinned });
      } else {
        renderDraftLayer();
      }
    }
  }

  function handlePointerCancel(event: PointerEvent): void {
    if (destroyed) {
      return;
    }
    if (activePointerId !== null && event.pointerId !== activePointerId) {
      return;
    }
    if (dragStart || freehandPoints.length > 0 || activePointerId !== null) {
      releaseActivePointerCapture();
      dragStart = null;
      dragCurrent = null;
      freehandPoints = [];
      renderDraftLayer();
    }
  }

  function handleDoubleClick(event: MouseEvent): void {
    if (destroyed || state.readOnly || activeTool !== 'polygon') {
      return;
    }
    if (polygonPoints.length >= MIN_POLYGON_POINTS_V1) {
      event.preventDefault();
      commitPolygon();
    }
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (destroyed) {
      return;
    }
    if (event.key === 'Escape') {
      if (dragStart || freehandPoints.length > 0 || polygonPoints.length > 0 || pendingShape) {
        event.preventDefault();
        cancelDrawing();
      }
      return;
    }
    if (isTextInputLike(event.target)) {
      return;
    }
    if (event.key === 'Enter' && activeTool === 'polygon' && polygonPoints.length >= MIN_POLYGON_POINTS_V1) {
      event.preventDefault();
      commitPolygon();
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && !state.readOnly && selectedId) {
      const entry = validEntries.find((item) => item.id === selectedId);
      if (entry && !entry.readOnly) {
        event.preventDefault();
        const deletedId = entry.id;
        selectedId = null;
        state.onDeleteAnnotation?.(deletedId, entry);
      }
      return;
    }
    if (!state.readOnly) {
      const idx = TOOL_ORDER.indexOf(activeTool);
      if (event.key === 'ArrowRight' && toolbar.contains(event.target as Node)) {
        event.preventDefault();
        const next = TOOL_ORDER[(idx + 1) % TOOL_ORDER.length]!;
        setTool(next);
        toolButtons.get(next)?.focus();
      } else if (event.key === 'ArrowLeft' && toolbar.contains(event.target as Node)) {
        event.preventDefault();
        const prev = TOOL_ORDER[(idx - 1 + TOOL_ORDER.length) % TOOL_ORDER.length]!;
        setTool(prev);
        toolButtons.get(prev)?.focus();
      } else if (event.key === '1') {
        setTool('rect');
      } else if (event.key === '2') {
        setTool('pin');
      } else if (event.key === '3') {
        setTool('polygon');
      } else if (event.key === '4') {
        setTool('freehand');
      }
    }
  }

  function handleImageLoad(): void {
    if (!destroyed) {
      syncOverlayBox();
    }
  }

  svg.addEventListener('pointerdown', handlePointerDown);
  svg.addEventListener('pointermove', handlePointerMove);
  svg.addEventListener('pointerup', handlePointerUp);
  svg.addEventListener('pointercancel', handlePointerCancel);
  svg.addEventListener('lostpointercapture', handlePointerCancel);
  svg.addEventListener('dblclick', handleDoubleClick);
  img.addEventListener('load', handleImageLoad);
  root.addEventListener('keydown', handleKeyDown);

  const resizeObserver =
    typeof ResizeObserver === 'function' ? new ResizeObserver(() => syncOverlayBox()) : null;
  resizeObserver?.observe(stage);

  function syncAll(): void {
    syncMedia();
    syncToolbar();
    syncComposer();
    renderAnnotations();
    renderDraftLayer();
  }

  syncAll();

  return {
    element: root,
    update(patch) {
      if (destroyed) {
        return;
      }
      const mediaChanged =
        (patch.mediaId !== undefined && patch.mediaId !== state.mediaId) ||
        (patch.uri !== undefined && patch.uri !== state.uri);
      state = { ...state, ...patch };
      if (patch.tool !== undefined) {
        activeTool = patch.tool;
      }
      if (patch.selectedAnnotationId !== undefined) {
        selectedId = patch.selectedAnnotationId;
      }
      if (mediaChanged) {
        cancelDrawing();
      }
      syncAll();
    },
    setTool,
    setTransform,
    getAnnotations() {
      return validEntries;
    },
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      resizeObserver?.disconnect();
      svg.removeEventListener('pointerdown', handlePointerDown);
      svg.removeEventListener('pointermove', handlePointerMove);
      svg.removeEventListener('pointerup', handlePointerUp);
      svg.removeEventListener('pointercancel', handlePointerCancel);
      svg.removeEventListener('lostpointercapture', handlePointerCancel);
      svg.removeEventListener('dblclick', handleDoubleClick);
      img.removeEventListener('load', handleImageLoad);
      root.removeEventListener('keydown', handleKeyDown);
      root.remove();
    },
  };
}
