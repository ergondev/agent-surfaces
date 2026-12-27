import {
  validateDocumentLocationV1,
  validateReferenceAnchorV1,
  type DocumentAnchorV1,
  type DocumentLocationV1,
  type DocxDocumentLocationV1,
  type MarkdownDocumentLocationV1,
  type PdfDocumentLocationV1,
  type RectShapeV1,
} from '../contracts/reference-reply.v1.js';
import { findPlainRange } from './bidi.js';
import { clearChildren } from './dom.js';
import { renderSafeMarkdown, type MarkdownRenderOptions } from './markdown.js';
import { resolveSafeLinkUrl, revealBidiControls, setAttrIfChanged } from './security.js';

export type DocumentPreviewKind = 'markdown' | 'pdf' | 'docx';

export interface DocumentPreviewPin {
  readonly id: string;
  readonly anchor: DocumentAnchorV1;
  readonly noteText?: string | undefined;
  readonly createdAt?: string | undefined;
}

export interface DocumentPreviewEmission {
  readonly anchor: DocumentAnchorV1;
  readonly noteText?: string | undefined;
}

export interface DocumentPreviewDiagnostic {
  readonly code: 'unsafe_url' | 'invalid_anchor' | 'blocked_image' | 'adapter_error';
  readonly detail: string;
}

export interface MarkdownDocumentSource {
  readonly kind: 'markdown';
  readonly uri: string;
  readonly title?: string | undefined;
  readonly content: string;
}

