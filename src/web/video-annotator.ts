/**
 * Zero-dependency DOM video annotation surface with frame/timespan scrubbing,
 * persistent spatial highlights across playback, and synchronized voice dictation.
 *
 * Backed by `VideoAnnotationAnchorV1`, `SpatialShapeV1`, and `VoiceNoteSegmentV1`
 * from `agent-surfaces.reference-reply.v1`.
 */

import {
  MIN_POLYGON_POINTS_V1,
  validateReferenceAnchorV1,
  validateSpatialShapeV1,
  validateVoiceNoteSegmentV1,
  type NormalizedPointV1,
  type SpatialShapeV1,
  type VideoAnnotationAnchorV1,
  type VoiceNoteSegmentV1,
} from '../contracts/reference-reply.v1.js';
import { isSafeSurfaceUrl, type SurfaceImagePolicyOptions } from '../core/contracts.js';
import {
  SVG_NS,
  clearChildren,
  isTextInputLike,
} from './dom.js';
import {
  resolveSafeMediaUrl,
  setAttrIfChanged,
  setTextIfChanged,
} from './security.js';

export type VideoAnnotationTool = 'none' | 'rect' | 'pin' | 'polygon';
export type VideoAnnotationDispatchMode = 'direct' | 'batch';

export interface VideoMediaPolicyOptions extends SurfaceImagePolicyOptions {
  readonly resolveAssetUrl?: (assetId: string) => string | boolean | null | undefined;
}

export interface VideoVoiceDictationChunk {
  /** Transcript text for this dictated chunk. */
  readonly transcript: string;
  /** Optional explicit video playback timestamp (ms) when the chunk started. */
  readonly videoTimeMs?: number;
  /** Optional offset in ms relative to dictation start. */
  readonly offsetMs?: number;
  /** Optional duration of the chunk in ms. */
  readonly durationMs?: number;
  /** Optional safe opaque audio asset id or safe surface URL. */
  readonly audioRef?: string;
  /** When false, treated as an interim preview and not appended to committed segments. */
  readonly final?: boolean;
}

export interface VideoVoiceDictationContext {
  readonly mediaId: string;
  readonly getCurrentTimeMs: () => number;
  readonly isPlaying: () => boolean;
  readonly emitChunk: (chunk: VideoVoiceDictationChunk) => void;
}

/**
 * Host-agnostic voice dictation adapter interface.
 * Hosts can plug in Web Speech, Whisper, or native mobile/desktop dictation engines.
 *
 * Note: chunks emitted during or after `stop()` are dropped by design because the active
 * dictation session is cleared before `adapter.stop()` is invoked.
 */
export interface VideoVoiceDictationAdapter {
  start(context: VideoVoiceDictationContext): void | Promise<void>;
  stop(): void | Promise<void>;
}

export interface VideoAnnotationDraft {
  readonly startMs: number;
  readonly endMs: number;
  readonly shape?: SpatialShapeV1 | undefined;
  readonly persistShapeAcrossSpan: boolean;
  readonly voiceSegments: readonly VoiceNoteSegmentV1[];
  readonly label?: string | undefined;
  readonly active: boolean;
}

export interface VideoAnnotationCommitEvent {
  readonly mode: VideoAnnotationDispatchMode;
  readonly anchor: VideoAnnotationAnchorV1;
  readonly noteText?: string | undefined;
}

export interface VideoAnnotatorDiagnostic {
  readonly code:
    | 'unsafe_media_url'
    | 'invalid_annotation'
    | 'invalid_voice_segment'
    | 'dictation_error';
  readonly message: string;
}

export interface VideoAnnotatorOptions {
  readonly mediaId: string;
  readonly uri?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly frameStepMs?: number | undefined;
  readonly imagePolicy?: VideoMediaPolicyOptions | undefined;
  readonly annotations?: readonly VideoAnnotationAnchorV1[] | undefined;
  readonly voiceAdapter?: VideoVoiceDictationAdapter | undefined;
  readonly document?: Document | undefined;
  readonly onCommit?: ((event: VideoAnnotationCommitEvent) => void) | undefined;
  readonly onDirectReply?:
    | ((anchor: VideoAnnotationAnchorV1, noteText?: string) => void)
    | undefined;
  readonly onAddToBatch?:
    | ((anchor: VideoAnnotationAnchorV1, noteText?: string) => void)
    | undefined;
  readonly onSelectAnnotation?:
    | ((anchor: VideoAnnotationAnchorV1, index: number) => void)
    | undefined;
  readonly onSeek?: ((timeMs: number) => void) | undefined;
  readonly onPlayStateChange?: ((playing: boolean) => void) | undefined;
  readonly onDraftChange?: ((draft: VideoAnnotationDraft | null) => void) | undefined;
  readonly onDiagnostic?: ((diagnostic: VideoAnnotatorDiagnostic) => void) | undefined;
}

export type VideoAnnotatorUpdateOptions = Partial<Omit<VideoAnnotatorOptions, 'document'>>;

export interface VideoAnnotatorController {
  readonly element: HTMLElement;
  readonly video: HTMLVideoElement;
  update(options: VideoAnnotatorUpdateOptions): void;
  setTool(tool: VideoAnnotationTool): void;
  setShape(shape: SpatialShapeV1 | undefined): void;
  play(): void;
  pause(): void;
  togglePlay(): void;
  seek(timeMs: number): void;
  stepFrame(direction: -1 | 1): void;
  startVoiceDictation(): Promise<void>;
  stopVoiceDictation(): Promise<void>;
  emitVoiceChunk(chunk: VideoVoiceDictationChunk): void;
  commit(mode?: VideoAnnotationDispatchMode, noteText?: string): VideoAnnotationAnchorV1 | null;
  cancelDraft(): void;
  getDraft(): VideoAnnotationDraft | null;
  getAnnotations(): readonly VideoAnnotationAnchorV1[];
  destroy(): void;
}

const DEFAULT_FRAME_STEP_MS = 33;
const FRAME_MATCH_TOLERANCE_MS = 100;
const SHIFT_SCRUB_STEP_MS = 1000;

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

function clampNonNegative(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

function formatTimeMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  const secStr = seconds.toString().padStart(2, '0');
  return `${minutes}:${secStr}.${tenths}`;
}

