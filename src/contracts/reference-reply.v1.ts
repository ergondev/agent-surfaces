// Canonical v1 contract for universal references, excerpts, media/document/external anchors,
// synced voice dictation segments, and single/batch bidirectional reply envelopes
// (schema: `agent-surfaces.reference-reply.v1`).

import { isSafeSurfaceUrl } from '../core/contracts.js';

export const REFERENCE_REPLY_SCHEMA_VERSION_V1 = 'agent-surfaces.reference-reply.v1' as const;
export type ReferenceReplySchemaVersionV1 = typeof REFERENCE_REPLY_SCHEMA_VERSION_V1;

export const PARTICIPANT_KINDS_V1 = Object.freeze(['user', 'agent', 'system'] as const);
export type ParticipantKindV1 = (typeof PARTICIPANT_KINDS_V1)[number];

export const DISPATCH_MODES_V1 = Object.freeze(['direct', 'batch'] as const);
export type DispatchModeV1 = (typeof DISPATCH_MODES_V1)[number];

export const SPATIAL_SHAPE_KINDS_V1 = Object.freeze([
  'rect',
  'pin',
  'polygon',
  'freehand',
] as const);
export type SpatialShapeKindV1 = (typeof SPATIAL_SHAPE_KINDS_V1)[number];

export const REFERENCE_ANCHOR_KINDS_V1 = Object.freeze([
  'message',
  'text_excerpt',
  'image_region',
  'video_annotation',
  'document_anchor',
  'external_anchor',
] as const);
export type ReferenceAnchorKindV1 = (typeof REFERENCE_ANCHOR_KINDS_V1)[number];

export const DOCUMENT_KINDS_V1 = Object.freeze([
  'markdown',
  'pdf',
  'docx',
  'code',
  'text',
] as const);
export type DocumentKindV1 = (typeof DOCUMENT_KINDS_V1)[number];

export const DOCUMENT_LOCATION_KINDS_V1 = Object.freeze([
  'markdown',
  'pdf',
  'docx',
  'line_range',
] as const);
export type DocumentLocationKindV1 = (typeof DOCUMENT_LOCATION_KINDS_V1)[number];

export const EXTERNAL_SOURCE_KINDS_V1 = Object.freeze([
  'website',
  'desktop_app',
  'game',
] as const);
export type ExternalSourceKindV1 = (typeof EXTERNAL_SOURCE_KINDS_V1)[number];

export const MAX_POLYGON_POINTS_V1 = 512;
export const MIN_POLYGON_POINTS_V1 = 3;
export const MAX_FREEHAND_POINTS_V1 = 2048;
export const MIN_FREEHAND_POINTS_V1 = 2;

const PARTICIPANT_KIND_SET = new Set<string>(PARTICIPANT_KINDS_V1);
const DISPATCH_MODE_SET = new Set<string>(DISPATCH_MODES_V1);
const SPATIAL_SHAPE_KIND_SET = new Set<string>(SPATIAL_SHAPE_KINDS_V1);
const REFERENCE_ANCHOR_KIND_SET = new Set<string>(REFERENCE_ANCHOR_KINDS_V1);
const DOCUMENT_KIND_SET = new Set<string>(DOCUMENT_KINDS_V1);
const DOCUMENT_LOCATION_KIND_SET = new Set<string>(DOCUMENT_LOCATION_KINDS_V1);
const EXTERNAL_SOURCE_KIND_SET = new Set<string>(EXTERNAL_SOURCE_KINDS_V1);
const UNSAFE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

const NON_WHITESPACE_RE = /\S/;
// RFC 3339 date-time with mandatory timezone designator (`Z`/`z` or `±HH:MM`).
// Captures YYYY, MM, DD for strict calendar-date validation (no leap seconds `:60`).
const RFC3339_DATE_TIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

export interface ReplyAuthorV1 {
  readonly kind: ParticipantKindV1;
  readonly id: string;
  readonly label?: string;
}

export interface NormalizedPointV1 {
  readonly x: number;
  readonly y: number;
}

