import {
  REFERENCE_REPLY_SCHEMA_VERSION_V1,
  type DispatchModeV1,
  type ParticipantKindV1,
  type ReferenceAnchorV1,
  type ReplyAuthorV1,
  type ReplyBatchEnvelopeV1,
  type ReplyItemV1,
  type TextExcerptAnchorV1,
  validateReferenceAnchorV1,
  validateReplyAuthorV1,
  validateReplyBatchEnvelopeV1,
} from '../contracts/reference-reply.v1.js';
import {
  clearChildren,
  getSelectionAround,
  isHtmlElementNode,
} from './dom.js';
import {
  resolveSafeLinkUrl,
  revealBidiControls,
  setAttrIfChanged,
  setTextIfChanged,
} from './security.js';

export type ReplyTrayEnterAction = 'direct' | 'batch';

export interface CaptureSelectionOptions {
  /** Maximum characters to capture for surrounding `prefix` and `suffix`. Defaults to 32. */
  readonly contextChars?: number;
  /** Whether to compute 1-based `startLine` / `endLine` from newlines in `sourceEl`. Defaults to true. */
  readonly includeLines?: boolean;
  /** Whether to automatically open the draft composer with the captured excerpt. Defaults to true. */
  readonly openDraft?: boolean;
  /** Optional initial note when opening the draft composer. */
  readonly initialNote?: string;
}

export interface ReplyTrayOptions {
  /** Active participant sending replies (`user`, `agent`, or `system`). */
  readonly author: ReplyAuthorV1;
  /** Optional `Document` instance for SSR or alternate frames. */
  readonly document?: Document;
  /** Optional initial draft items. */
  readonly initialItems?: readonly ReplyItemV1[];
  /** Optional initial summary text for batch dispatch. */
  readonly initialSummary?: string;
  /** Optional accessible label for the tray region. */
  readonly ariaLabel?: string;
  /** Action triggered by pressing `Enter` (without Shift) in the draft composer note field. Defaults to `'direct'`. */
  readonly enterAction?: ReplyTrayEnterAction;
  /** Called with a validated `ReplyBatchEnvelopeV1` on direct or batch dispatch. */
  readonly onDispatch?: (envelope: ReplyBatchEnvelopeV1) => void;
  /** Called when the user inspects or focuses a saved item's anchor. */
  readonly onFocusAnchor?: (anchor: ReferenceAnchorV1, itemId: string) => void;
  /** Called whenever draft tray items, summary, or draft anchor change. */
  readonly onChange?: (state: ReplyTrayState) => void;
  /** Called when validation fails before dispatch or item creation. */
  readonly onError?: (message: string) => void;
  /** Deterministic ID factory for `replyId` and `itemId`. */
  readonly idFactory?: (prefix: 'reply' | 'item') => string;
  /** Deterministic RFC 3339 timestamp factory. */
  readonly timeFactory?: () => string;
}