function formatAnnotationSummary(anchor: VideoAnnotationAnchorV1): string {
  const range =
    anchor.endMs !== undefined && anchor.endMs > anchor.timestampMs
      ? `${formatTimeMs(anchor.timestampMs)} - ${formatTimeMs(anchor.endMs)}`
      : formatTimeMs(anchor.timestampMs);
  const labelPart = anchor.label ? ` · ${anchor.label}` : '';
  const shapePart = anchor.shape ? ` [${anchor.shape.kind}]` : '';
  const voicePart =
    anchor.voiceSegments && anchor.voiceSegments.length > 0
      ? ` (${anchor.voiceSegments.length} voice)`
      : '';
  return `${range}${shapePart}${voicePart}${labelPart}`;
}

function isAnchorVisibleAtTime(anchor: VideoAnnotationAnchorV1, timeMs: number): boolean {
  if (!anchor.shape) {
    return false;
  }
  if (anchor.endMs !== undefined && anchor.endMs > anchor.timestampMs) {
    return timeMs >= anchor.timestampMs && timeMs <= anchor.endMs;
  }
  return Math.abs(timeMs - anchor.timestampMs) <= FRAME_MATCH_TOLERANCE_MS;
}

function renderSvgShape(
  doc: Document,
  shape: SpatialShapeV1,
  className: string,
): SVGElement {
  if (shape.kind === 'rect') {
    const rect = doc.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('class', className);
    rect.setAttribute('data-as-shape-kind', 'rect');
    rect.setAttribute('x', String(shape.x));
    rect.setAttribute('y', String(shape.y));
    rect.setAttribute('width', String(shape.width));
    rect.setAttribute('height', String(shape.height));
    return rect;
  }
  if (shape.kind === 'pin') {
    const circle = doc.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('class', className);
    circle.setAttribute('data-as-shape-kind', 'pin');
    circle.setAttribute('cx', String(shape.x));
    circle.setAttribute('cy', String(shape.y));
    circle.setAttribute('r', '0.018');
    return circle;
  }
  if (shape.kind === 'polygon') {
    const polygon = doc.createElementNS(SVG_NS, 'polygon');
    polygon.setAttribute('class', className);
    polygon.setAttribute('data-as-shape-kind', 'polygon');
    polygon.setAttribute(
      'points',
      shape.points.map((pt) => `${pt.x},${pt.y}`).join(' '),
    );
    return polygon;
  }
  const polyline = doc.createElementNS(SVG_NS, 'polyline');
  polyline.setAttribute('class', className);
  polyline.setAttribute('data-as-shape-kind', 'freehand');
  polyline.setAttribute(
    'points',
    shape.points.map((pt) => `${pt.x},${pt.y}`).join(' '),
  );
  return polyline;
}