export interface RectShapeV1 {
  readonly kind: 'rect';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PinShapeV1 {
  readonly kind: 'pin';
  readonly x: number;
  readonly y: number;
}

export interface PolygonShapeV1 {
  readonly kind: 'polygon';
  readonly points: readonly NormalizedPointV1[];
}

export interface FreehandShapeV1 {
  readonly kind: 'freehand';
  readonly points: readonly NormalizedPointV1[];
}

export type SpatialShapeV1 = RectShapeV1 | PinShapeV1 | PolygonShapeV1 | FreehandShapeV1;

export interface VoiceNoteSegmentV1 {
  readonly startMs: number;
  readonly endMs: number;
  readonly transcript: string;
  /**
   * Optional safe surface URL or opaque asset lookup key.
   * Opaque IDs are host lookup keys and must never be used as raw filesystem paths or `src` URLs.
   */
  readonly audioRef?: string;
}

export interface TextSpanV1 {
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface ClipSpanMsV1 {
  readonly startMs: number;
  readonly endMs: number;
}

export interface MarkdownDocumentLocationV1 {
  readonly kind: 'markdown';
  readonly headingId?: string;
  readonly blockIndex?: number;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface PdfDocumentLocationV1 {
  readonly kind: 'pdf';
  readonly pageNumber: number;
  readonly shape?: SpatialShapeV1;
  readonly textSpan?: TextSpanV1;
}

export interface DocxDocumentLocationV1 {
  readonly kind: 'docx';
  readonly sectionId?: string;
  readonly paragraphIndex?: number;
  readonly startOffset?: number;
  readonly endOffset?: number;
}

export interface LineRangeDocumentLocationV1 {
  readonly kind: 'line_range';
  readonly startLine: number;
  readonly endLine: number;
  readonly startColumn?: number;
  readonly endColumn?: number;
}

export type DocumentLocationV1 =
  | MarkdownDocumentLocationV1
  | PdfDocumentLocationV1
  | DocxDocumentLocationV1
  | LineRangeDocumentLocationV1;

export interface MessageReferenceAnchorV1 {
  readonly kind: 'message';
  readonly messageId: string;
  readonly threadId?: string;
  readonly partId?: string;
  readonly authorKind?: ParticipantKindV1;
  readonly quote?: string;
}

export interface TextExcerptAnchorV1 {
  readonly kind: 'text_excerpt';
  readonly sourceId: string;
  readonly quote: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface ImageRegionAnchorV1 {
  readonly kind: 'image_region';
  readonly mediaId: string;
  readonly uri?: string;
  readonly shape: SpatialShapeV1;
  readonly label?: string;
}

export interface VideoAnnotationAnchorV1 {
  readonly kind: 'video_annotation';
  readonly mediaId: string;
  readonly uri?: string;
  readonly timestampMs: number;
  readonly endMs?: number;
  readonly shape?: SpatialShapeV1;
  readonly persistShapeAcrossSpan?: boolean;
  readonly voiceSegments?: readonly VoiceNoteSegmentV1[];
  readonly label?: string;
}

export interface DocumentAnchorV1 {
  readonly kind: 'document_anchor';
  readonly documentKind: DocumentKindV1;
  readonly uri: string;
  readonly title?: string;
  readonly quote?: string;
  readonly location: DocumentLocationV1;
}

export interface ExternalAnchorV1 {
  readonly kind: 'external_anchor';
  readonly sourceKind: ExternalSourceKindV1;
  readonly title?: string;
  readonly url?: string;
  readonly selector?: string;
  readonly appName?: string;
  readonly windowTitle?: string;
  readonly shape?: SpatialShapeV1;
  readonly clipSpanMs?: ClipSpanMsV1;
}

export type ReferenceAnchorV1 =
  | MessageReferenceAnchorV1
  | TextExcerptAnchorV1
  | ImageRegionAnchorV1
  | VideoAnnotationAnchorV1
  | DocumentAnchorV1
  | ExternalAnchorV1;

export interface ReplyItemV1 {
  readonly itemId: string;
  readonly anchor: ReferenceAnchorV1;
  readonly noteText?: string;
  readonly voiceSegments?: readonly VoiceNoteSegmentV1[];
  readonly createdAt: string;
}

export interface ReplyBatchEnvelopeV1 {
  readonly schemaVersion: ReferenceReplySchemaVersionV1;
  readonly replyId: string;
  readonly dispatchMode: DispatchModeV1;
  readonly author: ReplyAuthorV1;
  readonly items: readonly ReplyItemV1[];
  readonly summaryText?: string;
  readonly createdAt: string;
}

export type ReferenceReplyValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const DISALLOWED_AUDIO_REF_WS_RE = /[\u0085\uFEFF]/;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Validates `audioRef` as either a safe surface URL (when it has a URI scheme)
 * or an opaque asset lookup key free of ASCII control characters, U+0085/U+FEFF,
 * backslashes, or path-traversal segments (`..`).
 *
 * Opaque IDs are host lookup keys and must never be used as raw filesystem paths or `src` URLs.
 */
function isSafeAudioRef(value: unknown): value is string {
  if (!isNonEmptyString(value)) {
    return false;
  }
  if (CONTROL_CHAR_RE.test(value) || DISALLOWED_AUDIO_REF_WS_RE.test(value) || value.includes('\\')) {
    return false;
  }
  const trimmed = value.trim();
  if (SCHEME_PREFIX_RE.test(trimmed)) {
    return isSafeSurfaceUrl(trimmed);
  }
  return !trimmed.split('/').includes('..');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && NON_WHITESPACE_RE.test(value);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isRfc3339DateTime(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = RFC3339_DATE_TIME_RE.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const maxDay = month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month] ?? 0);
  return day >= 1 && day <= maxDay;
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafePositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isNormalizedCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function formatUnexpectedValue(value: unknown): string {
  if (typeof value === 'string') {
    return `"${value}"`;
  }
  if (value === null) {
    return 'null';
  }
  return `<${typeof value}>`;
}

function checkAllowedKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): string | null {
  const allowedSet = new Set<string>([...required, ...optional]);
  for (const key of required) {
    if (!hasOwn(record, key)) {
      return `${label}: missing required property "${key}"`;
    }
  }
  for (const key of Object.keys(record)) {
    if (UNSAFE_KEYS.has(key)) {
      return `${label}: forbidden property "${key}"`;
    }
    if (!allowedSet.has(key)) {
      return `${label}: unexpected property "${key}"`;
    }
  }
  return null;
}

function checkOptionalNonEmptyString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string | null {
  if (hasOwn(record, key) && !isNonEmptyString(record[key])) {
    return `${label}: ${key} must be a non-empty string`;
  }
  return null;
}

export function isParticipantKindV1(value: unknown): value is ParticipantKindV1 {
  return typeof value === 'string' && PARTICIPANT_KIND_SET.has(value);
}

export function isDispatchModeV1(value: unknown): value is DispatchModeV1 {
  return typeof value === 'string' && DISPATCH_MODE_SET.has(value);
}

export function isSpatialShapeKindV1(value: unknown): value is SpatialShapeKindV1 {
  return typeof value === 'string' && SPATIAL_SHAPE_KIND_SET.has(value);
}

export function isReferenceAnchorKindV1(value: unknown): value is ReferenceAnchorKindV1 {
  return typeof value === 'string' && REFERENCE_ANCHOR_KIND_SET.has(value);
}

export function isDocumentKindV1(value: unknown): value is DocumentKindV1 {
  return typeof value === 'string' && DOCUMENT_KIND_SET.has(value);
}

export function isDocumentLocationKindV1(value: unknown): value is DocumentLocationKindV1 {
  return typeof value === 'string' && DOCUMENT_LOCATION_KIND_SET.has(value);
}

export function isExternalSourceKindV1(value: unknown): value is ExternalSourceKindV1 {
  return typeof value === 'string' && EXTERNAL_SOURCE_KIND_SET.has(value);
}

function validateNormalizedPoint(
  value: unknown,
  label: string,
): ReferenceReplyValidationResult<NormalizedPointV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  const keyErr = checkAllowedKeys(value, ['x', 'y'], [], label);
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }
  if (!isNormalizedCoord(value.x)) {
    return { ok: false, error: `${label}: x must be a finite number in [0, 1]` };
  }
  if (!isNormalizedCoord(value.y)) {
    return { ok: false, error: `${label}: y must be a finite number in [0, 1]` };
  }
  return { ok: true, value: value as unknown as NormalizedPointV1 };
}

export function validateSpatialShapeV1(
  value: unknown,
  label = 'shape',
): ReferenceReplyValidationResult<SpatialShapeV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  if (!hasOwn(value, 'kind')) {
    return { ok: false, error: `${label}: missing required property "kind"` };
  }
  if (!isSpatialShapeKindV1(value.kind)) {
    return {
      ok: false,
      error: `${label}: unknown kind ${formatUnexpectedValue(value.kind)}`,
    };
  }