export interface ReplyTrayOptionsUpdate {
  readonly author?: ReplyAuthorV1;
  readonly ariaLabel?: string | undefined;
  readonly enterAction?: ReplyTrayEnterAction | undefined;
  readonly onDispatch?: ((envelope: ReplyBatchEnvelopeV1) => void) | undefined;
  readonly onFocusAnchor?: ((anchor: ReferenceAnchorV1, itemId: string) => void) | undefined;
  readonly onChange?: ((state: ReplyTrayState) => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
  readonly idFactory?: ((prefix: 'reply' | 'item') => string) | undefined;
  readonly timeFactory?: (() => string) | undefined;
}

export interface ReplyTrayState {
  readonly author: ReplyAuthorV1;
  readonly draftAnchor: ReferenceAnchorV1 | null;
  readonly draftNote: string;
  readonly items: readonly ReplyItemV1[];
  readonly editingItemId: string | null;
  readonly editingNote: string;
  readonly summaryText: string;
  readonly canUndoRemove: boolean;
  readonly lastError: string | null;
}

export interface ReplyTrayController {
  readonly element: HTMLElement;
  getState(): ReplyTrayState;
  setAuthor(author: ReplyAuthorV1): void;
  openDraft(anchor: ReferenceAnchorV1, initialNote?: string): void;
  cancelDraft(): void;
  captureSelection(
    sourceEl: Element,
    sourceId: string,
    options?: CaptureSelectionOptions,
  ): TextExcerptAnchorV1 | null;
  addItem(anchor: ReferenceAnchorV1, noteText?: string): ReplyItemV1 | null;
  updateItemNote(itemId: string, noteText: string): boolean;
  startEdit(itemId: string): boolean;
  cancelEdit(): void;
  removeItem(itemId: string): boolean;
  undoRemove(): ReplyItemV1 | null;
  clear(): void;
  setSummaryText(text: string): void;
  dispatchDirect(anchor?: ReferenceAnchorV1, noteText?: string): ReplyBatchEnvelopeV1 | null;
  dispatchBatch(): ReplyBatchEnvelopeV1 | null;
  setOptions(options: ReplyTrayOptionsUpdate): void;
  destroy(): void;
}

interface RemovedEntry {
  readonly item: ReplyItemV1;
  readonly index: number;
}

const DEFAULT_CONTEXT_CHARS = 32;

const ANCHOR_KIND_LABELS: Record<ReferenceAnchorV1['kind'], string> = {
  message: 'Message',
  text_excerpt: 'Excerpt',
  image_region: 'Image region',
  video_annotation: 'Video note',
  document_anchor: 'Document',
  external_anchor: 'External',
};

const AUTHOR_KIND_LABELS: Record<ParticipantKindV1, string> = {
  user: 'User',
  agent: 'Agent',
  system: 'System',
};

function countLinesUpTo(text: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

function getAnchorUrl(anchor: ReferenceAnchorV1): string | null {
  switch (anchor.kind) {
    case 'document_anchor':
      return anchor.uri;
    case 'external_anchor':
      return anchor.url ?? null;
    case 'image_region':
    case 'video_annotation':
      return anchor.uri ?? null;
    case 'message':
    case 'text_excerpt':
      return null;
  }
}

function getAnchorQuote(anchor: ReferenceAnchorV1): string | null {
  switch (anchor.kind) {
    case 'text_excerpt':
      return anchor.quote;
    case 'message':
    case 'document_anchor':
      return anchor.quote ?? null;
    case 'image_region':
    case 'video_annotation':
      return anchor.label ?? null;
    case 'external_anchor':
      return anchor.title ?? anchor.windowTitle ?? anchor.appName ?? null;
  }
}

function getAnchorMeta(anchor: ReferenceAnchorV1): string {
  switch (anchor.kind) {
    case 'message': {
      const parts = [anchor.messageId];
      if (anchor.threadId) {
        parts.push(`thread ${anchor.threadId}`);
      }
      if (anchor.partId) {
        parts.push(`part ${anchor.partId}`);
      }
      return parts.join(' · ');
    }
    case 'text_excerpt': {
      const parts = [anchor.sourceId];
      if (anchor.startLine !== undefined && anchor.endLine !== undefined) {
        parts.push(
          anchor.startLine === anchor.endLine
            ? `L${anchor.startLine}`
            : `L${anchor.startLine}-L${anchor.endLine}`,
        );
      } else if (anchor.startOffset !== undefined && anchor.endOffset !== undefined) {
        parts.push(`${anchor.startOffset}-${anchor.endOffset}`);
      }
      return parts.join(' · ');
    }
    case 'image_region':
      return `${anchor.mediaId} · ${anchor.shape.kind}`;
    case 'video_annotation': {
      const span =
        anchor.endMs !== undefined
          ? `${anchor.timestampMs}ms-${anchor.endMs}ms`
          : `${anchor.timestampMs}ms`;
      return `${anchor.mediaId} · ${span}`;
    }
    case 'document_anchor': {
      const loc = anchor.location;
      const locSummary =
        loc.kind === 'pdf'
          ? `p.${loc.pageNumber}`
          : loc.kind === 'line_range'
            ? `L${loc.startLine}-L${loc.endLine}`
            : loc.kind === 'markdown'
              ? (loc.headingId ?? (loc.startLine !== undefined ? `L${loc.startLine}` : 'markdown'))
              : (loc.sectionId ?? (loc.paragraphIndex !== undefined ? `¶${loc.paragraphIndex}` : 'docx'));
      return `${anchor.documentKind} · ${locSummary}`;
    }
    case 'external_anchor': {
      const parts: string[] = [anchor.sourceKind];
      if (anchor.appName) {
        parts.push(anchor.appName);
      }
      if (anchor.selector) {
        parts.push(anchor.selector);
      }
      return parts.join(' · ');
    }
  }
}

function getAnchorAuthorKind(anchor: ReferenceAnchorV1): ParticipantKindV1 | null {
  return anchor.kind === 'message' && anchor.authorKind ? anchor.authorKind : null;
}

function formatAuthorDisplay(author: ReplyAuthorV1): string {
  const kindLabel = AUTHOR_KIND_LABELS[author.kind];
  const name = revealBidiControls(author.label ?? author.id);
  return `${kindLabel}: ${name}`;
}

/**
 * Capture a `TextExcerptAnchorV1` from the current non-collapsed DOM selection inside `sourceEl`.
 * Returns `null` when there is no active selection contained within `sourceEl`.
 */
export function captureTextExcerptAnchor(
  sourceEl: Element,
  sourceId: string,
  options?: Pick<CaptureSelectionOptions, 'contextChars' | 'includeLines'>,
): TextExcerptAnchorV1 | null {
  const doc = sourceEl.ownerDocument;
  if (!doc) {
    return null;
  }
  const selection = getSelectionAround(sourceEl, doc);
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode || !sourceEl.contains(anchorNode) || !sourceEl.contains(focusNode)) {
    return null;
  }

  const measureOffset = (node: Node, offset: number): number => {
    const range = doc.createRange();
    range.selectNodeContents(sourceEl);
    range.setEnd(node, offset);
    return range.toString().length;
  };

  const from = measureOffset(anchorNode, anchorOffset);
  const to = measureOffset(focusNode, focusOffset);
  const startOffset = Math.min(from, to);
  const endOffset = Math.max(from, to);
  const fullText = sourceEl.textContent ?? '';
  const quote = fullText.slice(startOffset, endOffset);
  if (startOffset === endOffset || !/\S/.test(quote)) {
    return null;
  }

  const contextChars = Math.max(0, options?.contextChars ?? DEFAULT_CONTEXT_CHARS);
  const includeLines = options?.includeLines ?? true;
  const prefix = startOffset > 0 ? fullText.slice(Math.max(0, startOffset - contextChars), startOffset) : '';
  const suffix = endOffset < fullText.length ? fullText.slice(endOffset, endOffset + contextChars) : '';

  const base: TextExcerptAnchorV1 = {
    kind: 'text_excerpt',
    sourceId,
    quote,
    startOffset,
    endOffset,
    ...(prefix.length > 0 ? { prefix } : {}),
    ...(suffix.length > 0 ? { suffix } : {}),
    ...(includeLines
      ? {
          startLine: countLinesUpTo(fullText, startOffset),
          endLine: countLinesUpTo(fullText, Math.max(startOffset, endOffset - 1)),
        }
      : {}),
  };

  const validated = validateReferenceAnchorV1(base);
  return validated.ok && validated.value.kind === 'text_excerpt' ? validated.value : null;
}

let trayInstanceSeq = 0;

function nextTrayInstanceTag(): string {
  trayInstanceSeq += 1;
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (typeof randomUuid === 'string' && randomUuid.length >= 8) {
    return `${trayInstanceSeq}-${randomUuid.slice(0, 8)}`;
  }
  return `${trayInstanceSeq}-${Date.now().toString(36)}`;
}

function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * Create a zero-dependency T3-style selection, excerpt note draft tray, and single/batch
 * bidirectional reply UI surface backed by `agent-surfaces.reference-reply.v1`.
 */
export function createReplyTray(options: ReplyTrayOptions): ReplyTrayController {
  const doc = options.document ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc) {
    throw new Error('createReplyTray requires a DOM document');
  }

