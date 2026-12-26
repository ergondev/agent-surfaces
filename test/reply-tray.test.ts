// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  REFERENCE_REPLY_SCHEMA_VERSION_V1,
  type ReferenceAnchorV1,
  type ReplyAuthorV1,
  type ReplyBatchEnvelopeV1,
  validateReplyBatchEnvelopeV1,
} from '../src/contracts/reference-reply.v1.js';
import { ReplyTray } from '../src/react/index.js';
import {
  captureTextExcerptAnchor,
  createReplyTray,
  type ReplyTrayController,
} from '../src/web/index.js';
import { keyDown } from './web-helpers.js';

const FIXED_TIME = '2026-12-26T10:15:00.000Z';

function makeIdFactory(): (prefix: 'reply' | 'item') => string {
  let seq = 0;
  return (prefix) => {
    seq += 1;
    return `${prefix}-id-${seq}`;
  };
}

const USER_AUTHOR: ReplyAuthorV1 = { kind: 'user', id: 'user-1', label: 'Thomas' };
const AGENT_ALPHA: ReplyAuthorV1 = { kind: 'agent', id: 'agent-alpha', label: 'Reviewer' };
const AGENT_BETA: ReplyAuthorV1 = { kind: 'agent', id: 'agent-beta', label: 'Implementer' };

function createMountedTray(
  overrides: Partial<Parameters<typeof createReplyTray>[0]> = {},
): ReplyTrayController {
  const tray = createReplyTray({
    author: USER_AUTHOR,
    idFactory: makeIdFactory(),
    timeFactory: () => FIXED_TIME,
    ...overrides,
  });
  document.body.appendChild(tray.element);
  return tray;
}