  switch (value.kind) {
    case 'rect': {
      const keyErr = checkAllowedKeys(value, ['kind', 'x', 'y', 'width', 'height'], [], label);
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isNormalizedCoord(value.x) || !isNormalizedCoord(value.y)) {
        return { ok: false, error: `${label}: x and y must be finite numbers in [0, 1]` };
      }
      if (
        typeof value.width !== 'number' ||
        !Number.isFinite(value.width) ||
        value.width <= 0 ||
        value.width > 1
      ) {
        return { ok: false, error: `${label}: width must be a finite number in (0, 1]` };
      }
      if (
        typeof value.height !== 'number' ||
        !Number.isFinite(value.height) ||
        value.height <= 0 ||
        value.height > 1
      ) {
        return { ok: false, error: `${label}: height must be a finite number in (0, 1]` };
      }
      if (value.x + value.width > 1) {
        return { ok: false, error: `${label}: x + width must be <= 1` };
      }
      if (value.y + value.height > 1) {
        return { ok: false, error: `${label}: y + height must be <= 1` };
      }
      break;
    }
    case 'pin': {
      const keyErr = checkAllowedKeys(value, ['kind', 'x', 'y'], [], label);
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isNormalizedCoord(value.x) || !isNormalizedCoord(value.y)) {
        return { ok: false, error: `${label}: x and y must be finite numbers in [0, 1]` };
      }
      break;
    }
    case 'polygon':
    case 'freehand': {
      const keyErr = checkAllowedKeys(value, ['kind', 'points'], [], label);
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!Array.isArray(value.points)) {
        return { ok: false, error: `${label}: points must be an array` };
      }
      const minPts = value.kind === 'polygon' ? MIN_POLYGON_POINTS_V1 : MIN_FREEHAND_POINTS_V1;
      const maxPts = value.kind === 'polygon' ? MAX_POLYGON_POINTS_V1 : MAX_FREEHAND_POINTS_V1;
      if (value.points.length < minPts || value.points.length > maxPts) {
        return {
          ok: false,
          error: `${label}: ${value.kind} requires between ${minPts} and ${maxPts} points`,
        };
      }
      for (let i = 0; i < value.points.length; i++) {
        const ptErr = validateNormalizedPoint(value.points[i], `${label}.points[${i}]`);
        if (!ptErr.ok) {
          return ptErr;
        }
      }
      break;
    }
  }

  return { ok: true, value: value as unknown as SpatialShapeV1 };
}