  const instanceTag = nextTrayInstanceTag();
  let nextIdSeq = 1;
  let opts: ReplyTrayOptionsUpdate = {
    author: options.author,
    ariaLabel: options.ariaLabel,
    enterAction: options.enterAction,
    onDispatch: options.onDispatch,
    onFocusAnchor: options.onFocusAnchor,
    onChange: options.onChange,
    onError: options.onError,
    idFactory: options.idFactory,
    timeFactory: options.timeFactory,
  };

  let author: ReplyAuthorV1 = options.author;
  let draftAnchor: ReferenceAnchorV1 | null = null;
  let draftNote = '';
  let items: ReplyItemV1[] = options.initialItems ? [...options.initialItems] : [];
  let editingItemId: string | null = null;
  let editingNote = '';
  let summaryText = options.initialSummary ?? '';
  let lastRemoved: RemovedEntry | null = null;
  let lastError: string | null = null;
  let destroyed = false;

  const hasItemId = (candidate: string): boolean =>
    items.some((entry) => entry.itemId === candidate) ||
    lastRemoved?.item.itemId === candidate;

  const generateId = (prefix: 'reply' | 'item'): string => {
    const custom = opts.idFactory?.(prefix);
    if (typeof custom === 'string' && custom.trim().length > 0) {
      if (prefix !== 'item' || !hasItemId(custom)) {
        return custom;
      }
    }
    let id = `${prefix}-${instanceTag}-${nextIdSeq}`;
    nextIdSeq += 1;
    while (prefix === 'item' && hasItemId(id)) {
      id = `${prefix}-${instanceTag}-${nextIdSeq}`;
      nextIdSeq += 1;
    }
    return id;
  };

  const nowIso = (): string => {
    const custom = opts.timeFactory?.();
    if (typeof custom === 'string' && custom.trim().length > 0) {
      return custom;
    }
    return new Date().toISOString();
  };

  const buildItem = (anchor: ReferenceAnchorV1, noteText?: string): ReplyItemV1 => {
    const trimmed = noteText?.trim() ?? '';
    return {
      itemId: generateId('item'),
      anchor,
      ...(trimmed.length > 0 ? { noteText: trimmed } : {}),
      createdAt: nowIso(),
    };
  };

  // Root container
  const root = doc.createElement('section');
  root.className = 'as-reply-tray';
  setAttrIfChanged(root, 'role', 'region');
  setAttrIfChanged(root, 'aria-label', options.ariaLabel ?? 'Reply draft tray');
  setAttrIfChanged(root, 'data-as-author-kind', author.kind);

  // Header
  const header = doc.createElement('div');
  header.className = 'as-reply-tray-header';

  const titleGroup = doc.createElement('div');
  titleGroup.className = 'as-reply-tray-title-group';

  const titleEl = doc.createElement('span');
  titleEl.className = 'as-reply-tray-title';
  setTextIfChanged(titleEl, 'Replies');

  const countEl = doc.createElement('span');
  countEl.className = 'as-reply-chip';
  setAttrIfChanged(countEl, 'data-as-reply-count', 'true');

  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(countEl);