describe('reply-tray web surface', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('captures a text_excerpt anchor from DOM selection with offsets, context, and line numbers', () => {
    const source = document.createElement('p');
    source.textContent = 'First line here.\nSecond line has target phrase inside.\nThird line.';
    document.body.appendChild(source);

    const textNode = source.firstChild as Text;
    const start = textNode.data.indexOf('target phrase');
    const end = start + 'target phrase'.length;

    const selection = document.getSelection()!;
    selection.removeAllRanges();
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
    selection.addRange(range);

    const anchor = captureTextExcerptAnchor(source, 'msg-42', { contextChars: 10 });
    expect(anchor).not.toBeNull();
    expect(anchor).toEqual({
      kind: 'text_excerpt',
      sourceId: 'msg-42',
      quote: 'target phrase',
      prefix: ' line has ',
      suffix: ' inside.\nT',
      startOffset: start,
      endOffset: end,
      startLine: 2,
      endLine: 2,
    });
  });

  it('returns null when DOM selection is collapsed or outside the source element', () => {
    const source = document.createElement('div');
    source.textContent = 'Selectable content';
    const outside = document.createElement('div');
    outside.textContent = 'Outside content';
    document.body.appendChild(source);
    document.body.appendChild(outside);

    const selection = document.getSelection()!;
    selection.removeAllRanges();
    expect(captureTextExcerptAnchor(source, 'src-1')).toBeNull();

    const outsideText = outside.firstChild as Text;
    const range = document.createRange();
    range.setStart(outsideText, 0);
    range.setEnd(outsideText, 7);
    selection.addRange(range);

    expect(captureTextExcerptAnchor(source, 'src-1')).toBeNull();
  });

  it('dispatches a validated single direct reply from a captured selection', () => {
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const tray = createMountedTray({
      onDispatch: (envelope) => dispatched.push(envelope),
    });

    const source = document.createElement('div');
    source.textContent = 'Check line one\nand verify retry logic here.';
    document.body.appendChild(source);

    const textNode = source.firstChild as Text;
    const start = textNode.data.indexOf('retry logic');
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + 'retry logic'.length);
    selection.addRange(range);

    const captured = tray.captureSelection(source, 'msg-10');
    expect(captured?.quote).toBe('retry logic');
    expect(tray.element.querySelector('[data-as-reply-composer]')?.hasAttribute('hidden')).toBe(false);

    const noteInput = tray.element.querySelector<HTMLTextAreaElement>('[data-as-reply-draft-note]')!;
    expect(document.activeElement).toBe(noteInput);
    noteInput.value = 'Should cap backoff at 30s';
    noteInput.dispatchEvent(new Event('input', { bubbles: true }));

    const directBtn = tray.element.querySelector<HTMLButtonElement>('[data-as-reply-action="direct"]')!;
    directBtn.click();

    expect(dispatched).toHaveLength(1);
    const envelope = dispatched[0]!;
    expect(validateReplyBatchEnvelopeV1(envelope).ok).toBe(true);
    expect(envelope.schemaVersion).toBe(REFERENCE_REPLY_SCHEMA_VERSION_V1);
    expect(envelope.dispatchMode).toBe('direct');
    expect(envelope.author).toEqual(USER_AUTHOR);
    expect(envelope.items).toHaveLength(1);
    expect(envelope.items[0]?.noteText).toBe('Should cap backoff at 30s');
    expect(envelope.items[0]?.anchor.kind).toBe('text_excerpt');
    expect(tray.getState().draftAnchor).toBeNull();
    expect(tray.getState().items).toHaveLength(0);
  });

  it('supports multi-item batch tray: add, edit, remove, undo, clear, focus, and send batch', () => {
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const focused: Array<{ anchor: ReferenceAnchorV1; itemId: string }> = [];
    const tray = createMountedTray({
      onDispatch: (env) => dispatched.push(env),
      onFocusAnchor: (anchor, itemId) => focused.push({ anchor, itemId }),
    });

    const excerpt: ReferenceAnchorV1 = {
      kind: 'text_excerpt',
      sourceId: 'msg-1',
      quote: 'timeout = 5000',
      startLine: 12,
      endLine: 12,
    };
    const image: ReferenceAnchorV1 = {
      kind: 'image_region',
      mediaId: 'img-9',
      shape: { kind: 'rect', x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
      label: 'Header clipping',
    };
    const docAnchor: ReferenceAnchorV1 = {
      kind: 'document_anchor',
      documentKind: 'pdf',
      uri: 'https://example.com/spec.pdf',
      title: 'Architecture Spec',
      quote: 'Single source of truth',
      location: { kind: 'pdf', pageNumber: 4 },
    };

    const item1 = tray.addItem(excerpt, 'Increase timeout');
    const item2 = tray.addItem(image, 'Add min-width: 0');
    const item3 = tray.addItem(docAnchor, 'Align section 4');
    expect(item1 && item2 && item3).toBeTruthy();
    expect(tray.getState().items).toHaveLength(3);
    expect(tray.element.querySelector('[data-as-reply-count]')?.textContent).toBe('3');

    // Focus callback
    const firstFocusBtn = tray.element.querySelector<HTMLButtonElement>(
      `[data-as-reply-item-id="${item1!.itemId}"] [data-as-reply-action="focus"]`,
    )!;
    firstFocusBtn.click();
    expect(focused).toEqual([{ anchor: excerpt, itemId: item1!.itemId }]);

    // Edit note via DOM controls
    const editBtn = tray.element.querySelector<HTMLButtonElement>(
      `[data-as-reply-item-id="${item2!.itemId}"] [data-as-reply-action="edit"]`,
    )!;
    editBtn.click();
    const editInput = tray.element.querySelector<HTMLTextAreaElement>(
      `[data-as-reply-edit-input="${item2!.itemId}"]`,
    )!;
    expect(document.activeElement).toBe(editInput);
    editInput.value = 'Clip overflow on narrow viewport';
    editInput.dispatchEvent(new Event('input', { bubbles: true }));
    tray.element.querySelector<HTMLButtonElement>('[data-as-reply-action="save-edit"]')!.click();
    expect(tray.getState().items[1]?.noteText).toBe('Clip overflow on narrow viewport');

    // Remove item & undo
    const removeBtn = tray.element.querySelector<HTMLButtonElement>(
      `[data-as-reply-item-id="${item2!.itemId}"] [data-as-reply-action="remove"]`,
    )!;
    removeBtn.click();
    expect(tray.getState().items.map((i) => i.itemId)).toEqual([item1!.itemId, item3!.itemId]);
    expect(tray.getState().canUndoRemove).toBe(true);

    const undoBtn = tray.element.querySelector<HTMLButtonElement>('[data-as-reply-action="undo"]')!;
    expect(document.activeElement).toBe(undoBtn);
    undoBtn.click();
    expect(tray.getState().items.map((i) => i.itemId)).toEqual([
      item1!.itemId,
      item2!.itemId,
      item3!.itemId,
    ]);
    expect(tray.getState().canUndoRemove).toBe(false);

    // Send batch with summary
    const summaryInput = tray.element.querySelector<HTMLInputElement>('[data-as-reply-summary]')!;
    summaryInput.value = 'Three review findings';
    summaryInput.dispatchEvent(new Event('input', { bubbles: true }));
    const sendBatchBtn = tray.element.querySelector<HTMLButtonElement>(
      '[data-as-reply-action="send-batch"]',
    )!;
    expect(sendBatchBtn.textContent).toBe('Send batch (3)');
    sendBatchBtn.click();

    expect(dispatched).toHaveLength(1);
    const envelope = dispatched[0]!;
    expect(validateReplyBatchEnvelopeV1(envelope).ok).toBe(true);
    expect(envelope.dispatchMode).toBe('batch');
    expect(envelope.summaryText).toBe('Three review findings');
    expect(envelope.items).toHaveLength(3);
    expect(tray.getState().items).toHaveLength(0);
    expect(tray.getState().summaryText).toBe('');

    // Clear tray
    tray.addItem(excerpt, 'temp');
    expect(tray.getState().items).toHaveLength(1);
    tray.element.querySelector<HTMLButtonElement>('[data-as-reply-action="clear"]')!.click();
    expect(tray.getState().items).toHaveLength(0);
    expect(tray.getState().canUndoRemove).toBe(false);
  });

  it('supports bidirectional participant attribution (user->agent, agent->agent, agent->user)', () => {
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const tray = createMountedTray({
      author: USER_AUTHOR,
      onDispatch: (env) => dispatched.push(env),
    });

    const msgToAgent: ReferenceAnchorV1 = {
      kind: 'message',
      messageId: 'm-1',
      authorKind: 'agent',
      quote: 'Build passed',
    };
    tray.dispatchDirect(msgToAgent, 'Please merge after review');

    tray.setAuthor(AGENT_ALPHA);
    tray.dispatchDirect(
      { kind: 'message', messageId: 'm-2', authorKind: 'agent', quote: 'PR ready' },
      'LGTM on contract bounds',
    );

    tray.setAuthor(AGENT_BETA);
    tray.dispatchDirect(
      { kind: 'message', messageId: 'm-3', authorKind: 'user', quote: 'Can we ship?' },
      'Merged and verified',
    );

    expect(dispatched).toHaveLength(3);
    expect(dispatched[0]?.author.kind).toBe('user');
    expect(dispatched[0]?.items[0]?.anchor.kind === 'message' && dispatched[0].items[0].anchor.authorKind).toBe('agent');
    expect(dispatched[1]?.author).toEqual(AGENT_ALPHA);
    expect(dispatched[1]?.items[0]?.anchor.kind === 'message' && dispatched[1].items[0].anchor.authorKind).toBe('agent');
    expect(dispatched[2]?.author).toEqual(AGENT_BETA);
    expect(dispatched[2]?.items[0]?.anchor.kind === 'message' && dispatched[2].items[0].anchor.authorKind).toBe('user');
  });

  it('handles keyboard shortcuts and ARIA roles properly', () => {
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const tray = createMountedTray({
      enterAction: 'batch',
      ariaLabel: 'Review notes tray',
      onDispatch: (env) => dispatched.push(env),
    });

    expect(tray.element.getAttribute('role')).toBe('region');
    expect(tray.element.getAttribute('aria-label')).toBe('Review notes tray');
    expect(tray.element.querySelector('[role="list"]')).not.toBeNull();

    const anchor: ReferenceAnchorV1 = {
      kind: 'text_excerpt',
      sourceId: 'doc-1',
      quote: 'alpha beta',
    };

    // Escape cancels draft
    tray.openDraft(anchor, 'discard me');
    const draftInput = tray.element.querySelector<HTMLTextAreaElement>('[data-as-reply-draft-note]')!;
    keyDown(draftInput, 'Escape');
    expect(tray.getState().draftAnchor).toBeNull();

    // Enter with enterAction='batch' saves to tray
    tray.openDraft(anchor, 'first note');
    keyDown(draftInput, 'Shift+Enter', { shiftKey: true }); // ignored
    expect(tray.getState().items).toHaveLength(0);
    keyDown(draftInput, 'Enter');
    expect(tray.getState().items).toHaveLength(1);
    expect(tray.getState().items[0]?.noteText).toBe('first note');

    // Escape cancels item edit
    const itemId = tray.getState().items[0]!.itemId;
    tray.startEdit(itemId);
    const editInput = tray.element.querySelector<HTMLTextAreaElement>(
      `[data-as-reply-edit-input="${itemId}"]`,
    )!;
    editInput.value = 'changed';
    keyDown(editInput, 'Escape');
    expect(tray.getState().items[0]?.noteText).toBe('first note');

    // Enter on summary dispatches batch
    const summaryInput = tray.element.querySelector<HTMLInputElement>('[data-as-reply-summary]')!;
    summaryInput.value = 'Batch summary';
    summaryInput.dispatchEvent(new Event('input', { bubbles: true }));
    keyDown(summaryInput, 'Enter');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.dispatchMode).toBe('batch');
    expect(dispatched[0]?.summaryText).toBe('Batch summary');
  });

  it('escapes untrusted text, reveals bidi controls, and blocks unsafe URLs', () => {
    const errors: string[] = [];
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const tray = createMountedTray({
      onError: (msg) => errors.push(msg),
      onDispatch: (env) => dispatched.push(env),
    });

    const xssQuote = '<img src=x onerror="alert(1)">\u202Eevil';
    tray.addItem(
      {
        kind: 'text_excerpt',
        sourceId: 'msg-xss',
        quote: xssQuote,
      },
      '<script>window.pwned=true</script>',
    );

    expect(tray.element.querySelector('img')).toBeNull();
    expect(tray.element.querySelector('script')).toBeNull();
    expect(tray.element.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(tray.element.textContent).toContain('[U+202E]');
    expect(tray.element.textContent).toContain('<script>window.pwned=true</script>');

    // Safe external link renders with noopener noreferrer
    tray.addItem({
      kind: 'external_anchor',
      sourceKind: 'website',
      title: 'Docs',
      url: 'https://example.com/guide',
    });
    const safeLink = tray.element.querySelector<HTMLAnchorElement>('a.as-reply-link');
    expect(safeLink).not.toBeNull();
    expect(safeLink?.getAttribute('href')).toBe('https://example.com/guide');
    expect(safeLink?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(safeLink?.getAttribute('target')).toBe('_blank');

    // Unsafe URL rejected by contract validator before entering tray or dispatching
    const unsafeAnchor = {
      kind: 'external_anchor',
      sourceKind: 'website',
      url: 'javascript:alert(1)',
    } as unknown as ReferenceAnchorV1;
    expect(tray.addItem(unsafeAnchor, 'bad')).toBeNull();
    expect(tray.dispatchDirect(unsafeAnchor, 'bad')).toBeNull();
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(dispatched).toHaveLength(0);
  });

  it('mounts once and uses stable callback proxies in the React adapter', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const controllerRef: { current: ReplyTrayController | null } = { current: null };

    const calls1: ReplyBatchEnvelopeV1[] = [];
    const calls2: ReplyBatchEnvelopeV1[] = [];

    await act(async () => {
      root.render(
        createElement(ReplyTray, {
          author: USER_AUTHOR,
          controllerRef,
          idFactory: makeIdFactory(),
          timeFactory: () => FIXED_TIME,
          onDispatch: (env) => calls1.push(env),
        }),
      );
    });

    const firstElement = container.querySelector('.as-reply-tray');
    expect(firstElement).not.toBeNull();
    expect(controllerRef.current).not.toBeNull();

    // Re-render with new callback reference and new author
    await act(async () => {
      root.render(
        createElement(ReplyTray, {
          author: AGENT_ALPHA,
          controllerRef,
          idFactory: makeIdFactory(),
          timeFactory: () => FIXED_TIME,
          onDispatch: (env) => calls2.push(env),
        }),
      );
    });

    // Same DOM element retained (mounted once)
    expect(container.querySelector('.as-reply-tray')).toBe(firstElement);
    expect(container.querySelector('[data-as-reply-author]')?.textContent).toBe('Agent: Reviewer');

    await act(async () => {
      controllerRef.current?.dispatchDirect(
        { kind: 'message', messageId: 'm-9', authorKind: 'user', quote: 'Hi' },
        'Hello from agent',
      );
    });

    expect(calls1).toHaveLength(0);
    expect(calls2).toHaveLength(1);
    expect(calls2[0]?.author).toEqual(AGENT_ALPHA);

    await act(async () => {
      root.unmount();
    });
    expect(controllerRef.current).toBeNull();
    expect(container.querySelector('.as-reply-tray')).toBeNull();
  });

  it('ignores Enter and Escape during IME composition (B1)', () => {
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const tray = createReplyTray({
      document,
      author: USER_AUTHOR,
      timeFactory: () => FIXED_TIME,
      onDispatch: (env) => dispatched.push(env),
    });
    document.body.appendChild(tray.element);

    tray.openDraft({ kind: 'message', messageId: 'm-ime', quote: 'Hello' }, '変換中');
    const composerInput = tray.element.querySelector<HTMLTextAreaElement>(
      '.as-reply-composer .as-reply-input',
    )!;
    const enterIme = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
    composerInput.dispatchEvent(enterIme);
    expect(dispatched).toHaveLength(0);
    expect(tray.getState().draftAnchor).not.toBeNull();

    const escIme = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
    composerInput.dispatchEvent(escIme);
    expect(tray.getState().draftAnchor).not.toBeNull();

    tray.addItem({ kind: 'message', messageId: 'm-ime-2', quote: 'Line 2' }, 'note');
    const summaryInput = tray.element.querySelector<HTMLInputElement>('.as-reply-summary-input')!;
    summaryInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
    );
    expect(dispatched).toHaveLength(0);
    expect(tray.getState().items).toHaveLength(1);
    tray.destroy();
  });

  it('commits an open item edit when Send batch is triggered (B2)', () => {
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const tray = createReplyTray({
      document,
      author: USER_AUTHOR,
      timeFactory: () => FIXED_TIME,
      onDispatch: (env) => dispatched.push(env),
    });
    document.body.appendChild(tray.element);

    const added = tray.addItem({ kind: 'message', messageId: 'm-edit-batch', quote: 'Q' }, 'old');
    expect(added).not.toBeNull();
    tray.startEdit(added!.itemId);

    const editInput = tray.element.querySelector<HTMLTextAreaElement>('[data-as-reply-edit-input]')!;
    editInput.value = 'new';
    editInput.dispatchEvent(new Event('input', { bubbles: true }));

    const sendBtn = tray.element.querySelector<HTMLButtonElement>('[data-as-reply-action="send-batch"]')!;
    sendBtn.click();

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.items[0]?.noteText).toBe('new');
    expect(tray.getState().items).toHaveLength(0);
    tray.destroy();
  });

  it('prevents default itemId collisions with initialItems and across trays (B3)', () => {
    const dispatched: ReplyBatchEnvelopeV1[] = [];
    const tray1 = createReplyTray({
      document,
      author: USER_AUTHOR,
      timeFactory: () => FIXED_TIME,
      initialItems: [
        {
          itemId: 'item-1',
          anchor: { kind: 'message', messageId: 'm-init', quote: 'Init' },
          noteText: 'restored',
          createdAt: FIXED_TIME,
        },
      ],
      onDispatch: (env) => dispatched.push(env),
    });
    const added = tray1.addItem({ kind: 'message', messageId: 'm-new', quote: 'New' }, 'added');
    expect(added).not.toBeNull();
    expect(added!.itemId).not.toBe('item-1');

    const env1 = tray1.dispatchBatch();
    expect(env1).not.toBeNull();
    expect(env1!.items).toHaveLength(2);

    const tray2 = createReplyTray({
      document,
      author: USER_AUTHOR,
      timeFactory: () => FIXED_TIME,
    });
    const env2 = tray2.dispatchDirect({ kind: 'message', messageId: 'm-2', quote: 'Other' }, 'hi');
    expect(env2).not.toBeNull();
    expect(env2!.replyId).not.toBe(env1!.replyId);

    tray1.destroy();
    tray2.destroy();
  });

  it('preserves mounted React tray and drafts when controllerRef identity changes (B4)', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const refA: { current: ReplyTrayController | null } = { current: null };
    const refB: { current: ReplyTrayController | null } = { current: null };

    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(ReplyTray, { author: USER_AUTHOR, controllerRef: refA }));
    });
    const el1 = container.querySelector('.as-reply-tray');
    expect(el1).not.toBeNull();
    expect(refA.current).not.toBeNull();

    refA.current!.addItem({ kind: 'message', messageId: 'm-keep', quote: 'Keep me' }, 'draft');

    await act(async () => {
      root.render(createElement(ReplyTray, { author: USER_AUTHOR, controllerRef: refB }));
    });
    expect(container.querySelector('.as-reply-tray')).toBe(el1);
    expect(refA.current).toBeNull();
    expect(refB.current).not.toBeNull();
    expect(refB.current!.getState().items).toHaveLength(1);

    await act(async () => {
      root.unmount();
    });
    expect(refB.current).toBeNull();
  });

  it('handles itemIds containing quotes safely when editing and focusing (N1)', () => {
    const tray = createReplyTray({
      document,
      author: USER_AUTHOR,
      timeFactory: () => FIXED_TIME,
      initialItems: [
        {
          itemId: 'item-"quoted"',
          anchor: { kind: 'message', messageId: 'm-q', quote: 'Quoted ID' },
          noteText: 'initial',
          createdAt: FIXED_TIME,
        },
      ],
    });
    document.body.appendChild(tray.element);

    const editBtn = tray.element.querySelector<HTMLButtonElement>('[data-as-reply-action="edit"]')!;
    expect(() => editBtn.click()).not.toThrow();
    const editInput = tray.element.querySelector<HTMLTextAreaElement>('[data-as-reply-edit-input]')!;
    expect(editInput).not.toBeNull();
    expect(editInput.getAttribute('data-as-reply-edit-input')).toBe('item-"quoted"');
    tray.destroy();
  });
});