export function validateVoiceNoteSegmentV1(
  value: unknown,
  label = 'voiceSegment',
): ReferenceReplyValidationResult<VoiceNoteSegmentV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  const keyErr = checkAllowedKeys(
    value,
    ['startMs', 'endMs', 'transcript'],
    ['audioRef'],
    label,
  );
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }
  if (!isFiniteNonNegativeNumber(value.startMs)) {
    return { ok: false, error: `${label}: startMs must be a finite number >= 0` };
  }
  if (!isFiniteNonNegativeNumber(value.endMs)) {
    return { ok: false, error: `${label}: endMs must be a finite number >= 0` };
  }
  if (value.endMs < value.startMs) {
    return { ok: false, error: `${label}: endMs must be >= startMs` };
  }
  if (!isNonEmptyString(value.transcript)) {
    return { ok: false, error: `${label}: transcript must be a non-empty string` };
  }
  if (hasOwn(value, 'audioRef') && !isSafeAudioRef(value.audioRef)) {
    return {
      ok: false,
      error: `${label}: audioRef must be a safe opaque identifier or safe surface URL`,
    };
  }
  return { ok: true, value: value as unknown as VoiceNoteSegmentV1 };
}

function validateVoiceSegments(
  value: unknown,
  label: string,
): ReferenceReplyValidationResult<readonly VoiceNoteSegmentV1[]> {
  if (!Array.isArray(value)) {
    return { ok: false, error: `${label}: must be an array` };
  }
  for (let i = 0; i < value.length; i++) {
    const segResult = validateVoiceNoteSegmentV1(value[i], `${label}[${i}]`);
    if (!segResult.ok) {
      return segResult;
    }
  }
  return { ok: true, value: value as unknown as readonly VoiceNoteSegmentV1[] };
}

function validateTextSpan(
  value: unknown,
  label: string,
): ReferenceReplyValidationResult<TextSpanV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  const keyErr = checkAllowedKeys(value, ['startOffset', 'endOffset'], [], label);
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }
  if (!isSafeNonNegativeInteger(value.startOffset)) {
    return { ok: false, error: `${label}: startOffset must be a safe integer >= 0` };
  }
  if (!isSafeNonNegativeInteger(value.endOffset)) {
    return { ok: false, error: `${label}: endOffset must be a safe integer >= 0` };
  }
  if (value.endOffset < value.startOffset) {
    return { ok: false, error: `${label}: endOffset must be >= startOffset` };
  }
  return { ok: true, value: value as unknown as TextSpanV1 };
}

function validateClipSpanMs(
  value: unknown,
  label: string,
): ReferenceReplyValidationResult<ClipSpanMsV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  const keyErr = checkAllowedKeys(value, ['startMs', 'endMs'], [], label);
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }
  if (!isFiniteNonNegativeNumber(value.startMs)) {
    return { ok: false, error: `${label}: startMs must be a finite number >= 0` };
  }
  if (!isFiniteNonNegativeNumber(value.endMs)) {
    return { ok: false, error: `${label}: endMs must be a finite number >= 0` };
  }
  if (value.endMs < value.startMs) {
    return { ok: false, error: `${label}: endMs must be >= startMs` };
  }
  return { ok: true, value: value as unknown as ClipSpanMsV1 };
}