  const authorChip = doc.createElement('span');
  authorChip.className = 'as-reply-chip';
  setAttrIfChanged(authorChip, 'data-as-reply-author', 'true');

  header.appendChild(titleGroup);
  header.appendChild(authorChip);

  // Error banner
  const errorEl = doc.createElement('div');
  errorEl.className = 'as-reply-error';
  setAttrIfChanged(errorEl, 'role', 'alert');
  setAttrIfChanged(errorEl, 'data-as-reply-error', 'true');
  errorEl.hidden = true;

  // Draft composer (active selection/anchor)
  const composerEl = doc.createElement('div');
  composerEl.className = 'as-reply-composer';
  setAttrIfChanged(composerEl, 'data-as-reply-composer', 'true');
  composerEl.hidden = true;

  const composerPreview = doc.createElement('div');
  composerPreview.className = 'as-reply-preview';

  const composerInput = doc.createElement('textarea');
  composerInput.className = 'as-reply-input';
  composerInput.rows = 2;
  setAttrIfChanged(composerInput, 'aria-label', 'Note for selected reference');
  setAttrIfChanged(composerInput, 'placeholder', 'Add a note...');
  setAttrIfChanged(composerInput, 'data-as-reply-draft-note', 'true');

  const composerActions = doc.createElement('div');
  composerActions.className = 'as-reply-actions';

  const directBtn = doc.createElement('button');
  directBtn.type = 'button';
  directBtn.className = 'as-reply-btn as-reply-btn-primary';
  setAttrIfChanged(directBtn, 'data-as-reply-action', 'direct');
  setTextIfChanged(directBtn, 'Reply directly');

  const saveToTrayBtn = doc.createElement('button');
  saveToTrayBtn.type = 'button';
  saveToTrayBtn.className = 'as-reply-btn';
  setAttrIfChanged(saveToTrayBtn, 'data-as-reply-action', 'save');
  setTextIfChanged(saveToTrayBtn, 'Save to tray');

  const cancelDraftBtn = doc.createElement('button');
  cancelDraftBtn.type = 'button';
  cancelDraftBtn.className = 'as-reply-btn as-reply-btn-ghost';
  setAttrIfChanged(cancelDraftBtn, 'data-as-reply-action', 'cancel-draft');
  setTextIfChanged(cancelDraftBtn, 'Cancel');

  composerActions.appendChild(directBtn);
  composerActions.appendChild(saveToTrayBtn);
  composerActions.appendChild(cancelDraftBtn);

  composerEl.appendChild(composerPreview);
  composerEl.appendChild(composerInput);
  composerEl.appendChild(composerActions);

  // Saved items list
  const listEl = doc.createElement('div');
  listEl.className = 'as-reply-list';
  setAttrIfChanged(listEl, 'role', 'list');
  setAttrIfChanged(listEl, 'aria-label', 'Saved reply notes');
  setAttrIfChanged(listEl, 'data-as-reply-list', 'true');

  // Batch summary & footer controls
  const footerEl = doc.createElement('div');
  footerEl.className = 'as-reply-footer';
  setAttrIfChanged(footerEl, 'data-as-reply-footer', 'true');

  const summaryInput = doc.createElement('input');
  summaryInput.type = 'text';
  summaryInput.className = 'as-reply-input as-reply-summary-input';
  setAttrIfChanged(summaryInput, 'aria-label', 'Batch reply summary');
  setAttrIfChanged(summaryInput, 'placeholder', 'Optional summary for batch reply...');
  setAttrIfChanged(summaryInput, 'data-as-reply-summary', 'true');

  const footerActions = doc.createElement('div');
  footerActions.className = 'as-reply-actions';

  const sendBatchBtn = doc.createElement('button');
  sendBatchBtn.type = 'button';
  sendBatchBtn.className = 'as-reply-btn as-reply-btn-primary';
  setAttrIfChanged(sendBatchBtn, 'data-as-reply-action', 'send-batch');

  const undoBtn = doc.createElement('button');
  undoBtn.type = 'button';
  undoBtn.className = 'as-reply-btn as-reply-btn-ghost';
  setAttrIfChanged(undoBtn, 'data-as-reply-action', 'undo');
  setTextIfChanged(undoBtn, 'Undo remove');

  const clearBtn = doc.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'as-reply-btn as-reply-btn-ghost';
  setAttrIfChanged(clearBtn, 'data-as-reply-action', 'clear');
  setTextIfChanged(clearBtn, 'Clear tray');

  footerActions.appendChild(sendBatchBtn);
  footerActions.appendChild(undoBtn);
  footerActions.appendChild(clearBtn);

  footerEl.appendChild(summaryInput);
  footerEl.appendChild(footerActions);

  root.appendChild(header);
  root.appendChild(errorEl);
  root.appendChild(composerEl);
  root.appendChild(listEl);
  root.appendChild(footerEl);

  const getState = (): ReplyTrayState => ({
    author,
    draftAnchor,
    draftNote,
    items: items.slice(),
    editingItemId,
    editingNote,
    summaryText,
    canUndoRemove: lastRemoved !== null,
    lastError,
  });

  const emitChange = (): void => {
    opts.onChange?.(getState());
  };