export interface PdfTextRun {
  readonly text: string;
  /** Normalized [0..1] bounding box relative to the rendered page. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly startOffset?: number | undefined;
  readonly endOffset?: number | undefined;
}

export interface PdfRenderedPage {
  readonly width: number;
  readonly height: number;
  readonly element?: HTMLElement | HTMLCanvasElement | undefined;
  readonly textRuns?: readonly PdfTextRun[] | undefined;
  readonly textContent?: string | undefined;
}

export interface PdfPageRendererAdapter {
  readonly pageCount: number;
  renderPage(
    pageNumber: number,
    options: {
      readonly document: Document;
      readonly signal?: AbortSignal | undefined;
    },
  ): PdfRenderedPage | Promise<PdfRenderedPage>;
}

export interface PdfDocumentSource {
  readonly kind: 'pdf';
  readonly uri: string;
  readonly title?: string | undefined;
  readonly adapter: PdfPageRendererAdapter;
  readonly initialPage?: number | undefined;
}

export interface DocxParagraphBlock {
  readonly kind: 'paragraph';
  readonly text: string;
  readonly style?: 'normal' | 'quote' | 'caption' | undefined;
}

export interface DocxHeadingBlock {
  readonly kind: 'heading';
  readonly level: 1 | 2 | 3 | 4;
  readonly text: string;
  readonly id?: string | undefined;
}

export interface DocxTableBlock {
  readonly kind: 'table';
  readonly headers?: readonly string[] | undefined;
  readonly rows: readonly (readonly string[])[];
  readonly caption?: string | undefined;
}

export type DocxBlock = DocxParagraphBlock | DocxHeadingBlock | DocxTableBlock;

export interface DocxSection {
  readonly id: string;
  readonly title?: string | undefined;
  readonly blocks: readonly DocxBlock[];
}

export interface DocxStructuredDocument {
  readonly sections: readonly DocxSection[];
}

export interface DocxDocumentSourceAdapter {
  extract(): DocxStructuredDocument | Promise<DocxStructuredDocument>;
}

export interface DocxDocumentSource {
  readonly kind: 'docx';
  readonly uri: string;
  readonly title?: string | undefined;
  readonly document?: DocxStructuredDocument | undefined;
  readonly adapter?: DocxDocumentSourceAdapter | undefined;
}

export type DocumentPreviewSource =
  | MarkdownDocumentSource
  | PdfDocumentSource
  | DocxDocumentSource;

export interface DocumentPreviewOptions {
  readonly document?: Document | undefined;
  readonly source: DocumentPreviewSource;
  readonly pins?: readonly DocumentPreviewPin[] | undefined;
  readonly markdownOptions?: Omit<MarkdownRenderOptions, 'onOpenLink' | 'onDiagnostic'> | undefined;
  readonly onReplyDirect?: ((emission: DocumentPreviewEmission) => void) | undefined;
  readonly onAddToTray?: ((emission: DocumentPreviewEmission) => void) | undefined;
  readonly onJumpToPin?: ((pin: DocumentPreviewPin) => void) | undefined;
  readonly onOpenLink?: ((href: string) => void) | undefined;
  readonly onDiagnostic?: ((diagnostic: DocumentPreviewDiagnostic) => void) | undefined;
}

export interface DocumentPreviewController {
  readonly element: HTMLElement;
  update(options: Partial<Omit<DocumentPreviewOptions, 'document'>>): void;
  jumpToLocation(location: DocumentLocationV1): boolean;
  jumpToPin(pinId: string): boolean;
  goToPage(pageNumber: number): Promise<void>;
  getCurrentPage(): number;
  getSelection(): DocumentAnchorV1 | null;
  clearSelection(): void;
  destroy(): void;
}

interface MarkdownBlockEntry {
  readonly blockIndex: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly raw: string;
  readonly isHeading: boolean;
  readonly headingId?: string | undefined;
}

const HEADING_LINE_RE = /^(#{1,6})\s+(\S.*)$/;
const FENCE_LINE_RE = /^```/;
const UL_LINE_RE = /^[-*]\s+/;
const OL_LINE_RE = /^\d+\.\s+/;

function nonEmptyTrimmed(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function slugifyHeading(text: string, seen: Map<string, number>): string {
  const base =
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section';
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count + 1}`;
}

function parseMarkdownBlocks(source: string): MarkdownBlockEntry[] {
  const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlockEntry[] = [];
  const headingCounts = new Map<string, number>();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.trim() === '') {
      i++;
      continue;
    }

    const startLine = i + 1;
    const blockIndex = blocks.length;

    if (FENCE_LINE_RE.test(line)) {
      i++;
      while (i < lines.length && !FENCE_LINE_RE.test(lines[i] ?? '')) {
        i++;
      }
      if (i < lines.length) {
        i++;
      }
      const endLine = i;
      blocks.push({
        blockIndex,
        startLine,
        endLine,
        raw: lines.slice(startLine - 1, endLine).join('\n'),
        isHeading: false,
      });
      continue;
    }

    const headingMatch = HEADING_LINE_RE.exec(line);
    if (headingMatch) {
      const headingText = (headingMatch[2] ?? '').trim();
      const headingId = slugifyHeading(headingText, headingCounts);
      blocks.push({
        blockIndex,
        startLine,
        endLine: startLine,
        raw: line,
        isHeading: true,
        headingId,
      });
      i++;
      continue;
    }

    if (line.startsWith('> ')) {
      while (i < lines.length && (lines[i] ?? '').startsWith('> ')) {
        i++;
      }
      const endLine = i;
      blocks.push({
        blockIndex,
        startLine,
        endLine,
        raw: lines.slice(startLine - 1, endLine).join('\n'),
        isHeading: false,
      });
      continue;
    }

    if (UL_LINE_RE.test(line)) {
      while (i < lines.length && UL_LINE_RE.test(lines[i] ?? '')) {
        i++;
      }
      const endLine = i;
      blocks.push({
        blockIndex,
        startLine,
        endLine,
        raw: lines.slice(startLine - 1, endLine).join('\n'),
        isHeading: false,
      });
      continue;
    }

    if (OL_LINE_RE.test(line)) {
      while (i < lines.length && OL_LINE_RE.test(lines[i] ?? '')) {
        i++;
      }
      const endLine = i;
      blocks.push({
        blockIndex,
        startLine,
        endLine,
        raw: lines.slice(startLine - 1, endLine).join('\n'),
        isHeading: false,
      });
      continue;
    }

    do {
      i++;
    } while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !FENCE_LINE_RE.test(lines[i] ?? '') &&
      !HEADING_LINE_RE.test(lines[i] ?? '') &&
      !(lines[i] ?? '').startsWith('> ') &&
      !UL_LINE_RE.test(lines[i] ?? '') &&
      !OL_LINE_RE.test(lines[i] ?? '')
    );
    const endLine = i;
    blocks.push({
      blockIndex,
      startLine,
      endLine,
      raw: lines.slice(startLine - 1, endLine).join('\n'),
      isHeading: false,
    });
  }

  return blocks;
}

function formatLocationLabel(location: DocumentLocationV1): string {
  switch (location.kind) {
    case 'markdown': {
      const parts: string[] = [];
      if (location.headingId) {
        parts.push(`#${location.headingId}`);
      }
      if (location.startLine !== undefined) {
        if (location.endLine !== undefined && location.endLine !== location.startLine) {
          parts.push(`Lines ${location.startLine}-${location.endLine}`);
        } else {
          parts.push(`Line ${location.startLine}`);
        }
      } else if (location.blockIndex !== undefined && parts.length === 0) {
        parts.push(`Block ${location.blockIndex + 1}`);
      }
      return parts.join(' · ') || 'Markdown';
    }
    case 'pdf': {
      const parts: string[] = [`Page ${location.pageNumber}`];
      if (location.shape) {
        parts.push(location.shape.kind === 'rect' ? 'region' : location.shape.kind);
      }
      if (location.textSpan) {
        parts.push(`chars ${location.textSpan.startOffset}-${location.textSpan.endOffset}`);
      }
      return parts.join(' · ');
    }
    case 'docx': {
      const parts: string[] = [];
      if (location.sectionId) {
        parts.push(`Section ${location.sectionId}`);
      }
      if (location.paragraphIndex !== undefined) {
        parts.push(`¶${location.paragraphIndex + 1}`);
      }
      return parts.join(' · ') || 'Document';
    }
    case 'line_range': {
      if (location.startLine === location.endLine) {
        return `Line ${location.startLine}`;
      }
      return `Lines ${location.startLine}-${location.endLine}`;
    }
  }
}

function normalizeRectFromPoints(x1: number, y1: number, x2: number, y2: number): RectShapeV1 | null {
  const left = clamp01(Math.min(x1, x2));
  const top = clamp01(Math.min(y1, y2));
  const right = clamp01(Math.max(x1, x2));
  const bottom = clamp01(Math.max(y1, y2));
  const width = Math.min(1 - left, right - left);
  const height = Math.min(1 - top, bottom - top);
  if (width <= 0.005 || height <= 0.005) {
    return null;
  }
  return {
    kind: 'rect',
    x: Number(left.toFixed(4)),
    y: Number(top.toFixed(4)),
    width: Number(width.toFixed(4)),
    height: Number(height.toFixed(4)),
  };
}

function readSelectionInElement(
  el: HTMLElement,
  doc: Document,
  rawText?: string,
): {
  quote: string;
  startOffset: number;
  endOffset: number;
} | null {
  const sel = doc.getSelection?.();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return null;
  }
  const { anchorNode, focusNode } = sel;
  if (!anchorNode || !focusNode || !el.contains(anchorNode) || !el.contains(focusNode)) {
    return null;
  }
  const fullText = el.textContent ?? '';
  let drawnStart = -1;
  let drawnEnd = -1;
  try {
    const range = sel.getRangeAt(0);
    if (el.contains(range.startContainer) && el.contains(range.endContainer)) {
      const prefixRange = doc.createRange();
      prefixRange.setStart(el, 0);
      prefixRange.setEnd(range.startContainer, range.startOffset);
      const rawStart = prefixRange.toString().length;
      const selectedRaw = range.toString();
      const rawEnd = rawStart + selectedRaw.length;
      const leadingWs = selectedRaw.length - selectedRaw.trimStart().length;
      const trailingWs = selectedRaw.length - selectedRaw.trimEnd().length;
      drawnStart = rawStart + leadingWs;
      drawnEnd = rawEnd - trailingWs;
    }
  } catch {
    // Fall back to string search if Range APIs are unavailable.
  }

  const quote = sel.toString().trim();
  if (!quote) {
    return null;
  }
  if (drawnStart < 0 || drawnEnd <= drawnStart || drawnEnd > fullText.length) {
    const idx = fullText.indexOf(quote);
    if (idx === -1) {
      return { quote, startOffset: 0, endOffset: quote.length };
    }
    drawnStart = idx;
    drawnEnd = idx + quote.length;
  }
  if (rawText !== undefined && rawText !== fullText) {
    const mapped = findPlainRange(fullText, rawText, drawnStart, drawnEnd);
    const plainQuote = rawText.slice(mapped.start, mapped.end).trim() || quote;
    return { quote: plainQuote, startOffset: mapped.start, endOffset: mapped.end };
  }
  return { quote, startOffset: drawnStart, endOffset: drawnEnd };
}

function buildDocumentAnchor(
  kind: DocumentPreviewKind,
  safeUri: string,
  location: DocumentLocationV1,
  title?: string,
  quote?: string,
): DocumentAnchorV1 {
  const cleanTitle = nonEmptyTrimmed(title);
  const cleanQuote = nonEmptyTrimmed(quote);
  const anchor: {
    kind: 'document_anchor';
    documentKind: DocumentPreviewKind;
    uri: string;
    location: DocumentLocationV1;
    title?: string;
    quote?: string;
  } = {
    kind: 'document_anchor',
    documentKind: kind,
    uri: safeUri,
    location,
  };
  if (cleanTitle !== undefined) {
    anchor.title = cleanTitle;
  }
  if (cleanQuote !== undefined) {
    anchor.quote = cleanQuote;
  }
  return anchor;
}

function getKindBadgeLabel(kind: DocumentPreviewKind): string {
  switch (kind) {
    case 'markdown':
      return 'Markdown';
    case 'pdf':
      return 'PDF';
    case 'docx':
      return 'Word (.docx)';
  }
}

/**
 * Host-agnostic zero-dependency DOM document preview surface for Markdown, PDF, and Word (`.docx`)
 * documents with validated `document_anchor` reference pinning and note attachment.
 */
export function createDocumentPreview(options: DocumentPreviewOptions): DocumentPreviewController {
  const doc = options.document ?? document;
  let currentOptions: DocumentPreviewOptions = { ...options };
  let safeUri: string | null = null;
  let destroyed = false;

  // Shared selection & pin state
  let currentAnchor: DocumentAnchorV1 | null = null;
  let currentPins: DocumentPreviewPin[] = [];
  let mdBlocks: MarkdownBlockEntry[] = [];
  let mdRangeAnchorBlock: MarkdownBlockEntry | null = null;

  // PDF state
  let pdfCurrentPage = 1;
  let pdfPageCount = 0;
  let pdfRenderSeq = 0;
  let pdfAbort: AbortController | null = null;
  let pdfLastRendered: PdfRenderedPage | null = null;
  let cancelPdfDrag: (() => void) | null = null;

  // DOCX state
  let docxLoadSeq = 0;
  let docxData: DocxStructuredDocument | null = null;

  // Build root skeleton
  const root = doc.createElement('section');
  root.className = 'as-doc-preview';
  root.setAttribute('role', 'region');

  const header = doc.createElement('header');
  header.className = 'as-doc-header';

  const headerMeta = doc.createElement('div');
  headerMeta.className = 'as-doc-header-meta';

  const kindBadge = doc.createElement('span');
  kindBadge.className = 'as-doc-kind-badge';

  const titleEl = doc.createElement('span');
  titleEl.className = 'as-doc-title';

  const uriEl = doc.createElement('a');
  uriEl.className = 'as-doc-uri as-link';
  uriEl.setAttribute('rel', 'noopener noreferrer');

  headerMeta.append(kindBadge, titleEl, uriEl);

  const headerControls = doc.createElement('div');
  headerControls.className = 'as-doc-header-controls';

  header.append(headerMeta, headerControls);

  const workspace = doc.createElement('div');
  workspace.className = 'as-doc-workspace';

  const mainPane = doc.createElement('div');
  mainPane.className = 'as-doc-main';

  const viewport = doc.createElement('div');
  viewport.className = 'as-doc-viewport';

  const composer = doc.createElement('div');
  composer.className = 'as-doc-composer';
  composer.hidden = true;

  const composerMeta = doc.createElement('div');
  composerMeta.className = 'as-doc-composer-meta';

  const composerBadge = doc.createElement('span');
  composerBadge.className = 'as-doc-composer-location';

  const composerQuote = doc.createElement('blockquote');
  composerQuote.className = 'as-doc-composer-quote';
  composerQuote.hidden = true;

  composerMeta.append(composerBadge, composerQuote);

  const noteInput = doc.createElement('textarea');
  noteInput.className = 'as-field-input as-doc-note-input';
  noteInput.rows = 2;
  noteInput.setAttribute('aria-label', 'Reference note');
  noteInput.setAttribute('placeholder', 'Add a note for this reference...');

  const composerActions = doc.createElement('div');
  composerActions.className = 'as-doc-composer-actions';

  const clearBtn = doc.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'as-button as-doc-btn';
  clearBtn.textContent = 'Clear';

  const trayBtn = doc.createElement('button');
  trayBtn.type = 'button';
  trayBtn.className = 'as-button as-doc-btn';
  trayBtn.textContent = 'Add to tray';

  const directBtn = doc.createElement('button');
  directBtn.type = 'button';
  directBtn.className = 'as-button as-button-primary as-doc-btn';
  directBtn.textContent = 'Reply directly';

  composerActions.append(clearBtn, trayBtn, directBtn);
  composer.append(composerMeta, noteInput, composerActions);

  mainPane.append(viewport, composer);

  // Pins side margin
  const pinsAside = doc.createElement('aside');
  pinsAside.className = 'as-doc-pins';
  pinsAside.setAttribute('aria-label', 'Pinned references');

  const pinsHeader = doc.createElement('div');
  pinsHeader.className = 'as-doc-pins-header';

  const pinsHeading = doc.createElement('span');
  pinsHeading.className = 'as-doc-pins-title';
  pinsHeading.textContent = 'Pinned notes';

  const pinsCount = doc.createElement('span');
  pinsCount.className = 'as-doc-pins-count';
  pinsCount.textContent = '0';

  pinsHeader.append(pinsHeading, pinsCount);

  const pinsList = doc.createElement('div');
  pinsList.className = 'as-doc-pins-list';

  pinsAside.append(pinsHeader, pinsList);

  workspace.append(mainPane, pinsAside);
  root.append(header, workspace);

  // Track highlighted elements for clean reset
  let highlightedEls: Element[] = [];
  const clearHighlights = (): void => {
    for (const el of highlightedEls) {
      el.removeAttribute('data-as-doc-highlighted');
    }
    highlightedEls = [];
  };

  const highlightElement = (el: Element | null, scroll = true): boolean => {
    if (!el) {
      return false;
    }
    clearHighlights();
    el.setAttribute('data-as-doc-highlighted', 'true');
    highlightedEls.push(el);
    if (scroll && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
    return true;
  };

  const emitDiagnostic = (diagnostic: DocumentPreviewDiagnostic): void => {
    currentOptions.onDiagnostic?.(diagnostic);
  };

  const isPinForCurrentDocument = (pin: DocumentPreviewPin): boolean => {
    if (!safeUri) {
      return false;
    }
    const normalizedPinUri = resolveSafeLinkUrl(pin.anchor.uri);
    return (
      pin.anchor.documentKind === currentOptions.source.kind &&
      normalizedPinUri !== null &&
      normalizedPinUri === safeUri
    );
  };

  const validateAndNormalizePins = (rawPins: readonly DocumentPreviewPin[] | undefined): DocumentPreviewPin[] => {
    if (!rawPins || rawPins.length === 0) {
      return [];
    }
    const valid: DocumentPreviewPin[] = [];
    for (const pin of rawPins) {
      if (!pin || typeof pin !== 'object' || typeof pin.id !== 'string') {
        emitDiagnostic({
          code: 'invalid_anchor',
          detail: 'expected non-null pin object with string id',
        });
        continue;
      }
      const res = validateReferenceAnchorV1(pin.anchor);
      if (!res.ok) {
        emitDiagnostic({ code: 'invalid_anchor', detail: res.error });
        continue;
      }
      if (res.value.kind !== 'document_anchor') {
        emitDiagnostic({
          code: 'invalid_anchor',
          detail: `expected document_anchor pin, received "${res.value.kind}"`,
        });
        continue;
      }
      valid.push({
        ...pin,
        anchor: res.value,
      });
    }
    return valid;
  };

  const setSelection = (anchor: DocumentAnchorV1 | null): void => {
    if (!anchor) {
      currentAnchor = null;
      composer.hidden = true;
      composerBadge.textContent = '';
      composerQuote.textContent = '';
      composerQuote.hidden = true;
      root.removeAttribute('data-as-has-selection');
      return;
    }

    const res = validateReferenceAnchorV1(anchor);
    if (!res.ok || res.value.kind !== 'document_anchor') {
      emitDiagnostic({
        code: 'invalid_anchor',
        detail: res.ok ? `expected document_anchor, received "${res.value.kind}"` : res.error,
      });
      return;
    }

    currentAnchor = res.value;
    composerBadge.textContent = revealBidiControls(formatLocationLabel(currentAnchor.location));
    if (currentAnchor.quote) {
      composerQuote.textContent = revealBidiControls(currentAnchor.quote);
      composerQuote.hidden = false;
    } else {
      composerQuote.textContent = '';
      composerQuote.hidden = true;
    }
    composer.hidden = false;
    root.setAttribute('data-as-has-selection', 'true');
  };

  const emitSelection = (mode: 'direct' | 'tray'): void => {
    if (!currentAnchor) {
      return;
    }
    const res = validateReferenceAnchorV1(currentAnchor);
    if (!res.ok || res.value.kind !== 'document_anchor') {
      emitDiagnostic({
        code: 'invalid_anchor',
        detail: res.ok ? `expected document_anchor, received "${res.value.kind}"` : res.error,
      });
      return;
    }
    const noteText = nonEmptyTrimmed(noteInput.value);
    const emission: DocumentPreviewEmission = noteText
      ? { anchor: res.value, noteText }
      : { anchor: res.value };

    if (mode === 'direct') {
      currentOptions.onReplyDirect?.(emission);
    } else {
      currentOptions.onAddToTray?.(emission);
    }
    noteInput.value = '';
    setSelection(null);
  };

  clearBtn.addEventListener('click', () => {
    setSelection(null);
    clearHighlights();
  });
  trayBtn.addEventListener('click', () => emitSelection('tray'));
  directBtn.addEventListener('click', () => emitSelection('direct'));

  uriEl.addEventListener('click', (ev) => {
    const href = uriEl.getAttribute('href');
    if (href && currentOptions.onOpenLink) {
      ev.preventDefault();
      currentOptions.onOpenLink(href);
    }
  });

  const renderPinsMargin = (): void => {
    clearChildren(pinsList);
    const matchingPins = currentPins.filter(isPinForCurrentDocument);
    pinsCount.textContent = String(matchingPins.length);
    if (matchingPins.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'as-doc-pins-empty';
      empty.textContent = 'No pinned notes yet. Select content to attach a reference.';
      pinsList.appendChild(empty);
      return;
    }

    for (const pin of matchingPins) {
      const card = doc.createElement('button');
      card.type = 'button';
      card.className = 'as-doc-pin-card';
      card.setAttribute('data-as-pin-id', pin.id);

      const loc = doc.createElement('span');
      loc.className = 'as-doc-pin-location';
      loc.textContent = revealBidiControls(formatLocationLabel(pin.anchor.location));
      card.appendChild(loc);

      if (pin.anchor.quote) {
        const quote = doc.createElement('span');
        quote.className = 'as-doc-pin-quote';
        quote.textContent = revealBidiControls(pin.anchor.quote);
        card.appendChild(quote);
      }

      if (pin.noteText) {
        const note = doc.createElement('span');
        note.className = 'as-doc-pin-note';
        note.textContent = revealBidiControls(pin.noteText);
        card.appendChild(note);
      }

      card.addEventListener('click', () => {
        void jumpToPinInternal(pin.id);
      });

      pinsList.appendChild(card);
    }
  };

  const renderUnsafeUriState = (rawUri: string): void => {
    clearChildren(headerControls);
    clearChildren(viewport);
    const box = doc.createElement('div');
    box.className = 'as-doc-error';
    box.setAttribute('role', 'alert');
    box.textContent = `Blocked unsafe document URI: ${revealBidiControls(rawUri)}`;
    viewport.appendChild(box);
    uriEl.removeAttribute('href');
    uriEl.textContent = '';
    uriEl.hidden = true;
    root.setAttribute('data-as-doc-error', 'unsafe_url');
  };

  const renderMarkdownView = (source: MarkdownDocumentSource, validUri: string): void => {
    clearChildren(headerControls);
    clearChildren(viewport);
    mdBlocks = parseMarkdownBlocks(source.content);
    mdRangeAnchorBlock = null;

    const container = doc.createElement('div');
    container.className = 'as-doc-markdown';

    const pinnedHeadingIds = new Set<string>();
    const pinnedLineRanges: Array<{ start: number; end: number }> = [];
    for (const pin of currentPins) {
      if (!isPinForCurrentDocument(pin)) {
        continue;
      }
      if (pin.anchor.location.kind === 'markdown') {
        if (pin.anchor.location.headingId) {
          pinnedHeadingIds.add(pin.anchor.location.headingId);
        }
        if (pin.anchor.location.startLine !== undefined) {
          const start = pin.anchor.location.startLine;
          const end = pin.anchor.location.endLine ?? start;
          pinnedLineRanges.push({ start, end });
        }
      } else if (pin.anchor.location.kind === 'line_range') {
        pinnedLineRanges.push({
          start: pin.anchor.location.startLine,
          end: pin.anchor.location.endLine,
        });
      }
    }

    const selectBlock = (entry: MarkdownBlockEntry, extendRange: boolean): void => {
      if (!safeUri) {
        return;
      }
      const startBlock = extendRange && mdRangeAnchorBlock ? mdRangeAnchorBlock : entry;
      const startLine = Math.min(startBlock.startLine, entry.startLine);
      const endLine = Math.max(startBlock.endLine, entry.endLine);
      if (!extendRange) {
        mdRangeAnchorBlock = entry;
      }

      const loc: {
        kind: 'markdown';
        blockIndex: number;
        startLine: number;
        endLine: number;
        headingId?: string;
      } = {
        kind: 'markdown',
        blockIndex: Math.min(startBlock.blockIndex, entry.blockIndex),
        startLine,
        endLine,
      };
      if (startLine === entry.startLine && endLine === entry.endLine && entry.headingId) {
        loc.headingId = entry.headingId;
      }

      const quoteText =
        startLine === entry.startLine && endLine === entry.endLine
          ? entry.raw
          : mdBlocks
              .filter((b) => b.startLine >= startLine && b.endLine <= endLine)
              .map((b) => b.raw)
              .join('\n');

      setSelection(buildDocumentAnchor('markdown', safeUri, loc, source.title, quoteText));
      const rowEl = container.querySelector(
        `[data-as-md-block-index="${entry.blockIndex}"]`,
      );
      highlightElement(rowEl, false);
    };

    for (const entry of mdBlocks) {
      const row = doc.createElement('div');
      row.className = 'as-doc-md-block';
      row.setAttribute('data-as-md-block-index', String(entry.blockIndex));
      row.setAttribute('data-as-md-start-line', String(entry.startLine));
      row.setAttribute('data-as-md-end-line', String(entry.endLine));
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      if (entry.headingId) {
        row.setAttribute('data-as-md-heading-id', entry.headingId);
      }

      let hasPin = entry.headingId ? pinnedHeadingIds.has(entry.headingId) : false;
      if (!hasPin) {
        hasPin = pinnedLineRanges.some(
          (range) => range.start <= entry.endLine && range.end >= entry.startLine,
        );
      }
      if (hasPin) {
        row.setAttribute('data-as-doc-pinned', 'true');
      }

      const gutter = doc.createElement('span');
      gutter.className = 'as-doc-md-gutter';
      gutter.setAttribute('aria-hidden', 'true');
      gutter.textContent =
        entry.startLine === entry.endLine
          ? String(entry.startLine)
          : `${entry.startLine}-${entry.endLine}`;

      const body = doc.createElement('div');
      body.className = 'as-doc-md-body';
      renderSafeMarkdown(doc, body, entry.raw, {
        ...currentOptions.markdownOptions,
        onOpenLink: currentOptions.onOpenLink,
        onDiagnostic: (code, detail) => {
          emitDiagnostic({
            code: code === 'blocked_image' ? 'blocked_image' : 'unsafe_url',
            detail,
          });
        },
      });

      row.append(gutter, body);

      row.addEventListener('click', (ev) => {
        const target = ev.target as Element | null;
        if (target?.closest('a[href]')) {
          return;
        }
        selectBlock(entry, ev.shiftKey);
      });
      row.addEventListener('keydown', (ev) => {
        const target = ev.target as Element | null;
        if (target?.closest('a[href]')) {
          return;
        }
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectBlock(entry, ev.shiftKey);
        }
      });

      container.appendChild(row);
    }

    // Keep linter happy about validUri usage
    void validUri;
    viewport.appendChild(container);
  };

  let pdfOverlayLayerRef: HTMLElement | null = null;
  let pdfPageLabelRef: HTMLElement | null = null;
  let pdfPageInputRef: HTMLInputElement | null = null;
  let pdfPrevBtnRef: HTMLButtonElement | null = null;
  let pdfNextBtnRef: HTMLButtonElement | null = null;
  let pdfPageStageRef: HTMLElement | null = null;
  let pdfPageContentRef: HTMLElement | null = null;
  let pdfTextLayerRef: HTMLElement | null = null;

  const renderPdfPinOverlays = (pageNumber = pdfCurrentPage): void => {
    if (!pdfOverlayLayerRef) {
      return;
    }
    clearChildren(pdfOverlayLayerRef);
    const pagePins = currentPins.filter(
      (pin) =>
        isPinForCurrentDocument(pin) &&
        pin.anchor.location.kind === 'pdf' &&
        pin.anchor.location.pageNumber === pageNumber,
    );

    for (const pin of pagePins) {
      const loc = pin.anchor.location as PdfDocumentLocationV1;
      if (!loc.shape) {
        continue;
      }

      if (loc.shape.kind === 'rect') {
        const marker = doc.createElement('button');
        marker.type = 'button';
        marker.className = 'as-doc-pdf-marker as-doc-pdf-marker-rect';
        marker.setAttribute('data-as-pin-id', pin.id);
        marker.setAttribute(
          'aria-label',
          `Jump to pin: ${revealBidiControls(formatLocationLabel(loc))}`,
        );
        marker.style.left = `${loc.shape.x * 100}%`;
        marker.style.top = `${loc.shape.y * 100}%`;
        marker.style.width = `${loc.shape.width * 100}%`;
        marker.style.height = `${loc.shape.height * 100}%`;
        marker.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void jumpToPinInternal(pin.id);
        });
        pdfOverlayLayerRef.appendChild(marker);
      } else if (loc.shape.kind === 'pin') {
        const marker = doc.createElement('button');
        marker.type = 'button';
        marker.className = 'as-doc-pdf-marker as-doc-pdf-marker-pin';
        marker.setAttribute('data-as-pin-id', pin.id);
        marker.setAttribute(
          'aria-label',
          `Jump to pin: ${revealBidiControls(formatLocationLabel(loc))}`,
        );
        marker.style.left = `${loc.shape.x * 100}%`;
        marker.style.top = `${loc.shape.y * 100}%`;
        marker.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void jumpToPinInternal(pin.id);
        });
        pdfOverlayLayerRef.appendChild(marker);
      }
    }
  };

  const updatePdfNavControls = (): void => {
    if (pdfPageLabelRef) {
      pdfPageLabelRef.textContent = `of ${pdfPageCount}`;
    }
    if (pdfPageInputRef) {
      pdfPageInputRef.value = String(pdfCurrentPage);
      pdfPageInputRef.max = String(Math.max(1, pdfPageCount));
    }
    if (pdfPrevBtnRef) {
      pdfPrevBtnRef.disabled = pdfCurrentPage <= 1;
    }
    if (pdfNextBtnRef) {
      pdfNextBtnRef.disabled = pdfCurrentPage >= pdfPageCount;
    }
  };

  const renderPdfPage = async (pageNumber: number): Promise<void> => {
    const source = currentOptions.source;
    if (source.kind !== 'pdf' || !safeUri || destroyed || !Number.isFinite(pageNumber)) {
      return;
    }
    const maxPages = Math.max(1, source.adapter.pageCount);
    pdfPageCount = source.adapter.pageCount;
    const clampedPage = Math.min(maxPages, Math.max(1, Math.trunc(pageNumber)));
    pdfCurrentPage = clampedPage;
    pdfLastRendered = null;
    cancelPdfDrag?.();
    if (pdfTextLayerRef) {
      clearChildren(pdfTextLayerRef);
    }
    if (pdfOverlayLayerRef) {
      clearChildren(pdfOverlayLayerRef);
    }
    updatePdfNavControls();

    if (pdfPageCount <= 0) {
      if (pdfPageContentRef) {
        clearChildren(pdfPageContentRef);
        const empty = doc.createElement('p');
        empty.className = 'as-doc-empty';
        empty.textContent = 'This PDF has no pages.';
        pdfPageContentRef.appendChild(empty);
      }
      renderPdfPinOverlays();
      return;
    }

    pdfAbort?.abort();
    const controller = new AbortController();
    pdfAbort = controller;
    const seq = ++pdfRenderSeq;

    try {
      const rendered = await source.adapter.renderPage(clampedPage, {
        document: doc,
        signal: controller.signal,
      });
      if (destroyed || seq !== pdfRenderSeq || controller.signal.aborted) {
        return;
      }
      pdfLastRendered = rendered;

      if (pdfPageStageRef) {
        const aspect = rendered.height > 0 ? rendered.width / rendered.height : 8.5 / 11;
        pdfPageStageRef.style.aspectRatio = `${rendered.width > 0 ? rendered.width : 850} / ${rendered.height > 0 ? rendered.height : 1100}`;
        pdfPageStageRef.setAttribute('data-as-pdf-page', String(clampedPage));
        pdfPageStageRef.setAttribute('data-as-pdf-aspect', aspect.toFixed(4));
      }

      if (pdfPageContentRef) {
        clearChildren(pdfPageContentRef);
        if (rendered.element) {
          rendered.element.classList.add('as-doc-pdf-canvas');
          pdfPageContentRef.appendChild(rendered.element);
        }
      }

      if (pdfTextLayerRef) {
        clearChildren(pdfTextLayerRef);
        if (rendered.textRuns && rendered.textRuns.length > 0) {
          let runningOffset = 0;
          for (const run of rendered.textRuns) {
            const startOffset = run.startOffset ?? runningOffset;
            const endOffset = run.endOffset ?? startOffset + run.text.length;
            runningOffset = endOffset;

            const spanBtn = doc.createElement('button');
            spanBtn.type = 'button';
            spanBtn.className = 'as-doc-pdf-text-run';
            spanBtn.textContent = revealBidiControls(run.text);
            spanBtn.setAttribute('data-as-start-offset', String(startOffset));
            spanBtn.setAttribute('data-as-end-offset', String(endOffset));
            spanBtn.style.left = `${clamp01(run.x) * 100}%`;
            spanBtn.style.top = `${clamp01(run.y) * 100}%`;
            spanBtn.style.width = `${Math.min(1 - clamp01(run.x), Math.max(0.01, run.width)) * 100}%`;
            spanBtn.style.height = `${Math.min(1 - clamp01(run.y), Math.max(0.01, run.height)) * 100}%`;
            spanBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (!safeUri) {
                return;
              }
              const loc: PdfDocumentLocationV1 = {
                kind: 'pdf',
                pageNumber: clampedPage,
                textSpan: { startOffset, endOffset },
              };
              setSelection(
                buildDocumentAnchor('pdf', safeUri, loc, source.title, run.text),
              );
              highlightElement(spanBtn, false);
            });
            pdfTextLayerRef.appendChild(spanBtn);
          }
        } else if (rendered.textContent) {
          const rawFallbackText = rendered.textContent;
          const fallback = doc.createElement('p');
          fallback.className = 'as-doc-pdf-text-fallback';
          fallback.textContent = revealBidiControls(rawFallbackText);
          fallback.addEventListener('mouseup', () => {
            if (!safeUri) {
              return;
            }
            const sel = readSelectionInElement(fallback, doc, rawFallbackText);
            if (!sel) {
              return;
            }
            const loc: PdfDocumentLocationV1 = {
              kind: 'pdf',
              pageNumber: clampedPage,
              textSpan: { startOffset: sel.startOffset, endOffset: sel.endOffset },
            };
            setSelection(buildDocumentAnchor('pdf', safeUri, loc, source.title, sel.quote));
          });
          pdfTextLayerRef.appendChild(fallback);
        }
      }

      renderPdfPinOverlays(clampedPage);
    } catch (err) {
      if (destroyed || seq !== pdfRenderSeq || controller.signal.aborted) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      emitDiagnostic({ code: 'adapter_error', detail: message });
      if (pdfPageContentRef) {
        clearChildren(pdfPageContentRef);
        const errorBox = doc.createElement('div');
        errorBox.className = 'as-doc-error';
        errorBox.setAttribute('role', 'alert');
        errorBox.textContent = `Failed to render PDF page ${clampedPage}.`;
        pdfPageContentRef.appendChild(errorBox);
      }
    }
  };

  const renderPdfView = (source: PdfDocumentSource): void => {
    clearChildren(headerControls);
    clearChildren(viewport);

    pdfPageCount = source.adapter.pageCount;
    const rawInitialPage =
      typeof source.initialPage === 'number' && Number.isFinite(source.initialPage)
        ? Math.trunc(source.initialPage)
        : 1;
    pdfCurrentPage = Math.min(Math.max(1, pdfPageCount), Math.max(1, rawInitialPage));

    const nav = doc.createElement('div');
    nav.className = 'as-doc-pdf-nav';
    nav.setAttribute('role', 'group');
    nav.setAttribute('aria-label', 'PDF page navigation');

    const prevBtn = doc.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'as-button as-doc-btn';
    prevBtn.textContent = 'Prev';
    prevBtn.setAttribute('aria-label', 'Previous page');
    prevBtn.addEventListener('click', () => {
      void renderPdfPage(pdfCurrentPage - 1);
    });

    const pageInput = doc.createElement('input');
    pageInput.type = 'number';
    pageInput.className = 'as-field-input as-doc-page-input';
    pageInput.min = '1';
    pageInput.max = String(Math.max(1, pdfPageCount));
    pageInput.value = String(pdfCurrentPage);
    pageInput.setAttribute('aria-label', 'Current page number');
    pageInput.addEventListener('change', () => {
      const target = Number.parseInt(pageInput.value, 10);
      if (Number.isFinite(target)) {
        void renderPdfPage(target);
      }
    });

    const pageLabel = doc.createElement('span');
    pageLabel.className = 'as-doc-page-count';
    pageLabel.textContent = `of ${pdfPageCount}`;

    const nextBtn = doc.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'as-button as-doc-btn';
    nextBtn.textContent = 'Next';
    nextBtn.setAttribute('aria-label', 'Next page');
    nextBtn.addEventListener('click', () => {
      void renderPdfPage(pdfCurrentPage + 1);
    });

    nav.append(prevBtn, pageInput, pageLabel, nextBtn);
    headerControls.appendChild(nav);

    pdfPrevBtnRef = prevBtn;
    pdfNextBtnRef = nextBtn;
    pdfPageInputRef = pageInput;
    pdfPageLabelRef = pageLabel;

    const stage = doc.createElement('div');
    stage.className = 'as-doc-pdf-stage';

    const pageContent = doc.createElement('div');
    pageContent.className = 'as-doc-pdf-page-content';

    const textLayer = doc.createElement('div');
    textLayer.className = 'as-doc-pdf-text-layer';

    const overlayLayer = doc.createElement('div');
    overlayLayer.className = 'as-doc-pdf-overlay-layer';

    const draftBox = doc.createElement('div');
    draftBox.className = 'as-doc-pdf-draft-rect';
    draftBox.hidden = true;

    let dragStart: { x: number; y: number; pageNumber: number } | null = null;
    const cancelDrag = (): void => {
      dragStart = null;
      draftBox.hidden = true;
    };
    cancelPdfDrag = cancelDrag;
    const toNormalized = (ev: PointerEvent): { x: number; y: number } => {
      const rect = stage.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : (pdfLastRendered?.width || 1);
      const height = rect.height > 0 ? rect.height : (pdfLastRendered?.height || 1);
      return {
        x: clamp01((ev.clientX - rect.left) / width),
        y: clamp01((ev.clientY - rect.top) / height),
      };
    };

    stage.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || pdfLastRendered === null) {
        return;
      }
      const target = ev.target as Element | null;
      if (target?.closest('.as-doc-pdf-marker') || target?.closest('.as-doc-pdf-text-run')) {
        return;
      }
      const pt = toNormalized(ev);
      dragStart = { x: pt.x, y: pt.y, pageNumber: pdfCurrentPage };
      draftBox.hidden = false;
      draftBox.style.left = `${dragStart.x * 100}%`;
      draftBox.style.top = `${dragStart.y * 100}%`;
      draftBox.style.width = '0%';
      draftBox.style.height = '0%';
    });

    stage.addEventListener('pointermove', (ev) => {
      if (!dragStart) {
        return;
      }
      const cur = toNormalized(ev);
      const left = Math.min(dragStart.x, cur.x);
      const top = Math.min(dragStart.y, cur.y);
      const width = Math.abs(cur.x - dragStart.x);
      const height = Math.abs(cur.y - dragStart.y);
      draftBox.style.left = `${left * 100}%`;
      draftBox.style.top = `${top * 100}%`;
      draftBox.style.width = `${width * 100}%`;
      draftBox.style.height = `${height * 100}%`;
    });

    const finishDrag = (ev: PointerEvent): void => {
      if (!dragStart) {
        return;
      }
      const start = dragStart;
      const end = toNormalized(ev);
      const shape = normalizeRectFromPoints(start.x, start.y, end.x, end.y);
      cancelDrag();
      if (!shape || !safeUri || pdfLastRendered === null || start.pageNumber !== pdfCurrentPage) {
        return;
      }
      const loc: PdfDocumentLocationV1 = {
        kind: 'pdf',
        pageNumber: start.pageNumber,
        shape,
      };
      setSelection(buildDocumentAnchor('pdf', safeUri, loc, source.title));
    };

    stage.addEventListener('pointerup', finishDrag);
    stage.addEventListener('pointercancel', cancelDrag);

    stage.append(pageContent, textLayer, overlayLayer, draftBox);
    viewport.appendChild(stage);

    pdfPageStageRef = stage;
    pdfPageContentRef = pageContent;
    pdfTextLayerRef = textLayer;
    pdfOverlayLayerRef = overlayLayer;

    void renderPdfPage(pdfCurrentPage);
  };

  const renderDocxStructured = (source: DocxDocumentSource, structured: DocxStructuredDocument): void => {
    clearChildren(viewport);
    const docEl = doc.createElement('article');
    docEl.className = 'as-doc-docx';

    const pinnedKeys = new Set<string>();
    for (const pin of currentPins) {
      if (!isPinForCurrentDocument(pin)) {
        continue;
      }
      if (pin.anchor.location.kind === 'docx') {
        const sId = pin.anchor.location.sectionId ?? '';
        const pIdx = pin.anchor.location.paragraphIndex;
        if (pIdx !== undefined) {
          pinnedKeys.add(`${sId}:${pIdx}`);
        } else if (sId) {
          pinnedKeys.add(`${sId}:section`);
        }
      }
    }

    for (const section of structured.sections) {
      const sectionEl = doc.createElement('section');
      sectionEl.className = 'as-doc-docx-section';
      sectionEl.setAttribute('data-as-doc-section-id', section.id);
      if (pinnedKeys.has(`${section.id}:section`)) {
        sectionEl.setAttribute('data-as-doc-pinned', 'true');
      }

      if (section.title) {
        const heading = doc.createElement('h2');
        heading.className = 'as-text as-text-heading as-doc-docx-heading';
        heading.textContent = revealBidiControls(section.title);
        heading.tabIndex = 0;
        heading.setAttribute('role', 'button');
        const selectSection = (): void => {
          if (!safeUri) {
            return;
          }
          const loc: DocxDocumentLocationV1 = { kind: 'docx', sectionId: section.id };
          setSelection(buildDocumentAnchor('docx', safeUri, loc, source.title, section.title));
          highlightElement(heading, false);
        };
        heading.addEventListener('click', selectSection);
        heading.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            selectSection();
          }
        });
        sectionEl.appendChild(heading);
      }

      let paragraphIndex = 0;
      for (const block of section.blocks) {
        if (block.kind === 'heading') {
          const level = Math.min(4, Math.max(2, block.level));
          const h = doc.createElement(`h${level}`);
          h.className = 'as-text as-text-heading as-doc-docx-heading';
          h.textContent = revealBidiControls(block.text);
          h.tabIndex = 0;
          h.setAttribute('role', 'button');
          if (block.id) {
            h.setAttribute('data-as-docx-heading-id', block.id);
          }
          const selectHeading = (): void => {
            if (!safeUri) {
              return;
            }
            const loc: DocxDocumentLocationV1 = { kind: 'docx', sectionId: section.id };
            setSelection(buildDocumentAnchor('docx', safeUri, loc, source.title, block.text));
            highlightElement(h, false);
          };
          h.addEventListener('click', selectHeading);
          h.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              selectHeading();
            }
          });
          sectionEl.appendChild(h);
          continue;
        }

        if (block.kind === 'table') {
          const wrap = doc.createElement('div');
          wrap.className = 'as-table-wrap as-doc-docx-table-wrap';
          const table = doc.createElement('table');
          table.className = 'as-table as-doc-docx-table';
          if (block.caption) {
            const cap = doc.createElement('caption');
            cap.textContent = revealBidiControls(block.caption);
            table.appendChild(cap);
          }
          if (block.headers && block.headers.length > 0) {
            const thead = doc.createElement('thead');
            const tr = doc.createElement('tr');
            for (const headerText of block.headers) {
              const th = doc.createElement('th');
              th.textContent = revealBidiControls(headerText);
              tr.appendChild(th);
            }
            thead.appendChild(tr);
            table.appendChild(thead);
          }
          const tbody = doc.createElement('tbody');
          for (const row of block.rows) {
            const tr = doc.createElement('tr');
            for (const cellText of row) {
              const td = doc.createElement('td');
              td.textContent = revealBidiControls(cellText);
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
          wrap.appendChild(table);
          sectionEl.appendChild(wrap);
          continue;
        }

        const pIdx = paragraphIndex++;
        const p = doc.createElement(block.style === 'quote' ? 'blockquote' : 'p');
        p.className =
          block.style === 'caption'
            ? 'as-doc-docx-paragraph as-doc-docx-caption'
            : 'as-text as-text-body as-doc-docx-paragraph';
        p.setAttribute('data-as-docx-section-id', section.id);
        p.setAttribute('data-as-docx-paragraph-index', String(pIdx));
        p.setAttribute('role', 'button');
        p.tabIndex = 0;
        p.textContent = revealBidiControls(block.text);
        if (pinnedKeys.has(`${section.id}:${pIdx}`)) {
          p.setAttribute('data-as-doc-pinned', 'true');
        }

        const selectParagraph = (): void => {
          if (!safeUri) {
            return;
          }
          const textSel = readSelectionInElement(p, doc, block.text);
          const loc: {
            kind: 'docx';
            sectionId: string;
            paragraphIndex: number;
            startOffset?: number;
            endOffset?: number;
          } = {
            kind: 'docx',
            sectionId: section.id,
            paragraphIndex: pIdx,
          };
          if (textSel) {
            loc.startOffset = textSel.startOffset;
            loc.endOffset = textSel.endOffset;
          }
          setSelection(
            buildDocumentAnchor(
              'docx',
              safeUri,
              loc,
              source.title,
              textSel?.quote ?? block.text,
            ),
          );
          highlightElement(p, false);
        };

        p.addEventListener('click', selectParagraph);
        p.addEventListener('keydown', (ev: Event) => {
          const key = (ev as KeyboardEvent).key;
          if (key === 'Enter' || key === ' ') {
            ev.preventDefault();
            selectParagraph();
          }
        });

        sectionEl.appendChild(p);
      }

      docEl.appendChild(sectionEl);
    }

    viewport.appendChild(docEl);
  };

  const renderDocxView = (source: DocxDocumentSource): void => {
    clearChildren(headerControls);
    clearChildren(viewport);

    if (source.document) {
      docxData = source.document;
      renderDocxStructured(source, source.document);
      return;
    }

    if (!source.adapter) {
      const empty = doc.createElement('p');
      empty.className = 'as-doc-empty';
      empty.textContent = 'No Word document source provided.';
      viewport.appendChild(empty);
      return;
    }

    const seq = ++docxLoadSeq;
    const loading = doc.createElement('p');
    loading.className = 'as-doc-empty';
    loading.textContent = 'Loading document...';
    viewport.appendChild(loading);

    const handleExtractError = (err: unknown): void => {
      if (destroyed || seq !== docxLoadSeq) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      emitDiagnostic({ code: 'adapter_error', detail: message });
      clearChildren(viewport);
      const errorBox = doc.createElement('div');
      errorBox.className = 'as-doc-error';
      errorBox.setAttribute('role', 'alert');
      errorBox.textContent = 'Failed to load Word document.';
      viewport.appendChild(errorBox);
    };

    let extractedPromise: Promise<DocxStructuredDocument>;
    try {
      extractedPromise = Promise.resolve(source.adapter.extract());
    } catch (err) {
      handleExtractError(err);
      return;
    }

    void extractedPromise
      .then((extracted) => {
        if (destroyed || seq !== docxLoadSeq) {
          return;
        }
        docxData = extracted;
        renderDocxStructured(source, extracted);
      })
      .catch(handleExtractError);
  };

  const jumpToLocationInternal = (location: DocumentLocationV1): boolean => {
    const locRes = validateDocumentLocationV1(location, 'location');
    if (!locRes.ok) {
      emitDiagnostic({ code: 'invalid_anchor', detail: locRes.error });
      return false;
    }
    const validLoc = locRes.value;
    switch (validLoc.kind) {
      case 'markdown': {
        if (validLoc.headingId) {
          const rows = Array.from(viewport.querySelectorAll('.as-doc-md-block'));
          const el = rows.find((r) => r.getAttribute('data-as-md-heading-id') === validLoc.headingId) ?? null;
          if (highlightElement(el)) {
            return true;
          }
        }
        if (validLoc.startLine !== undefined) {
          const rows = Array.from(viewport.querySelectorAll('.as-doc-md-block'));
          for (const row of rows) {
            const start = Number.parseInt(row.getAttribute('data-as-md-start-line') ?? '', 10);
            const end = Number.parseInt(row.getAttribute('data-as-md-end-line') ?? '', 10);
            if (validLoc.startLine >= start && validLoc.startLine <= end) {
              return highlightElement(row);
            }
          }
        }
        if (validLoc.blockIndex !== undefined) {
          const el = viewport.querySelector(
            `[data-as-md-block-index="${validLoc.blockIndex}"]`,
          );
          return highlightElement(el);
        }
        return false;
      }
      case 'pdf': {
        if (currentOptions.source.kind !== 'pdf') {
          return false;
        }
        if (validLoc.pageNumber !== pdfCurrentPage) {
          void renderPdfPage(validLoc.pageNumber);
        }
        return true;
      }
      case 'docx': {
        if (validLoc.sectionId !== undefined && validLoc.paragraphIndex !== undefined) {
          const rows = Array.from(viewport.querySelectorAll('.as-doc-docx-paragraph'));
          const match = rows.find(
            (r) =>
              r.getAttribute('data-as-docx-section-id') === validLoc.sectionId &&
              Number.parseInt(r.getAttribute('data-as-docx-paragraph-index') ?? '', 10) ===
                validLoc.paragraphIndex,
          );
          if (match) {
            return highlightElement(match);
          }
        }
        if (validLoc.paragraphIndex !== undefined) {
          const match = viewport.querySelector(
            `[data-as-docx-paragraph-index="${validLoc.paragraphIndex}"]`,
          );
          if (match) {
            return highlightElement(match);
          }
        }
        if (validLoc.sectionId !== undefined) {
          const sections = Array.from(viewport.querySelectorAll('.as-doc-docx-section'));
          const match = sections.find(
            (s) => s.getAttribute('data-as-doc-section-id') === validLoc.sectionId,
          );
          if (match) {
            return highlightElement(match);
          }
        }
        return false;
      }
      case 'line_range': {
        const rows = Array.from(viewport.querySelectorAll('.as-doc-md-block'));
        for (const row of rows) {
          const start = Number.parseInt(row.getAttribute('data-as-md-start-line') ?? '', 10);
          const end = Number.parseInt(row.getAttribute('data-as-md-end-line') ?? '', 10);
          if (validLoc.startLine >= start && validLoc.startLine <= end) {
            return highlightElement(row);
          }
        }
        return false;
      }
    }
  };

  const jumpToPinInternal = (pinId: string): boolean => {
    const pin = currentPins.find((p) => p.id === pinId && isPinForCurrentDocument(p));
    if (!pin) {
      return false;
    }
    const jumped = jumpToLocationInternal(pin.anchor.location);
    if (pin.anchor.location.kind === 'pdf') {
      const markers = pdfOverlayLayerRef
        ? Array.from(pdfOverlayLayerRef.querySelectorAll('.as-doc-pdf-marker'))
        : [];
      const marker = markers.find((m) => m.getAttribute('data-as-pin-id') === pinId) ?? null;
      if (marker) {
        highlightElement(marker, true);
      }
    }
    currentOptions.onJumpToPin?.(pin);
    return jumped;
  };

  const renderAll = (): void => {
    // Unconditionally invalidate any in-flight async loads/renders before URI validation
    docxLoadSeq++;
    docxData = null;
    pdfAbort?.abort();
    pdfAbort = null;
    pdfRenderSeq++;
    pdfLastRendered = null;

    const source = currentOptions.source;
    const resolvedTitle = revealBidiControls(
      nonEmptyTrimmed(source.title) ?? getKindBadgeLabel(source.kind),
    );

    setAttrIfChanged(root, 'data-as-doc-kind', source.kind);
    setAttrIfChanged(root, 'aria-label', `${getKindBadgeLabel(source.kind)} preview: ${resolvedTitle}`);
    kindBadge.textContent = getKindBadgeLabel(source.kind);
    titleEl.textContent = resolvedTitle;

    safeUri = resolveSafeLinkUrl(source.uri);
    currentPins = validateAndNormalizePins(currentOptions.pins);
    renderPinsMargin();

    if (!safeUri) {
      emitDiagnostic({ code: 'unsafe_url', detail: source.uri });
      renderUnsafeUriState(source.uri);
      return;
    }
    root.removeAttribute('data-as-doc-error');
    uriEl.hidden = false;
    uriEl.setAttribute('href', safeUri);
    uriEl.textContent = revealBidiControls(safeUri);

    if (source.kind === 'markdown') {
      renderMarkdownView(source, safeUri);
    } else if (source.kind === 'pdf') {
      renderPdfView(source);
    } else {
      renderDocxView(source);
    }
  };

  renderAll();

  return {
    element: root,
    update(next: Partial<Omit<DocumentPreviewOptions, 'document'>>): void {
      if (destroyed) {
        return;
      }
      const prevSource = currentOptions.source;
      const prevPins = currentOptions.pins;
      const prevMarkdownOptions = currentOptions.markdownOptions;
      const prevOnOpenLink = currentOptions.onOpenLink;
      currentOptions = { ...currentOptions, ...next };

      if (next.source && next.source !== prevSource) {
        setSelection(null);
        renderAll();
        return;
      }

      const pinsChanged = 'pins' in next && currentOptions.pins !== prevPins;
      const markdownConfigChanged =
        ('markdownOptions' in next && currentOptions.markdownOptions !== prevMarkdownOptions) ||
        ('onOpenLink' in next && currentOptions.onOpenLink !== prevOnOpenLink);

      if (pinsChanged) {
        currentPins = validateAndNormalizePins(currentOptions.pins);
        renderPinsMargin();
      }
      if (currentOptions.source.kind === 'pdf') {
        if (pinsChanged && pdfLastRendered !== null) {
          renderPdfPinOverlays();
        }
      } else if (currentOptions.source.kind === 'markdown' && safeUri) {
        if (pinsChanged || markdownConfigChanged) {
          renderMarkdownView(currentOptions.source, safeUri);
        }
      } else if (currentOptions.source.kind === 'docx' && safeUri && docxData) {
        if (pinsChanged) {
          renderDocxStructured(currentOptions.source, docxData);
        }
      }
    },
    jumpToLocation: jumpToLocationInternal,
    jumpToPin: jumpToPinInternal,
    goToPage: renderPdfPage,
    getCurrentPage: () => pdfCurrentPage,
    getSelection: () => currentAnchor,
    clearSelection: () => {
      setSelection(null);
      clearHighlights();
    },
    destroy(): void {
      destroyed = true;
      docxLoadSeq++;
      pdfRenderSeq++;
      pdfAbort?.abort();
      pdfAbort = null;
      clearHighlights();
      root.remove();
    },
  };
}