export function validateDocumentLocationV1(
  value: unknown,
  label = 'location',
): ReferenceReplyValidationResult<DocumentLocationV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  if (!hasOwn(value, 'kind')) {
    return { ok: false, error: `${label}: missing required property "kind"` };
  }
  if (!isDocumentLocationKindV1(value.kind)) {
    return {
      ok: false,
      error: `${label}: unknown kind ${formatUnexpectedValue(value.kind)}`,
    };
  }

  switch (value.kind) {
    case 'markdown': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind'],
        ['headingId', 'blockIndex', 'startLine', 'endLine'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      const hasHeadingId = hasOwn(value, 'headingId');
      const hasBlockIndex = hasOwn(value, 'blockIndex');
      const hasStartLine = hasOwn(value, 'startLine');
      const hasEndLine = hasOwn(value, 'endLine');
      if (!hasHeadingId && !hasBlockIndex && !hasStartLine && !hasEndLine) {
        return {
          ok: false,
          error: `${label}: markdown location requires at least one locator field`,
        };
      }
      const headingErr = checkOptionalNonEmptyString(value, 'headingId', label);
      if (headingErr !== null) {
        return { ok: false, error: headingErr };
      }
      if (hasBlockIndex && !isSafeNonNegativeInteger(value.blockIndex)) {
        return { ok: false, error: `${label}: blockIndex must be a safe integer >= 0` };
      }
      if (hasStartLine && !isSafePositiveInteger(value.startLine)) {
        return { ok: false, error: `${label}: startLine must be a safe integer >= 1` };
      }
      if (hasEndLine && !isSafePositiveInteger(value.endLine)) {
        return { ok: false, error: `${label}: endLine must be a safe integer >= 1` };
      }
      if (
        hasStartLine &&
        hasEndLine &&
        (value.endLine as number) < (value.startLine as number)
      ) {
        return { ok: false, error: `${label}: endLine must be >= startLine` };
      }
      break;
    }
    case 'pdf': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'pageNumber'],
        ['shape', 'textSpan'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isSafePositiveInteger(value.pageNumber)) {
        return { ok: false, error: `${label}: pageNumber must be a safe integer >= 1` };
      }
      if (hasOwn(value, 'shape')) {
        const shapeRes = validateSpatialShapeV1(value.shape, `${label}.shape`);
        if (!shapeRes.ok) {
          return shapeRes;
        }
      }
      if (hasOwn(value, 'textSpan')) {
        const spanRes = validateTextSpan(value.textSpan, `${label}.textSpan`);
        if (!spanRes.ok) {
          return spanRes;
        }
      }
      break;
    }
    case 'docx': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind'],
        ['sectionId', 'paragraphIndex', 'startOffset', 'endOffset'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      const hasSectionId = hasOwn(value, 'sectionId');
      const hasParagraphIndex = hasOwn(value, 'paragraphIndex');
      if (!hasSectionId && !hasParagraphIndex) {
        return {
          ok: false,
          error: `${label}: docx location requires sectionId or paragraphIndex`,
        };
      }
      const sectionErr = checkOptionalNonEmptyString(value, 'sectionId', label);
      if (sectionErr !== null) {
        return { ok: false, error: sectionErr };
      }
      if (hasParagraphIndex && !isSafeNonNegativeInteger(value.paragraphIndex)) {
        return { ok: false, error: `${label}: paragraphIndex must be a safe integer >= 0` };
      }
      const hasStartOffset = hasOwn(value, 'startOffset');
      const hasEndOffset = hasOwn(value, 'endOffset');
      if (hasStartOffset && !isSafeNonNegativeInteger(value.startOffset)) {
        return { ok: false, error: `${label}: startOffset must be a safe integer >= 0` };
      }
      if (hasEndOffset && !isSafeNonNegativeInteger(value.endOffset)) {
        return { ok: false, error: `${label}: endOffset must be a safe integer >= 0` };
      }
      if (
        hasStartOffset &&
        hasEndOffset &&
        (value.endOffset as number) < (value.startOffset as number)
      ) {
        return { ok: false, error: `${label}: endOffset must be >= startOffset` };
      }
      break;
    }
    case 'line_range': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'startLine', 'endLine'],
        ['startColumn', 'endColumn'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isSafePositiveInteger(value.startLine)) {
        return { ok: false, error: `${label}: startLine must be a safe integer >= 1` };
      }
      if (!isSafePositiveInteger(value.endLine)) {
        return { ok: false, error: `${label}: endLine must be a safe integer >= 1` };
      }
      if (value.endLine < value.startLine) {
        return { ok: false, error: `${label}: endLine must be >= startLine` };
      }
      const hasStartCol = hasOwn(value, 'startColumn');
      const hasEndCol = hasOwn(value, 'endColumn');
      if (hasStartCol && !isSafePositiveInteger(value.startColumn)) {
        return { ok: false, error: `${label}: startColumn must be a safe integer >= 1` };
      }
      if (hasEndCol && !isSafePositiveInteger(value.endColumn)) {
        return { ok: false, error: `${label}: endColumn must be a safe integer >= 1` };
      }
      if (
        value.startLine === value.endLine &&
        hasStartCol &&
        hasEndCol &&
        (value.endColumn as number) < (value.startColumn as number)
      ) {
        return {
          ok: false,
          error: `${label}: endColumn must be >= startColumn on the same line`,
        };
      }
      break;
    }
  }

  return { ok: true, value: value as unknown as DocumentLocationV1 };
}