  const setError = (message: string | null): void => {
    lastError = message;
    if (message === null) {
      errorEl.hidden = true;
      setTextIfChanged(errorEl, '');
      return;
    }
    const safe = revealBidiControls(message);
    errorEl.hidden = false;
    setTextIfChanged(errorEl, safe);
    opts.onError?.(message);
  };

  const renderAnchorPreview = (container: Element, anchor: ReferenceAnchorV1): void => {
    clearChildren(container);

    const metaRow = doc.createElement('div');
    metaRow.className = 'as-reply-chip-row';

    const kindChip = doc.createElement('span');
    kindChip.className = 'as-reply-chip';
    setAttrIfChanged(kindChip, 'data-as-anchor-kind', anchor.kind);
    setTextIfChanged(kindChip, ANCHOR_KIND_LABELS[anchor.kind]);
    metaRow.appendChild(kindChip);

    const anchorAuthor = getAnchorAuthorKind(anchor);
    if (anchorAuthor) {
      const targetAuthorChip = doc.createElement('span');
      targetAuthorChip.className = 'as-reply-chip';
      setAttrIfChanged(targetAuthorChip, 'data-as-target-author-kind', anchorAuthor);
      setTextIfChanged(targetAuthorChip, `To ${AUTHOR_KIND_LABELS[anchorAuthor]}`);
      metaRow.appendChild(targetAuthorChip);
    }

    const metaText = doc.createElement('span');
    metaText.className = 'as-reply-meta';
    setTextIfChanged(metaText, revealBidiControls(getAnchorMeta(anchor)));
    metaRow.appendChild(metaText);

    container.appendChild(metaRow);

    const rawUrl = getAnchorUrl(anchor);
    if (rawUrl) {
      const safeUrl = resolveSafeLinkUrl(rawUrl);
      if (safeUrl) {
        const linkEl = doc.createElement('a');
        linkEl.className = 'as-reply-link';
        linkEl.href = safeUrl;
        setAttrIfChanged(linkEl, 'rel', 'noopener noreferrer');
        setAttrIfChanged(linkEl, 'target', '_blank');
        setTextIfChanged(linkEl, revealBidiControls(rawUrl));
        container.appendChild(linkEl);
      } else {
        const unsafeUrlEl = doc.createElement('span');
        unsafeUrlEl.className = 'as-reply-meta as-reply-blocked-url';
        setAttrIfChanged(unsafeUrlEl, 'data-as-blocked-url', 'true');
        setTextIfChanged(unsafeUrlEl, 'Blocked unsafe URL');
        container.appendChild(unsafeUrlEl);
      }
    }

    const quote = getAnchorQuote(anchor);
    if (quote && quote.length > 0) {
      const quoteEl = doc.createElement('blockquote');
      quoteEl.className = 'as-reply-quote';
      setTextIfChanged(quoteEl, revealBidiControls(quote));
      container.appendChild(quoteEl);
    }
  };

  const buildAndDispatch = (
    dispatchMode: DispatchModeV1,
    envelopeItems: readonly ReplyItemV1[],
    includeSummary: boolean,
  ): ReplyBatchEnvelopeV1 | null => {
    const trimmedSummary = includeSummary ? summaryText.trim() : '';
    const candidate: ReplyBatchEnvelopeV1 = {
      schemaVersion: REFERENCE_REPLY_SCHEMA_VERSION_V1,
      replyId: generateId('reply'),
      dispatchMode,
      author,
      items: envelopeItems,
      ...(trimmedSummary.length > 0 ? { summaryText: trimmedSummary } : {}),
      createdAt: nowIso(),
    };

    const validation = validateReplyBatchEnvelopeV1(candidate);
    if (!validation.ok) {
      setError(validation.error);
      return null;
    }

    setError(null);
    return validation.value;
  };