function redactDiagnosticUri(raw: string): string {
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname}`;
    }
    return parsed.protocol;
  } catch {
    return '[invalid-uri]';
  }
}

interface DictationClockSample {
  readonly offsetMs: number;
  readonly videoTimeMs: number;
  readonly playing: boolean;
  readonly playbackRate: number;
}

function hasOwn<T extends object>(obj: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Create a zero-dependency DOM video annotator controller.
 */
export function createVideoAnnotator(options: VideoAnnotatorOptions): VideoAnnotatorController {
  const doc = options.document ?? globalThis.document;
  if (!doc) {
    throw new Error('createVideoAnnotator requires a DOM document');
  }

  let currentOptions: VideoAnnotatorOptions = { ...options };
  let destroyed = false;
  let tool: VideoAnnotationTool = 'rect';
  let currentTimeMs = 0;
  let isPlaying = false;
  let playAttemptCounter = 0;
  let isDictating = false;
  let dictationWallStartMs = 0;
  let dictationSessionCounter = 0;
  let activeDictationSessionId: number | null = null;
  let activeVoiceAdapter: VideoVoiceDictationAdapter | null = null;
  let dictationClockSamples: DictationClockSample[] = [];
  let interimTranscript = '';
  let selectedAnnotationIndex = -1;
  let safeMediaUrl: string | null = null;
  let lastBlockedDiagnosticKey: string | null = null;
  let rawAnnotations: VideoAnnotationAnchorV1[] = [];

  // Active draft state
  let draft: VideoAnnotationDraft | null = null;
  let dragStartPoint: NormalizedPointV1 | null = null;
  let polygonPoints: NormalizedPointV1[] = [];

  // Root container
  const root = doc.createElement('div');
  root.className = 'as-video-annotator';
  root.tabIndex = 0;
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Video annotator');

  // Stage (video + spatial SVG overlay)
  const stage = doc.createElement('div');
  stage.className = 'as-video-stage';

  const video = doc.createElement('video');
  video.className = 'as-video-el';
  video.playsInline = true;
  video.preload = 'metadata';

  const blockedBanner = doc.createElement('div');
  blockedBanner.className = 'as-media-blocked as-video-blocked';
  blockedBanner.setAttribute('role', 'alert');
  blockedBanner.hidden = true;

  const overlay = doc.createElementNS(SVG_NS, 'svg');
  overlay.setAttribute('class', 'as-video-overlay');
  overlay.setAttribute('viewBox', '0 0 1 1');
  overlay.setAttribute('preserveAspectRatio', 'none');
  overlay.setAttribute('data-as-tool', tool);

  const savedLayer = doc.createElementNS(SVG_NS, 'g');
  savedLayer.setAttribute('class', 'as-video-shapes-saved');
  const draftLayer = doc.createElementNS(SVG_NS, 'g');
  draftLayer.setAttribute('class', 'as-video-shapes-draft');
  overlay.appendChild(savedLayer);
  overlay.appendChild(draftLayer);

  stage.appendChild(video);
  stage.appendChild(blockedBanner);
  stage.appendChild(overlay);

  // Timeline & scrubber
  const timeline = doc.createElement('div');
  timeline.className = 'as-video-timeline';

  const timelineTrack = doc.createElement('div');
  timelineTrack.className = 'as-video-timeline-track';

  const draftSpanBar = doc.createElement('div');
  draftSpanBar.className = 'as-video-span-draft';
  draftSpanBar.hidden = true;

  const markersContainer = doc.createElement('div');
  markersContainer.className = 'as-video-markers';
  markersContainer.setAttribute('role', 'group');
  markersContainer.setAttribute('aria-label', 'Annotation markers');

  const scrubber = doc.createElement('input');
  scrubber.type = 'range';
  scrubber.className = 'as-video-scrubber';
  scrubber.min = '0';
  scrubber.step = '1';
  scrubber.value = '0';
  scrubber.setAttribute('aria-label', 'Timeline scrubber');

  timelineTrack.appendChild(draftSpanBar);
  timelineTrack.appendChild(markersContainer);
  timelineTrack.appendChild(scrubber);

  const markerSummary = doc.createElement('div');
  markerSummary.className = 'as-video-marker-summary';
  markerSummary.setAttribute('aria-live', 'polite');

  timeline.appendChild(timelineTrack);
  timeline.appendChild(markerSummary);

  // Controls toolbar
  const controls = doc.createElement('div');
  controls.className = 'as-video-controls';

  const makeButton = (
    label: string,
    action: string,
    extraClass?: string,
  ): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = extraClass ? `as-video-btn ${extraClass}` : 'as-video-btn';
    btn.setAttribute('data-as-action', action);
    btn.textContent = label;
    return btn;
  };

  const playBtn = makeButton('Play', 'toggle-play');
  const stepBackBtn = makeButton('Prev frame', 'step-back');
  const stepForwardBtn = makeButton('Next frame', 'step-forward');

  const timeReadout = doc.createElement('span');
  timeReadout.className = 'as-video-time';
  timeReadout.setAttribute('data-as-role', 'time-readout');

  const toolGroup = doc.createElement('div');
  toolGroup.className = 'as-video-tools';
  toolGroup.setAttribute('role', 'group');
  toolGroup.setAttribute('aria-label', 'Highlight tool');

  const toolButtons: Record<VideoAnnotationTool, HTMLButtonElement> = {
    none: makeButton('Select', 'tool-none'),
    rect: makeButton('Rect', 'tool-rect'),
    pin: makeButton('Pin', 'tool-pin'),
    polygon: makeButton('Polygon', 'tool-polygon'),
  };
  for (const btn of Object.values(toolButtons)) {
    toolGroup.appendChild(btn);
  }

  const finishPolygonBtn = makeButton('Finish shape', 'finish-polygon');
  finishPolygonBtn.hidden = true;

  const voiceBtn = makeButton('Dictate', 'toggle-voice');
  voiceBtn.setAttribute('aria-pressed', 'false');

  controls.appendChild(playBtn);
  controls.appendChild(stepBackBtn);
  controls.appendChild(stepForwardBtn);
  controls.appendChild(timeReadout);
  controls.appendChild(toolGroup);
  controls.appendChild(finishPolygonBtn);
  controls.appendChild(voiceBtn);

  // Composer / note row
  const composer = doc.createElement('div');
  composer.className = 'as-video-composer';

  const noteInput = doc.createElement('input');
  noteInput.type = 'text';
  noteInput.className = 'as-video-note-input';
  noteInput.placeholder = 'Add a note for this frame or span...';
  noteInput.setAttribute('aria-label', 'Annotation note');

  const directBtn = makeButton('Reply', 'commit-direct', 'as-video-btn-primary');
  const batchBtn = makeButton('Add to batch', 'commit-batch');
  const cancelBtn = makeButton('Cancel', 'cancel-draft');

  composer.appendChild(noteInput);
  composer.appendChild(directBtn);
  composer.appendChild(batchBtn);
  composer.appendChild(cancelBtn);

  // Voice transcript panel
  const transcriptPanel = doc.createElement('div');
  transcriptPanel.className = 'as-video-transcript';
  transcriptPanel.setAttribute('aria-label', 'Synced voice transcript');

  const interimLine = doc.createElement('div');
  interimLine.className = 'as-video-transcript-interim';
  interimLine.hidden = true;

  const transcriptList = doc.createElement('div');
  transcriptList.className = 'as-video-transcript-list';

  transcriptPanel.appendChild(transcriptList);
  transcriptPanel.appendChild(interimLine);

  root.appendChild(stage);
  root.appendChild(timeline);
  root.appendChild(controls);
  root.appendChild(composer);
  root.appendChild(transcriptPanel);

  // -------------------------------------------------------------- helpers

  function emitDiagnostic(
    code: VideoAnnotatorDiagnostic['code'],
    message: string,
  ): void {
    currentOptions.onDiagnostic?.({ code, message });
  }

  function getDurationMs(): number {
    if (
      typeof currentOptions.durationMs === 'number' &&
      Number.isFinite(currentOptions.durationMs) &&
      currentOptions.durationMs > 0
    ) {
      return currentOptions.durationMs;
    }
    if (Number.isFinite(video.duration) && video.duration > 0) {
      return Math.round(video.duration * 1000);
    }
    return 0;
  }

  function getFrameStepMs(): number {
    if (
      typeof currentOptions.frameStepMs === 'number' &&
      Number.isFinite(currentOptions.frameStepMs) &&
      currentOptions.frameStepMs > 0
    ) {
      return currentOptions.frameStepMs;
    }
    return DEFAULT_FRAME_STEP_MS;
  }

  function getPlaybackRate(): number {
    return typeof video.playbackRate === 'number' &&
      Number.isFinite(video.playbackRate) &&
      video.playbackRate > 0
      ? video.playbackRate
      : 1;
  }

  function recordDictationClockSample(videoTimeMs = currentTimeMs): void {
    if (activeDictationSessionId === null) {
      return;
    }
    const offsetMs = Math.max(0, Date.now() - dictationWallStartMs);
    const sample: DictationClockSample = {
      offsetMs,
      videoTimeMs: clampNonNegative(videoTimeMs),
      playing: isPlaying,
      playbackRate: getPlaybackRate(),
    };
    const last = dictationClockSamples[dictationClockSamples.length - 1];
    if (last && last.offsetMs === offsetMs) {
      dictationClockSamples[dictationClockSamples.length - 1] = sample;
    } else {
      dictationClockSamples.push(sample);
    }
  }

  function resolveVideoTimeForOffset(offsetMs: number): number {
    if (dictationClockSamples.length === 0) {
      return currentTimeMs;
    }
    let sample = dictationClockSamples[0]!;
    for (let i = 1; i < dictationClockSamples.length; i++) {
      const candidate = dictationClockSamples[i]!;
      if (candidate.offsetMs <= offsetMs) {
        sample = candidate;
      } else {
        break;
      }
    }
    if (!sample.playing) {
      return sample.videoTimeMs;
    }
    return sample.videoTimeMs + Math.max(0, offsetMs - sample.offsetMs) * sample.playbackRate;
  }

  function clampToDuration(timeMs: number): number {
    const safe = clampNonNegative(timeMs);
    const durationMs = getDurationMs();
    return durationMs > 0 ? Math.min(safe, durationMs) : safe;
  }

  function notifyDraftChange(): void {
    currentOptions.onDraftChange?.(draft ? { ...draft, voiceSegments: [...draft.voiceSegments] } : null);
  }

  function ensureDraft(startTimeMs = currentTimeMs): VideoAnnotationDraft {
    if (draft && draft.active) {
      return draft;
    }
    const safeStart = clampNonNegative(startTimeMs);
    draft = {
      startMs: safeStart,
      endMs: safeStart,
      persistShapeAcrossSpan: false,
      voiceSegments: [],
      active: true,
    };
    return draft;
  }

  function readPointerPoint(event: PointerEvent | MouseEvent): NormalizedPointV1 {
    const rect = overlay.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : 1;
    const height = rect.height > 0 ? rect.height : 1;
    return {
      x: clamp01((event.clientX - rect.left) / width),
      y: clamp01((event.clientY - rect.top) / height),
    };
  }

  function buildValidatedAnchor(currentDraft: VideoAnnotationDraft, noteText?: string): VideoAnnotationAnchorV1 | null {
    const trimmedNote = noteText?.trim() ?? '';
    const startMs = clampToDuration(currentDraft.startMs);
    const endMs = Math.max(startMs, clampToDuration(currentDraft.endMs));
    const hasSpan = endMs > startMs;
    const hasShape = currentDraft.shape !== undefined;
    const persistShape = hasShape && (currentDraft.persistShapeAcrossSpan || hasSpan);

    const candidate: Record<string, unknown> = {
      kind: 'video_annotation',
      mediaId: currentOptions.mediaId,
      timestampMs: startMs,
    };

    if (
      currentOptions.uri !== undefined &&
      safeMediaUrl !== null &&
      isSafeSurfaceUrl(currentOptions.uri)
    ) {
      candidate.uri = currentOptions.uri;
    }
    if (hasSpan || persistShape) {
      candidate.endMs = endMs;
    }
    if (hasShape) {
      candidate.shape = currentDraft.shape;
    }
    if (persistShape) {
      candidate.persistShapeAcrossSpan = true;
    }
    if (currentDraft.voiceSegments.length > 0) {
      candidate.voiceSegments = currentDraft.voiceSegments.map((seg) => {
        const segStart = clampToDuration(seg.startMs);
        const segEnd = Math.max(segStart, clampToDuration(seg.endMs));
        return { ...seg, startMs: segStart, endMs: segEnd };
      });
    }
    const label = trimmedNote.length > 0 ? trimmedNote : currentDraft.label?.trim();
    if (label && label.length > 0) {
      candidate.label = label;
    }

    const result = validateReferenceAnchorV1(candidate, 'video_annotation');
    if (!result.ok) {
      emitDiagnostic('invalid_annotation', result.error);
      return null;
    }
    return result.value as VideoAnnotationAnchorV1;
  }

  // -------------------------------------------------------------- rendering

  function renderMedia(): void {
    const uri = currentOptions.uri;
    if (!uri) {
      safeMediaUrl = null;
      lastBlockedDiagnosticKey = null;
      if (video.hasAttribute('src')) {
        video.removeAttribute('src');
      }
      try {
        video.pause?.();
      } catch {
        // Ignore synthetic media errors.
      }
      try {
        video.load?.();
      } catch {
        // Ignore synthetic media errors.
      }
      if (isPlaying) {
        isPlaying = false;
        recordDictationClockSample();
        renderControls();
        currentOptions.onPlayStateChange?.(false);
      }
      blockedBanner.hidden = true;
      video.hidden = false;
      return;
    }

    const resolved = resolveSafeMediaUrl(uri, currentOptions.imagePolicy);
    if (!resolved) {
      safeMediaUrl = null;
      if (video.hasAttribute('src')) {
        video.removeAttribute('src');
      }
      try {
        video.pause?.();
      } catch {
        // Ignore synthetic media errors.
      }
      try {
        video.load?.();
      } catch {
        // Ignore synthetic media errors.
      }
      if (isPlaying) {
        isPlaying = false;
        recordDictationClockSample();
        renderControls();
        currentOptions.onPlayStateChange?.(false);
      }
      video.hidden = true;
      blockedBanner.hidden = false;
      setTextIfChanged(blockedBanner, 'Media blocked: unsafe or disallowed video URL');
      if (lastBlockedDiagnosticKey !== uri) {
        lastBlockedDiagnosticKey = uri;
        emitDiagnostic(
          'unsafe_media_url',
          `Blocked unsafe or disallowed video URL: ${redactDiagnosticUri(uri)}`,
        );
      }
      return;
    }

    lastBlockedDiagnosticKey = null;
    safeMediaUrl = resolved;
    video.hidden = false;
    blockedBanner.hidden = true;
    setAttrIfChanged(video, 'src', resolved);
  }

  function renderTimeline(): void {
    const durationMs = getDurationMs();
    scrubber.max = String(durationMs > 0 ? durationMs : 1);
    scrubber.value = String(Math.round(currentTimeMs));
    setTextIfChanged(
      timeReadout,
      durationMs > 0
        ? `${formatTimeMs(currentTimeMs)} / ${formatTimeMs(durationMs)}`
        : formatTimeMs(currentTimeMs),
    );

    if (draft && draft.active && durationMs > 0) {
      const startPct = clamp01(draft.startMs / durationMs) * 100;
      const endPct = clamp01(Math.max(draft.endMs, draft.startMs) / durationMs) * 100;
      draftSpanBar.hidden = false;
      draftSpanBar.style.left = `${startPct}%`;
      draftSpanBar.style.width = `${Math.max(endPct - startPct, 0.5)}%`;
    } else {
      draftSpanBar.hidden = true;
    }

    clearChildren(markersContainer);
    rawAnnotations.forEach((annotation, index) => {
      const marker = doc.createElement('button');
      marker.type = 'button';
      marker.className = 'as-video-marker';
      const isSpan = annotation.endMs !== undefined && annotation.endMs > annotation.timestampMs;
      marker.setAttribute('data-as-marker-kind', isSpan ? 'span' : 'frame');
      marker.setAttribute('data-as-marker-index', String(index));
      marker.setAttribute('aria-selected', index === selectedAnnotationIndex ? 'true' : 'false');

      const summary = formatAnnotationSummary(annotation);
      marker.setAttribute('aria-label', summary);
      marker.title = summary;

      if (durationMs > 0) {
        const leftPct = clamp01(annotation.timestampMs / durationMs) * 100;
        marker.style.left = `${leftPct}%`;
        if (isSpan) {
          const widthPct =
            clamp01(((annotation.endMs as number) - annotation.timestampMs) / durationMs) * 100;
          marker.style.width = `${Math.max(widthPct, 1)}%`;
        }
      }

      marker.addEventListener('click', () => {
        selectedAnnotationIndex = index;
        setTextIfChanged(markerSummary, summary);
        seek(annotation.timestampMs);
        currentOptions.onSelectAnnotation?.(annotation, index);
        renderTimeline();
      });

      marker.addEventListener('pointerenter', () => {
        setTextIfChanged(markerSummary, summary);
      });
      marker.addEventListener('focus', () => {
        setTextIfChanged(markerSummary, summary);
      });

      markersContainer.appendChild(marker);
    });
  }

  function renderOverlay(): void {
    setAttrIfChanged(overlay, 'data-as-tool', tool);
    setAttrIfChanged(overlay, 'data-as-draft-active', draft?.active ? 'true' : 'false');

    clearChildren(savedLayer);
    for (const annotation of rawAnnotations) {
      if (annotation.shape && isAnchorVisibleAtTime(annotation, currentTimeMs)) {
        savedLayer.appendChild(
          renderSvgShape(doc, annotation.shape, 'as-video-shape as-video-shape-saved'),
        );
      }
    }

    clearChildren(draftLayer);
    if (draft && draft.shape) {
      const shapeEl = renderSvgShape(doc, draft.shape, 'as-video-shape as-video-shape-draft');
      if (draft.persistShapeAcrossSpan) {
        shapeEl.setAttribute('data-as-persistent', 'true');
      }
      draftLayer.appendChild(shapeEl);
    } else if (polygonPoints.length >= 2) {
      const preview = doc.createElementNS(SVG_NS, 'polyline');
      preview.setAttribute('class', 'as-video-shape as-video-shape-preview');
      preview.setAttribute(
        'points',
        polygonPoints.map((pt) => `${pt.x},${pt.y}`).join(' '),
      );
      draftLayer.appendChild(preview);
    }

    finishPolygonBtn.hidden = !(tool === 'polygon' && polygonPoints.length >= MIN_POLYGON_POINTS_V1);
  }

  function renderControls(): void {
    setTextIfChanged(playBtn, isPlaying ? 'Pause' : 'Play');
    playBtn.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
    root.setAttribute('data-as-playing', isPlaying ? 'true' : 'false');
    root.setAttribute('data-as-dictating', isDictating ? 'true' : 'false');

    for (const [key, btn] of Object.entries(toolButtons) as [VideoAnnotationTool, HTMLButtonElement][]) {
      btn.setAttribute('aria-pressed', tool === key ? 'true' : 'false');
    }

    setTextIfChanged(voiceBtn, isDictating ? 'Stop dictation' : 'Dictate');
    voiceBtn.setAttribute('aria-pressed', isDictating ? 'true' : 'false');
  }

  function renderTranscript(): void {
    clearChildren(transcriptList);
    const segments = draft?.voiceSegments ?? [];
    for (const seg of segments) {
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = 'as-video-transcript-row';
      row.addEventListener('click', () => seek(seg.startMs));

      const ts = doc.createElement('span');
      ts.className = 'as-video-transcript-time';
      ts.textContent = `${formatTimeMs(seg.startMs)} - ${formatTimeMs(seg.endMs)}`;

      const text = doc.createElement('span');
      text.className = 'as-video-transcript-text';
      text.textContent = seg.transcript;

      row.appendChild(ts);
      row.appendChild(text);
      transcriptList.appendChild(row);
    }

    if (interimTranscript.length > 0) {
      interimLine.hidden = false;
      setTextIfChanged(interimLine, interimTranscript);
    } else {
      interimLine.hidden = true;
      setTextIfChanged(interimLine, '');
    }
  }

  function renderAll(): void {
    renderTimeline();
    renderOverlay();
    renderControls();
    renderTranscript();
  }

  // -------------------------------------------------------------- actions

  function applyTimeUpdate(nextMs: number, extendActiveDraft: boolean): void {
    const clamped = clampToDuration(nextMs);
    currentTimeMs = clamped;
    recordDictationClockSample(clamped);

    if (extendActiveDraft && draft && draft.active) {
      if (currentTimeMs > draft.endMs) {
        draft = {
          ...draft,
          endMs: currentTimeMs,
          persistShapeAcrossSpan: draft.shape !== undefined,
        };
        notifyDraftChange();
      }
    }

    renderTimeline();
    renderOverlay();
  }

  function setTool(nextTool: VideoAnnotationTool): void {
    tool = nextTool;
    dragStartPoint = null;
    if (nextTool !== 'polygon') {
      polygonPoints = [];
    }
    renderOverlay();
    renderControls();
  }

  function setShape(shape: SpatialShapeV1 | undefined): void {
    if (!shape) {
      if (draft) {
        draft = {
          ...draft,
          shape: undefined,
          persistShapeAcrossSpan: false,
        };
        notifyDraftChange();
      }
      renderOverlay();
      return;
    }

    const res = validateSpatialShapeV1(shape, 'shape');
    if (!res.ok) {
      emitDiagnostic('invalid_annotation', res.error);
      return;
    }

    const current = ensureDraft(currentTimeMs);
    const hasSpan = current.endMs > current.startMs;
    draft = {
      ...current,
      shape: res.value,
      persistShapeAcrossSpan: hasSpan,
    };
    notifyDraftChange();
    renderOverlay();
    renderTimeline();
  }

  function play(): void {
    if (destroyed) {
      return;
    }
    const playAttemptId = ++playAttemptCounter;
    isPlaying = true;
    recordDictationClockSample();
    // CRITICAL: Do NOT clear active draft/highlight on play. If a shape is already drawn,
    // keep it visible and active so playback extends the span from startMs -> endMs.
    if (draft && draft.active && draft.shape) {
      draft = {
        ...draft,
        persistShapeAcrossSpan: true,
      };
      notifyDraftChange();
    }
    let playRejectedSync = false;
    try {
      const maybePromise = video.play?.();
      if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
        (maybePromise as Promise<void>).catch(() => {
          if (destroyed || !isPlaying || playAttemptId !== playAttemptCounter) {
            return;
          }
          isPlaying = false;
          recordDictationClockSample();
          renderControls();
          renderOverlay();
          currentOptions.onPlayStateChange?.(false);
        });
      }
    } catch {
      playRejectedSync = true;
      isPlaying = false;
      recordDictationClockSample();
    }
    renderControls();
    renderOverlay();
    if (!playRejectedSync) {
      currentOptions.onPlayStateChange?.(true);
    }
  }

  function pause(): void {
    if (destroyed) {
      return;
    }
    playAttemptCounter += 1;
    isPlaying = false;
    recordDictationClockSample();
    try {
      video.pause?.();
    } catch {
      // Ignore synthetic media errors.
    }
    renderControls();
    currentOptions.onPlayStateChange?.(false);
  }

  function togglePlay(): void {
    if (isPlaying) {
      pause();
    } else {
      play();
    }
  }

  function seek(timeMs: number): void {
    if (destroyed) {
      return;
    }
    const durationMs = getDurationMs();
    const clamped = durationMs > 0 ? Math.min(clampNonNegative(timeMs), durationMs) : clampNonNegative(timeMs);
    try {
      video.currentTime = clamped / 1000;
    } catch {
      // Ignore if media element rejects currentTime assignment.
    }
    applyTimeUpdate(clamped, isPlaying);
    currentOptions.onSeek?.(clamped);
  }

  function stepFrame(direction: -1 | 1): void {
    seek(currentTimeMs + direction * getFrameStepMs());
  }

  function emitVoiceChunk(chunk: VideoVoiceDictationChunk): void {
    if (destroyed) {
      return;
    }
    const transcript = typeof chunk.transcript === 'string' ? chunk.transcript.trim() : '';
    if (!transcript) {
      return;
    }
    if (chunk.final === false) {
      interimTranscript = transcript;
      renderTranscript();
      return;
    }
    interimTranscript = '';

    const videoAnchorMs =
      typeof chunk.videoTimeMs === 'number' && Number.isFinite(chunk.videoTimeMs) && chunk.videoTimeMs >= 0
        ? chunk.videoTimeMs
        : typeof chunk.offsetMs === 'number' && Number.isFinite(chunk.offsetMs) && chunk.offsetMs >= 0
          ? resolveVideoTimeForOffset(chunk.offsetMs)
          : currentTimeMs;

    const startMs = clampToDuration(videoAnchorMs);
    const chunkDurationMs =
      typeof chunk.durationMs === 'number' && Number.isFinite(chunk.durationMs) && chunk.durationMs >= 0
        ? chunk.durationMs
        : 0;
    const endMs = clampToDuration(Math.max(startMs, startMs + chunkDurationMs));

    const candidate: Record<string, unknown> = {
      startMs,
      endMs,
      transcript,
    };
    if (chunk.audioRef !== undefined) {
      candidate.audioRef = chunk.audioRef;
    }

    const res = validateVoiceNoteSegmentV1(candidate, 'voiceSegment');
    if (!res.ok) {
      emitDiagnostic('invalid_voice_segment', res.error);
      return;
    }

    const current = ensureDraft(startMs);
    const nextStart = Math.min(current.startMs, startMs);
    const nextEnd = Math.max(current.endMs, endMs);
    draft = {
      ...current,
      startMs: nextStart,
      endMs: nextEnd,
      persistShapeAcrossSpan: current.shape !== undefined && nextEnd > nextStart,
      voiceSegments: [...current.voiceSegments, res.value],
    };

    notifyDraftChange();
    renderTranscript();
    renderTimeline();
    renderOverlay();
  }

  async function startVoiceDictation(): Promise<void> {
    if (destroyed || isDictating) {
      return;
    }
    const adapter = currentOptions.voiceAdapter;
    if (!adapter) {
      emitDiagnostic('dictation_error', 'No voice dictation adapter configured');
      return;
    }
    const sessionId = ++dictationSessionCounter;
    activeDictationSessionId = sessionId;
    activeVoiceAdapter = adapter;
    dictationWallStartMs = Date.now();
    dictationClockSamples = [
      {
        offsetMs: 0,
        videoTimeMs: currentTimeMs,
        playing: isPlaying,
        playbackRate: getPlaybackRate(),
      },
    ];
    ensureDraft(currentTimeMs);
    isDictating = true;
    renderControls();
    renderTimeline();
    notifyDraftChange();

    try {
      await adapter.start({
        mediaId: currentOptions.mediaId,
        getCurrentTimeMs: () => currentTimeMs,
        isPlaying: () => isPlaying,
        emitChunk: (chunk) => {
          if (destroyed || activeDictationSessionId !== sessionId) {
            return;
          }
          emitVoiceChunk(chunk);
        },
      });
      if (destroyed || activeDictationSessionId !== sessionId) {
        if (destroyed || activeVoiceAdapter !== adapter) {
          try {
            const maybePromise = adapter.stop();
            if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
              void (maybePromise as Promise<void>).catch(() => {
                // Ignore async errors when stopping a stale dictation session.
              });
            }
          } catch {
            // Ignore sync errors when stopping a stale dictation session.
          }
        }
      }
    } catch (error) {
      if (activeDictationSessionId === sessionId) {
        activeDictationSessionId = null;
        activeVoiceAdapter = null;
        dictationClockSamples = [];
        isDictating = false;
        renderControls();
      }
      emitDiagnostic(
        'dictation_error',
        error instanceof Error ? error.message : 'Failed to start voice dictation',
      );
    }
  }

  async function stopVoiceDictation(): Promise<void> {
    if (destroyed || (!isDictating && activeVoiceAdapter === null)) {
      return;
    }
    const adapterToStop = activeVoiceAdapter;
    activeVoiceAdapter = null;
    activeDictationSessionId = null;
    dictationClockSamples = [];
    isDictating = false;
    interimTranscript = '';
    renderControls();
    renderTranscript();
    if (!adapterToStop) {
      return;
    }
    try {
      await adapterToStop.stop();
    } catch (error) {
      emitDiagnostic(
        'dictation_error',
        error instanceof Error ? error.message : 'Failed to stop voice dictation',
      );
    }
  }

  function finishPolygon(): void {
    if (polygonPoints.length < MIN_POLYGON_POINTS_V1) {
      return;
    }
    const shape: SpatialShapeV1 = {
      kind: 'polygon',
      points: polygonPoints.map((pt) => ({ ...pt })),
    };
    polygonPoints = [];
    setShape(shape);
  }

  function cancelDraft(): void {
    dragStartPoint = null;
    polygonPoints = [];
    interimTranscript = '';
    draft = null;
    if (isDictating) {
      void stopVoiceDictation();
    }
    notifyDraftChange();
    renderAll();
  }

  function commit(
    mode: VideoAnnotationDispatchMode = 'direct',
    noteText?: string,
  ): VideoAnnotationAnchorV1 | null {
    if (destroyed) {
      return null;
    }
    const activeDraft = draft ?? ensureDraft(currentTimeMs);
    const effectiveNote = noteText ?? noteInput.value;
    const anchor = buildValidatedAnchor(activeDraft, effectiveNote);
    if (!anchor) {
      return null;
    }

    if (isDictating) {
      void stopVoiceDictation();
    }

    rawAnnotations = [...rawAnnotations, anchor];
    selectedAnnotationIndex = rawAnnotations.length - 1;
    draft = null;
    dragStartPoint = null;
    polygonPoints = [];
    interimTranscript = '';
    noteInput.value = '';

    notifyDraftChange();
    renderAll();

    const trimmedNote = effectiveNote.trim();
    const finalNote = trimmedNote.length > 0 ? trimmedNote : undefined;
    currentOptions.onCommit?.({ mode, anchor, noteText: finalNote });
    if (mode === 'direct') {
      currentOptions.onDirectReply?.(anchor, finalNote);
    } else {
      currentOptions.onAddToBatch?.(anchor, finalNote);
    }

    return anchor;
  }

  function applyAnnotations(list: readonly VideoAnnotationAnchorV1[] | undefined): void {
    if (!list) {
      return;
    }
    const next: VideoAnnotationAnchorV1[] = [];
    for (let i = 0; i < list.length; i++) {
      const res = validateReferenceAnchorV1(list[i], `annotations[${i}]`);
      if (res.ok && res.value.kind === 'video_annotation') {
        next.push(res.value);
      } else {
        emitDiagnostic(
          'invalid_annotation',
          res.ok ? `annotations[${i}]: expected video_annotation anchor` : res.error,
        );
      }
    }
    rawAnnotations = next;
  }

  function update(next: VideoAnnotatorUpdateOptions): void {
    if (destroyed) {
      return;
    }
    const prevMediaId = currentOptions.mediaId;
    const prevUri = currentOptions.uri;
    const prevPolicy = currentOptions.imagePolicy;
    currentOptions = { ...currentOptions, ...next };

    if (prevMediaId !== currentOptions.mediaId) {
      noteInput.value = '';
      cancelDraft();
    }
    if (hasOwn(next, 'annotations')) {
      applyAnnotations(next.annotations);
    }
    if (prevUri !== currentOptions.uri || prevPolicy !== currentOptions.imagePolicy) {
      renderMedia();
    }
    renderAll();
  }

  // -------------------------------------------------------------- event listeners

  const onVideoTimeUpdate = (): void => {
    const nextMs = Number.isFinite(video.currentTime) ? video.currentTime * 1000 : currentTimeMs;
    applyTimeUpdate(nextMs, isPlaying);
  };

  const onVideoPlay = (): void => {
    if (!isPlaying) {
      isPlaying = true;
      recordDictationClockSample();
      renderControls();
      currentOptions.onPlayStateChange?.(true);
    }
  };

  const onVideoPause = (): void => {
    if (isPlaying) {
      isPlaying = false;
      recordDictationClockSample();
      renderControls();
      currentOptions.onPlayStateChange?.(false);
    }
  };

  const onVideoRateChange = (): void => {
    recordDictationClockSample();
  };

  const onVideoDurationChange = (): void => {
    renderTimeline();
  };

  const onScrubberInput = (): void => {
    const val = Number.parseFloat(scrubber.value);
    if (Number.isFinite(val)) {
      seek(val);
    }
  };

  const onOverlayPointerDown = (event: PointerEvent): void => {
    if (tool === 'none' || event.button !== 0) {
      return;
    }
    const pt = readPointerPoint(event);
    if (tool === 'pin') {
      setShape({ kind: 'pin', x: pt.x, y: pt.y });
      return;
    }
    if (tool === 'polygon') {
      polygonPoints = [...polygonPoints, pt];
      renderOverlay();
      return;
    }
    if (tool === 'rect') {
      dragStartPoint = pt;
      try {
        overlay.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore in environments without pointer capture support.
      }
    }
  };

  const onOverlayPointerMove = (event: PointerEvent): void => {
    if (tool !== 'rect' || !dragStartPoint) {
      return;
    }
    const pt = readPointerPoint(event);
    const x = Math.min(dragStartPoint.x, pt.x);
    const y = Math.min(dragStartPoint.y, pt.y);
    const width = Math.abs(pt.x - dragStartPoint.x);
    const height = Math.abs(pt.y - dragStartPoint.y);
    if (width > 0.005 && height > 0.005) {
      const current = ensureDraft(currentTimeMs);
      draft = {
        ...current,
        shape: { kind: 'rect', x, y, width, height },
      };
      renderOverlay();
    }
  };

  const onOverlayPointerUp = (event: PointerEvent): void => {
    if (tool !== 'rect' || !dragStartPoint) {
      return;
    }
    const pt = readPointerPoint(event);
    const start = dragStartPoint;
    dragStartPoint = null;
    try {
      overlay.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore.
    }
    const x = Math.min(start.x, pt.x);
    const y = Math.min(start.y, pt.y);
    const width = Math.min(1 - x, Math.abs(pt.x - start.x));
    const height = Math.min(1 - y, Math.abs(pt.y - start.y));
    if (width > 0 && height > 0) {
      setShape({ kind: 'rect', x, y, width, height });
    }
  };

  const onOverlayDoubleClick = (): void => {
    if (tool === 'polygon') {
      finishPolygon();
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (draft || polygonPoints.length > 0 || dragStartPoint) {
        event.preventDefault();
        cancelDraft();
      }
      return;
    }
    if (isTextInputLike(event.target)) {
      return;
    }
    if (event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault();
      togglePlay();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      seek(currentTimeMs - (event.shiftKey ? SHIFT_SCRUB_STEP_MS : getFrameStepMs()));
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      seek(currentTimeMs + (event.shiftKey ? SHIFT_SCRUB_STEP_MS : getFrameStepMs()));
    }
  };

  const onPlayClick = (): void => togglePlay();
  const onStepBackClick = (): void => stepFrame(-1);
  const onStepForwardClick = (): void => stepFrame(1);
  const onToolNoneClick = (): void => setTool('none');
  const onToolRectClick = (): void => setTool('rect');
  const onToolPinClick = (): void => setTool('pin');
  const onToolPolygonClick = (): void => setTool('polygon');
  const onFinishPolygonClick = (): void => finishPolygon();
  const onVoiceClick = (): void => {
    if (isDictating) {
      void stopVoiceDictation();
    } else {
      void startVoiceDictation();
    }
  };
  const onDirectClick = (): void => {
    commit('direct');
  };
  const onBatchClick = (): void => {
    commit('batch');
  };
  const onCancelClick = (): void => cancelDraft();

  video.addEventListener('timeupdate', onVideoTimeUpdate);
  video.addEventListener('play', onVideoPlay);
  video.addEventListener('pause', onVideoPause);
  video.addEventListener('ratechange', onVideoRateChange);
  video.addEventListener('durationchange', onVideoDurationChange);
  scrubber.addEventListener('input', onScrubberInput);
  overlay.addEventListener('pointerdown', onOverlayPointerDown);
  overlay.addEventListener('pointermove', onOverlayPointerMove);
  overlay.addEventListener('pointerup', onOverlayPointerUp);
  overlay.addEventListener('dblclick', onOverlayDoubleClick);
  root.addEventListener('keydown', onKeyDown);

  playBtn.addEventListener('click', onPlayClick);
  stepBackBtn.addEventListener('click', onStepBackClick);
  stepForwardBtn.addEventListener('click', onStepForwardClick);
  toolButtons.none.addEventListener('click', onToolNoneClick);
  toolButtons.rect.addEventListener('click', onToolRectClick);
  toolButtons.pin.addEventListener('click', onToolPinClick);
  toolButtons.polygon.addEventListener('click', onToolPolygonClick);
  finishPolygonBtn.addEventListener('click', onFinishPolygonClick);
  voiceBtn.addEventListener('click', onVoiceClick);
  directBtn.addEventListener('click', onDirectClick);
  batchBtn.addEventListener('click', onBatchClick);
  cancelBtn.addEventListener('click', onCancelClick);

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    const adapterToStop = activeVoiceAdapter;
    activeVoiceAdapter = null;
    activeDictationSessionId = null;
    dictationClockSamples = [];
    if (isDictating || adapterToStop !== null) {
      isDictating = false;
      if (adapterToStop) {
        try {
          const maybePromise = adapterToStop.stop();
          if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
            void (maybePromise as Promise<void>).catch(() => {
              // Ignore async errors during destroy.
            });
          }
        } catch {
          // Ignore sync errors during destroy so cleanup completes.
        }
      }
    }
    video.removeEventListener('timeupdate', onVideoTimeUpdate);
    video.removeEventListener('play', onVideoPlay);
    video.removeEventListener('pause', onVideoPause);
    video.removeEventListener('ratechange', onVideoRateChange);
    video.removeEventListener('durationchange', onVideoDurationChange);
    scrubber.removeEventListener('input', onScrubberInput);
    overlay.removeEventListener('pointerdown', onOverlayPointerDown);
    overlay.removeEventListener('pointermove', onOverlayPointerMove);
    overlay.removeEventListener('pointerup', onOverlayPointerUp);
    overlay.removeEventListener('dblclick', onOverlayDoubleClick);
    root.removeEventListener('keydown', onKeyDown);

    playBtn.removeEventListener('click', onPlayClick);
    stepBackBtn.removeEventListener('click', onStepBackClick);
    stepForwardBtn.removeEventListener('click', onStepForwardClick);
    toolButtons.none.removeEventListener('click', onToolNoneClick);
    toolButtons.rect.removeEventListener('click', onToolRectClick);
    toolButtons.pin.removeEventListener('click', onToolPinClick);
    toolButtons.polygon.removeEventListener('click', onToolPolygonClick);
    finishPolygonBtn.removeEventListener('click', onFinishPolygonClick);
    voiceBtn.removeEventListener('click', onVoiceClick);
    directBtn.removeEventListener('click', onDirectClick);
    batchBtn.removeEventListener('click', onBatchClick);
    cancelBtn.removeEventListener('click', onCancelClick);

    root.remove();
  }

  // Initial render
  applyAnnotations(options.annotations);
  renderMedia();
  renderAll();

  return {
    element: root,
    video,
    update,
    setTool,
    setShape,
    play,
    pause,
    togglePlay,
    seek,
    stepFrame,
    startVoiceDictation,
    stopVoiceDictation,
    emitVoiceChunk,
    commit,
    cancelDraft,
    getDraft: () => (draft ? { ...draft, voiceSegments: [...draft.voiceSegments] } : null),
    getAnnotations: () => [...rawAnnotations],
    destroy,
  };
}