export function validateReferenceAnchorV1(
  value: unknown,
  label = 'anchor',
): ReferenceReplyValidationResult<ReferenceAnchorV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  if (!hasOwn(value, 'kind')) {
    return { ok: false, error: `${label}: missing required property "kind"` };
  }
  if (!isReferenceAnchorKindV1(value.kind)) {
    return {
      ok: false,
      error: `${label}: unknown kind ${formatUnexpectedValue(value.kind)}`,
    };
  }

  switch (value.kind) {
    case 'message': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'messageId'],
        ['threadId', 'partId', 'authorKind', 'quote'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isNonEmptyString(value.messageId)) {
        return { ok: false, error: `${label}: messageId must be a non-empty string` };
      }
      for (const optKey of ['threadId', 'partId', 'quote'] as const) {
        const err = checkOptionalNonEmptyString(value, optKey, label);
        if (err !== null) {
          return { ok: false, error: err };
        }
      }
      if (hasOwn(value, 'authorKind') && !isParticipantKindV1(value.authorKind)) {
        return {
          ok: false,
          error: `${label}: unknown authorKind ${formatUnexpectedValue(value.authorKind)}`,
        };
      }
      break;
    }
    case 'text_excerpt': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'sourceId', 'quote'],
        ['prefix', 'suffix', 'startOffset', 'endOffset', 'startLine', 'endLine'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isNonEmptyString(value.sourceId)) {
        return { ok: false, error: `${label}: sourceId must be a non-empty string` };
      }
      if (!isNonEmptyString(value.quote)) {
        return { ok: false, error: `${label}: quote must be a non-empty string` };
      }
      if (hasOwn(value, 'prefix') && typeof value.prefix !== 'string') {
        return { ok: false, error: `${label}: prefix must be a string` };
      }
      if (hasOwn(value, 'suffix') && typeof value.suffix !== 'string') {
        return { ok: false, error: `${label}: suffix must be a string` };
      }
      const hasStartOffset = hasOwn(value, 'startOffset');
      const hasEndOffset = hasOwn(value, 'endOffset');
      if (hasStartOffset && !isSafeNonNegativeInteger(value.startOffset)) {
        return { ok: false, error: `${label}: startOffset must be a safe integer >= 0` };
      }
      if (hasEndOffset && !isSafeNonNegativeInteger(value.endOffset)) {
        return { ok: false, error: `${label}: endOffset must be a safe integer >= 0` };
      }
      if (
        hasStartOffset &&
        hasEndOffset &&
        (value.endOffset as number) < (value.startOffset as number)
      ) {
        return { ok: false, error: `${label}: endOffset must be >= startOffset` };
      }
      const hasStartLine = hasOwn(value, 'startLine');
      const hasEndLine = hasOwn(value, 'endLine');
      if (hasStartLine && !isSafePositiveInteger(value.startLine)) {
        return { ok: false, error: `${label}: startLine must be a safe integer >= 1` };
      }
      if (hasEndLine && !isSafePositiveInteger(value.endLine)) {
        return { ok: false, error: `${label}: endLine must be a safe integer >= 1` };
      }
      if (
        hasStartLine &&
        hasEndLine &&
        (value.endLine as number) < (value.startLine as number)
      ) {
        return { ok: false, error: `${label}: endLine must be >= startLine` };
      }
      break;
    }
    case 'image_region': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'mediaId', 'shape'],
        ['uri', 'label'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isNonEmptyString(value.mediaId)) {
        return { ok: false, error: `${label}: mediaId must be a non-empty string` };
      }
      if (hasOwn(value, 'uri')) {
        if (!isNonEmptyString(value.uri) || !isSafeSurfaceUrl(value.uri)) {
          return { ok: false, error: `${label}: uri must be a safe surface URL` };
        }
      }
      const labelErr = checkOptionalNonEmptyString(value, 'label', label);
      if (labelErr !== null) {
        return { ok: false, error: labelErr };
      }
      const shapeRes = validateSpatialShapeV1(value.shape, `${label}.shape`);
      if (!shapeRes.ok) {
        return shapeRes;
      }
      break;
    }
    case 'video_annotation': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'mediaId', 'timestampMs'],
        ['uri', 'endMs', 'shape', 'persistShapeAcrossSpan', 'voiceSegments', 'label'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isNonEmptyString(value.mediaId)) {
        return { ok: false, error: `${label}: mediaId must be a non-empty string` };
      }
      if (!isFiniteNonNegativeNumber(value.timestampMs)) {
        return { ok: false, error: `${label}: timestampMs must be a finite number >= 0` };
      }
      if (hasOwn(value, 'uri')) {
        if (!isNonEmptyString(value.uri) || !isSafeSurfaceUrl(value.uri)) {
          return { ok: false, error: `${label}: uri must be a safe surface URL` };
        }
      }
      const hasEndMs = hasOwn(value, 'endMs');
      if (hasEndMs) {
        if (!isFiniteNonNegativeNumber(value.endMs)) {
          return { ok: false, error: `${label}: endMs must be a finite number >= 0` };
        }
        if (value.endMs < value.timestampMs) {
          return { ok: false, error: `${label}: endMs must be >= timestampMs` };
        }
      }
      const hasShape = hasOwn(value, 'shape');
      if (hasShape) {
        const shapeRes = validateSpatialShapeV1(value.shape, `${label}.shape`);
        if (!shapeRes.ok) {
          return shapeRes;
        }
      }
      if (hasOwn(value, 'persistShapeAcrossSpan')) {
        if (typeof value.persistShapeAcrossSpan !== 'boolean') {
          return { ok: false, error: `${label}: persistShapeAcrossSpan must be a boolean` };
        }
        if (value.persistShapeAcrossSpan && (!hasShape || !hasEndMs)) {
          return {
            ok: false,
            error: `${label}: persistShapeAcrossSpan requires both shape and endMs`,
          };
        }
      }
      if (hasOwn(value, 'voiceSegments')) {
        const segRes = validateVoiceSegments(value.voiceSegments, `${label}.voiceSegments`);
        if (!segRes.ok) {
          return segRes;
        }
      }
      const labelErr = checkOptionalNonEmptyString(value, 'label', label);
      if (labelErr !== null) {
        return { ok: false, error: labelErr };
      }
      break;
    }
    case 'document_anchor': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'documentKind', 'uri', 'location'],
        ['title', 'quote'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isDocumentKindV1(value.documentKind)) {
        return {
          ok: false,
          error: `${label}: unknown documentKind ${formatUnexpectedValue(value.documentKind)}`,
        };
      }
      if (!isNonEmptyString(value.uri) || !isSafeSurfaceUrl(value.uri)) {
        return { ok: false, error: `${label}: uri must be a safe surface URL` };
      }
      const titleErr = checkOptionalNonEmptyString(value, 'title', label);
      if (titleErr !== null) {
        return { ok: false, error: titleErr };
      }
      const quoteErr = checkOptionalNonEmptyString(value, 'quote', label);
      if (quoteErr !== null) {
        return { ok: false, error: quoteErr };
      }
      const locRes = validateDocumentLocationV1(value.location, `${label}.location`);
      if (!locRes.ok) {
        return locRes;
      }
      break;
    }
    case 'external_anchor': {
      const keyErr = checkAllowedKeys(
        value,
        ['kind', 'sourceKind'],
        ['title', 'url', 'selector', 'appName', 'windowTitle', 'shape', 'clipSpanMs'],
        label,
      );
      if (keyErr !== null) {
        return { ok: false, error: keyErr };
      }
      if (!isExternalSourceKindV1(value.sourceKind)) {
        return {
          ok: false,
          error: `${label}: unknown sourceKind ${formatUnexpectedValue(value.sourceKind)}`,
        };
      }
      const hasUrl = hasOwn(value, 'url');
      if (value.sourceKind === 'website' && !hasUrl) {
        return { ok: false, error: `${label}: website sourceKind requires url` };
      }
      if (hasUrl) {
        if (!isNonEmptyString(value.url) || !isSafeSurfaceUrl(value.url)) {
          return { ok: false, error: `${label}: url must be a safe surface URL` };
        }
      }
      for (const optKey of ['title', 'selector', 'appName', 'windowTitle'] as const) {
        const err = checkOptionalNonEmptyString(value, optKey, label);
        if (err !== null) {
          return { ok: false, error: err };
        }
      }
      if (hasOwn(value, 'shape')) {
        const shapeRes = validateSpatialShapeV1(value.shape, `${label}.shape`);
        if (!shapeRes.ok) {
          return shapeRes;
        }
      }
      if (hasOwn(value, 'clipSpanMs')) {
        const clipRes = validateClipSpanMs(value.clipSpanMs, `${label}.clipSpanMs`);
        if (!clipRes.ok) {
          return clipRes;
        }
      }
      break;
    }
  }

  return { ok: true, value: value as unknown as ReferenceAnchorV1 };
}