  const render = (): void => {
    setAttrIfChanged(root, 'aria-label', opts.ariaLabel ?? 'Reply draft tray');
    setAttrIfChanged(root, 'data-as-author-kind', author.kind);
    setAttrIfChanged(authorChip, 'data-as-author-kind', author.kind);
    setTextIfChanged(authorChip, formatAuthorDisplay(author));
    setTextIfChanged(countEl, `${items.length}`);

    // Composer visibility & content
    if (draftAnchor) {
      composerEl.hidden = false;
      renderAnchorPreview(composerPreview, draftAnchor);
      if (composerInput.value !== draftNote) {
        composerInput.value = draftNote;
      }
    } else {
      composerEl.hidden = true;
      clearChildren(composerPreview);
      if (composerInput.value !== '') {
        composerInput.value = '';
      }
    }

    // List items
    clearChildren(listEl);
    for (const item of items) {
      const row = doc.createElement('div');
      row.className = 'as-reply-item';
      setAttrIfChanged(row, 'role', 'listitem');
      setAttrIfChanged(row, 'data-as-reply-item-id', item.itemId);

      const preview = doc.createElement('div');
      preview.className = 'as-reply-preview';
      renderAnchorPreview(preview, item.anchor);
      row.appendChild(preview);

      const isEditing = editingItemId === item.itemId;
      if (isEditing) {
        const editInput = doc.createElement('textarea');
        editInput.className = 'as-reply-input';
        editInput.rows = 2;
        editInput.value = editingNote;
        setAttrIfChanged(editInput, 'aria-label', 'Edit reply note');
        setAttrIfChanged(editInput, 'data-as-reply-edit-input', item.itemId);

        editInput.addEventListener('input', () => {
          editingNote = editInput.value;
        });

        editInput.addEventListener('keydown', (event: KeyboardEvent) => {
          if (isImeComposing(event)) {
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            const targetId = item.itemId;
            cancelEdit();
            focusItemButton(targetId, 'edit');
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            const targetId = item.itemId;
            updateItemNote(targetId, editInput.value);
            focusItemButton(targetId, 'edit');
          }
        });

        const editActions = doc.createElement('div');
        editActions.className = 'as-reply-actions';

        const saveEditBtn = doc.createElement('button');
        saveEditBtn.type = 'button';
        saveEditBtn.className = 'as-reply-btn as-reply-btn-primary';
        setAttrIfChanged(saveEditBtn, 'data-as-reply-action', 'save-edit');
        setTextIfChanged(saveEditBtn, 'Save');
        saveEditBtn.addEventListener('click', () => {
          const targetId = item.itemId;
          updateItemNote(targetId, editInput.value);
          focusItemButton(targetId, 'edit');
        });

        const cancelEditBtn = doc.createElement('button');
        cancelEditBtn.type = 'button';
        cancelEditBtn.className = 'as-reply-btn as-reply-btn-ghost';
        setAttrIfChanged(cancelEditBtn, 'data-as-reply-action', 'cancel-edit');
        setTextIfChanged(cancelEditBtn, 'Cancel');
        cancelEditBtn.addEventListener('click', () => {
          const targetId = item.itemId;
          cancelEdit();
          focusItemButton(targetId, 'edit');
        });

        editActions.appendChild(saveEditBtn);
        editActions.appendChild(cancelEditBtn);
        row.appendChild(editInput);
        row.appendChild(editActions);
      } else {
        if (item.noteText) {
          const noteEl = doc.createElement('p');
          noteEl.className = 'as-reply-note';
          setTextIfChanged(noteEl, revealBidiControls(item.noteText));
          row.appendChild(noteEl);
        }

        const itemActions = doc.createElement('div');
        itemActions.className = 'as-reply-actions';

        const focusBtn = doc.createElement('button');
        focusBtn.type = 'button';
        focusBtn.className = 'as-reply-btn as-reply-btn-ghost';
        setAttrIfChanged(focusBtn, 'data-as-reply-action', 'focus');
        setAttrIfChanged(focusBtn, 'aria-label', `Focus ${ANCHOR_KIND_LABELS[item.anchor.kind]} reference`);
        setTextIfChanged(focusBtn, 'Focus');
        focusBtn.addEventListener('click', () => {
          opts.onFocusAnchor?.(item.anchor, item.itemId);
        });

        const editBtn = doc.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'as-reply-btn as-reply-btn-ghost';
        setAttrIfChanged(editBtn, 'data-as-reply-action', 'edit');
        setAttrIfChanged(editBtn, 'aria-label', `Edit note for ${ANCHOR_KIND_LABELS[item.anchor.kind]} reference`);
        setTextIfChanged(editBtn, 'Edit');
        editBtn.addEventListener('click', () => {
          startEdit(item.itemId);
          const editInputs = listEl.querySelectorAll<HTMLTextAreaElement>(
            '[data-as-reply-edit-input]',
          );
          for (const inputEl of Array.from(editInputs)) {
            if (
              inputEl.getAttribute('data-as-reply-edit-input') === item.itemId &&
              isHtmlElementNode(inputEl)
            ) {
              inputEl.focus();
              break;
            }
          }
        });

        const removeBtn = doc.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'as-reply-btn as-reply-btn-ghost';
        setAttrIfChanged(removeBtn, 'data-as-reply-action', 'remove');
        setAttrIfChanged(removeBtn, 'aria-label', `Remove ${ANCHOR_KIND_LABELS[item.anchor.kind]} reference`);
        setTextIfChanged(removeBtn, 'Remove');
        removeBtn.addEventListener('click', () => {
          removeItem(item.itemId);
          if (lastRemoved !== null && isHtmlElementNode(undoBtn)) {
            undoBtn.focus();
          }
        });

        itemActions.appendChild(focusBtn);
        itemActions.appendChild(editBtn);
        itemActions.appendChild(removeBtn);
        row.appendChild(itemActions);
      }

      listEl.appendChild(row);
    }

    // Footer state
    if (summaryInput.value !== summaryText) {
      summaryInput.value = summaryText;
    }
    const hasItems = items.length > 0;
    const hasUndo = lastRemoved !== null;
    footerEl.hidden = !hasItems && !hasUndo;
    summaryInput.hidden = !hasItems;
    sendBatchBtn.hidden = !hasItems;
    clearBtn.hidden = !hasItems;
    undoBtn.hidden = !hasUndo;
    setTextIfChanged(sendBatchBtn, hasItems ? `Send batch (${items.length})` : 'Send batch');
  };

  const focusItemButton = (itemId: string, action: 'edit' | 'focus' | 'remove'): void => {
    const rows = listEl.querySelectorAll<HTMLElement>('[data-as-reply-item-id]');
    for (const row of Array.from(rows)) {
      if (row.getAttribute('data-as-reply-item-id') !== itemId) {
        continue;
      }
      const btn = row.querySelector<HTMLButtonElement>(`[data-as-reply-action="${action}"]`);
      if (btn && isHtmlElementNode(btn)) {
        btn.focus();
      }
      break;
    }
  };

  const setAuthor = (nextAuthor: ReplyAuthorV1): void => {
    const check = validateReplyAuthorV1(nextAuthor);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    author = check.value;
    setError(null);
    render();
    emitChange();
  };

  const openDraft = (anchor: ReferenceAnchorV1, initialNote = ''): void => {
    const check = validateReferenceAnchorV1(anchor);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    draftAnchor = check.value;
    draftNote = initialNote;
    setError(null);
    render();
    if (isHtmlElementNode(composerInput)) {
      composerInput.focus();
    }
    emitChange();
  };

  const cancelDraft = (): void => {
    if (draftAnchor === null && draftNote === '') {
      return;
    }
    draftAnchor = null;
    draftNote = '';
    setError(null);
    render();
    emitChange();
  };

  const captureSelection = (
    sourceEl: Element,
    sourceId: string,
    captureOptions?: CaptureSelectionOptions,
  ): TextExcerptAnchorV1 | null => {
    const anchor = captureTextExcerptAnchor(sourceEl, sourceId, captureOptions);
    if (!anchor) {
      return null;
    }
    if (captureOptions?.openDraft !== false) {
      openDraft(anchor, captureOptions?.initialNote ?? '');
    }
    return anchor;
  };

  const addItem = (anchor: ReferenceAnchorV1, noteText?: string): ReplyItemV1 | null => {
    const check = validateReferenceAnchorV1(anchor);
    if (!check.ok) {
      setError(check.error);
      return null;
    }
    const item = buildItem(check.value, noteText);
    items = [...items, item];
    setError(null);
    render();
    emitChange();
    return item;
  };

  const updateItemNote = (itemId: string, noteText: string): boolean => {
    const idx = items.findIndex((entry) => entry.itemId === itemId);
    if (idx === -1) {
      return false;
    }
    const existing = items[idx]!;
    const trimmed = noteText.trim();
    const updated: ReplyItemV1 = {
      itemId: existing.itemId,
      anchor: existing.anchor,
      ...(trimmed.length > 0 ? { noteText: trimmed } : {}),
      ...(existing.voiceSegments ? { voiceSegments: existing.voiceSegments } : {}),
      createdAt: existing.createdAt,
    };
    items = items.map((entry, i) => (i === idx ? updated : entry));
    editingItemId = null;
    editingNote = '';
    setError(null);
    render();
    emitChange();
    return true;
  };

  const startEdit = (itemId: string): boolean => {
    const existing = items.find((entry) => entry.itemId === itemId);
    if (!existing) {
      return false;
    }
    editingItemId = itemId;
    editingNote = existing.noteText ?? '';
    render();
    return true;
  };

  const cancelEdit = (): void => {
    if (editingItemId === null) {
      return;
    }
    editingItemId = null;
    editingNote = '';
    render();
  };

  const removeItem = (itemId: string): boolean => {
    const idx = items.findIndex((entry) => entry.itemId === itemId);
    if (idx === -1) {
      return false;
    }
    const removed = items[idx]!;
    lastRemoved = { item: removed, index: idx };
    items = [...items.slice(0, idx), ...items.slice(idx + 1)];
    if (editingItemId === itemId) {
      editingItemId = null;
      editingNote = '';
    }
    render();
    emitChange();
    return true;
  };

  const undoRemove = (): ReplyItemV1 | null => {
    if (!lastRemoved) {
      return null;
    }
    const { item, index } = lastRemoved;
    const insertAt = Math.min(Math.max(0, index), items.length);
    items = [...items.slice(0, insertAt), item, ...items.slice(insertAt)];
    lastRemoved = null;
    render();
    emitChange();
    return item;
  };

  const clear = (): void => {
    if (items.length === 0 && lastRemoved === null) {
      return;
    }
    items = [];
    editingItemId = null;
    editingNote = '';
    summaryText = '';
    lastRemoved = null;
    setError(null);
    render();
    emitChange();
  };

  const setSummaryText = (text: string): void => {
    summaryText = text;
    if (summaryInput.value !== text) {
      summaryInput.value = text;
    }
    emitChange();
  };

  const dispatchDirect = (
    anchorOverride?: ReferenceAnchorV1,
    noteOverride?: string,
  ): ReplyBatchEnvelopeV1 | null => {
    const targetAnchor = anchorOverride ?? draftAnchor;
    if (!targetAnchor) {
      setError('No reference selected for direct reply');
      return null;
    }
    const anchorCheck = validateReferenceAnchorV1(targetAnchor);
    if (!anchorCheck.ok) {
      setError(anchorCheck.error);
      return null;
    }
    const note = noteOverride !== undefined ? noteOverride : draftNote;
    const item = buildItem(anchorCheck.value, note);
    const envelope = buildAndDispatch('direct', [item], false);
    if (!envelope) {
      return null;
    }
    if (!anchorOverride) {
      draftAnchor = null;
      draftNote = '';
    }
    render();
    emitChange();
    opts.onDispatch?.(envelope);
    return envelope;
  };