export function validateReplyAuthorV1(
  value: unknown,
  label = 'author',
): ReferenceReplyValidationResult<ReplyAuthorV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  const keyErr = checkAllowedKeys(value, ['kind', 'id'], ['label'], label);
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }
  if (!isParticipantKindV1(value.kind)) {
    return {
      ok: false,
      error: `${label}: unknown kind ${formatUnexpectedValue(value.kind)}`,
    };
  }
  if (!isNonEmptyString(value.id)) {
    return { ok: false, error: `${label}: id must be a non-empty string` };
  }
  const labelErr = checkOptionalNonEmptyString(value, 'label', label);
  if (labelErr !== null) {
    return { ok: false, error: labelErr };
  }
  return { ok: true, value: value as unknown as ReplyAuthorV1 };
}

export function validateReplyItemV1(
  value: unknown,
  label = 'item',
): ReferenceReplyValidationResult<ReplyItemV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}: expected an object` };
  }
  const keyErr = checkAllowedKeys(
    value,
    ['itemId', 'anchor', 'createdAt'],
    ['noteText', 'voiceSegments'],
    label,
  );
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }
  if (!isNonEmptyString(value.itemId)) {
    return { ok: false, error: `${label}: itemId must be a non-empty string` };
  }
  if (!isRfc3339DateTime(value.createdAt)) {
    return { ok: false, error: `${label}: createdAt must be an RFC 3339 date-time string` };
  }
  const noteErr = checkOptionalNonEmptyString(value, 'noteText', label);
  if (noteErr !== null) {
    return { ok: false, error: noteErr };
  }
  if (hasOwn(value, 'voiceSegments')) {
    const segRes = validateVoiceSegments(value.voiceSegments, `${label}.voiceSegments`);
    if (!segRes.ok) {
      return segRes;
    }
  }
  const anchorRes = validateReferenceAnchorV1(value.anchor, `${label}.anchor`);
  if (!anchorRes.ok) {
    return anchorRes;
  }
  return { ok: true, value: value as unknown as ReplyItemV1 };
}

export function validateReplyBatchEnvelopeV1(
  value: unknown,
): ReferenceReplyValidationResult<ReplyBatchEnvelopeV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'envelope: expected an object' };
  }
  const keyErr = checkAllowedKeys(
    value,
    ['schemaVersion', 'replyId', 'dispatchMode', 'author', 'items', 'createdAt'],
    ['summaryText'],
    'envelope',
  );
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }
  if (value.schemaVersion !== REFERENCE_REPLY_SCHEMA_VERSION_V1) {
    return {
      ok: false,
      error: `envelope: schemaVersion must be "${REFERENCE_REPLY_SCHEMA_VERSION_V1}"`,
    };
  }
  if (!isNonEmptyString(value.replyId)) {
    return { ok: false, error: 'envelope: replyId must be a non-empty string' };
  }
  if (!isDispatchModeV1(value.dispatchMode)) {
    return {
      ok: false,
      error: `envelope: unknown dispatchMode ${formatUnexpectedValue(value.dispatchMode)}`,
    };
  }
  if (!isRfc3339DateTime(value.createdAt)) {
    return { ok: false, error: 'envelope: createdAt must be an RFC 3339 date-time string' };
  }
  const summaryErr = checkOptionalNonEmptyString(value, 'summaryText', 'envelope');
  if (summaryErr !== null) {
    return { ok: false, error: summaryErr };
  }
  const authorRes = validateReplyAuthorV1(value.author, 'envelope.author');
  if (!authorRes.ok) {
    return authorRes;
  }
  if (!Array.isArray(value.items)) {
    return { ok: false, error: 'envelope: items must be an array' };
  }
  if (value.items.length === 0) {
    return { ok: false, error: 'envelope: items must be non-empty' };
  }
  if (value.dispatchMode === 'direct' && value.items.length !== 1) {
    return { ok: false, error: 'envelope: direct dispatchMode requires exactly 1 item' };
  }
  const seenItemIds = new Set<string>();
  for (let i = 0; i < value.items.length; i++) {
    const itemRes = validateReplyItemV1(value.items[i], `envelope.items[${i}]`);
    if (!itemRes.ok) {
      return itemRes;
    }
    if (seenItemIds.has(itemRes.value.itemId)) {
      return {
        ok: false,
        error: `envelope: duplicate itemId "${itemRes.value.itemId}"`,
      };
    }
    seenItemIds.add(itemRes.value.itemId);
  }
  return { ok: true, value: value as unknown as ReplyBatchEnvelopeV1 };
}

export function parseReplyBatchEnvelopeV1(value: unknown): ReplyBatchEnvelopeV1 {
  const result = validateReplyBatchEnvelopeV1(value);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}