  const dispatchBatch = (): ReplyBatchEnvelopeV1 | null => {
    const itemsToSend =
      editingItemId === null
        ? items.slice()
        : items.map((entry) => {
            if (entry.itemId !== editingItemId) {
              return entry;
            }
            const trimmed = editingNote.trim();
            return {
              itemId: entry.itemId,
              anchor: entry.anchor,
              ...(trimmed.length > 0 ? { noteText: trimmed } : {}),
              ...(entry.voiceSegments ? { voiceSegments: entry.voiceSegments } : {}),
              createdAt: entry.createdAt,
            };
          });
    const envelope = buildAndDispatch('batch', itemsToSend, true);
    if (!envelope) {
      return null;
    }
    items = [];
    editingItemId = null;
    editingNote = '';
    summaryText = '';
    lastRemoved = null;
    render();
    emitChange();
    opts.onDispatch?.(envelope);
    return envelope;
  };

  const setOptions = (next: ReplyTrayOptionsUpdate): void => {
    opts = { ...opts, ...next };
    if (next.author !== undefined) {
      const check = validateReplyAuthorV1(next.author);
      if (check.ok) {
        author = check.value;
      } else {
        setError(check.error);
      }
    }
    render();
  };

  const handleSaveDraftToTray = (): void => {
    if (!draftAnchor) {
      return;
    }
    const saved = addItem(draftAnchor, composerInput.value);
    if (saved) {
      draftAnchor = null;
      draftNote = '';
      render();
      emitChange();
      if (isHtmlElementNode(sendBatchBtn) && !sendBatchBtn.hidden) {
        sendBatchBtn.focus();
      }
    }
  };

  // Event wiring
  const onComposerInput = (): void => {
    draftNote = composerInput.value;
  };

  const onComposerKeyDown = (event: KeyboardEvent): void => {
    if (isImeComposing(event)) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelDraft();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const enterAction = opts.enterAction ?? 'direct';
      if (enterAction === 'batch') {
        handleSaveDraftToTray();
      } else {
        dispatchDirect(undefined, composerInput.value);
      }
    }
  };

  const onSummaryInput = (): void => {
    summaryText = summaryInput.value;
    emitChange();
  };

  const onSummaryKeyDown = (event: KeyboardEvent): void => {
    if (isImeComposing(event)) {
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && items.length > 0) {
      event.preventDefault();
      dispatchBatch();
    }
  };

  const onDirectClick = (): void => {
    dispatchDirect(undefined, composerInput.value);
  };

  const onSaveClick = (): void => {
    handleSaveDraftToTray();
  };

  const onCancelDraftClick = (): void => {
    cancelDraft();
  };

  const onSendBatchClick = (): void => {
    dispatchBatch();
  };

  const onUndoClick = (): void => {
    const restored = undoRemove();
    if (restored) {
      focusItemButton(restored.itemId, 'edit');
    }
  };

  const onClearClick = (): void => {
    clear();
  };

  composerInput.addEventListener('input', onComposerInput);
  composerInput.addEventListener('keydown', onComposerKeyDown);
  summaryInput.addEventListener('input', onSummaryInput);
  summaryInput.addEventListener('keydown', onSummaryKeyDown);
  directBtn.addEventListener('click', onDirectClick);
  saveToTrayBtn.addEventListener('click', onSaveClick);
  cancelDraftBtn.addEventListener('click', onCancelDraftClick);
  sendBatchBtn.addEventListener('click', onSendBatchClick);
  undoBtn.addEventListener('click', onUndoClick);
  clearBtn.addEventListener('click', onClearClick);

  render();

  const destroy = (): void => {
    if (destroyed) {
      return;
    }
    destroyed = true;
    composerInput.removeEventListener('input', onComposerInput);
    composerInput.removeEventListener('keydown', onComposerKeyDown);
    summaryInput.removeEventListener('input', onSummaryInput);
    summaryInput.removeEventListener('keydown', onSummaryKeyDown);
    directBtn.removeEventListener('click', onDirectClick);
    saveToTrayBtn.removeEventListener('click', onSaveClick);
    cancelDraftBtn.removeEventListener('click', onCancelDraftClick);
    sendBatchBtn.removeEventListener('click', onSendBatchClick);
    undoBtn.removeEventListener('click', onUndoClick);
    clearBtn.removeEventListener('click', onClearClick);
    root.remove();
  };

  return {
    element: root,
    getState,
    setAuthor,
    openDraft,
    cancelDraft,
    captureSelection,
    addItem,
    updateItemNote,
    startEdit,
    cancelEdit,
    removeItem,
    undoRemove,
    clear,
    setSummaryText,
    dispatchDirect,
    dispatchBatch,
    setOptions,
    destroy,
  };
}
