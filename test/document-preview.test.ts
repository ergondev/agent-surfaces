// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  validateReferenceAnchorV1,
  type DocumentAnchorV1,
} from '../src/contracts/reference-reply.v1.js';
import { createDocumentPreview as createFromRoot } from '../src/index.js';
import { DocumentPreview } from '../src/react/index.js';
import {
  createDocumentPreview,
  type DocumentPreviewDiagnostic,
  type DocumentPreviewEmission,
  type DocumentPreviewPin,
  type DocxStructuredDocument,
  type PdfPageRendererAdapter,
  type PdfRenderedPage,
} from '../src/web/index.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Document preview surface (mo-t45db0)', () => {
  it('re-exports createDocumentPreview from root, web, and react entrypoints', () => {
    expect(createFromRoot).toBe(createDocumentPreview);
    expect(typeof DocumentPreview).toBe('function');
  });

  describe('Markdown preview', () => {
    const sampleMarkdown = [
      '# Overview',
      '',
      'First paragraph with **bold** text.',
      '',
      '## Details',
      '',
      '- item one',
      '- item two',
      '',
      '```ts',
      'const answer = 42;',
      '```',
    ].join('\n');

    it('renders headings, line gutters, and emits validated direct/tray anchors', () => {
      const direct: DocumentPreviewEmission[] = [];
      const tray: DocumentPreviewEmission[] = [];

      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/docs/spec.md',
          title: 'Spec',
          content: sampleMarkdown,
        },
        onReplyDirect: (e) => direct.push(e),
        onAddToTray: (e) => tray.push(e),
      });
      document.body.appendChild(preview.element);

      const blocks = preview.element.querySelectorAll('.as-doc-md-block');
      expect(blocks.length).toBe(5);
      expect(blocks[0]?.getAttribute('data-as-md-heading-id')).toBe('overview');
      expect(blocks[0]?.getAttribute('data-as-md-start-line')).toBe('1');
      expect(blocks[0]?.querySelector('.as-doc-md-gutter')?.textContent).toBe('1');
      expect(blocks[3]?.querySelector('.as-doc-md-gutter')?.textContent).toBe('7-8');

      // Click heading block -> emit direct reply with note
      (blocks[0] as HTMLElement).click();
      const noteInput = preview.element.querySelector('.as-doc-note-input') as HTMLTextAreaElement;
      noteInput.value = 'Clarify scope here';
      (preview.element.querySelector('.as-doc-composer-actions .as-button-primary') as HTMLButtonElement).click();

      expect(direct).toHaveLength(1);
      expect(direct[0]?.noteText).toBe('Clarify scope here');
      expect(direct[0]?.anchor.kind).toBe('document_anchor');
      expect(direct[0]?.anchor.documentKind).toBe('markdown');
      expect(direct[0]?.anchor.location).toEqual({
        kind: 'markdown',
        blockIndex: 0,
        startLine: 1,
        endLine: 1,
        headingId: 'overview',
      });
      expect(validateReferenceAnchorV1(direct[0]?.anchor).ok).toBe(true);

      // Select line range via Shift+click (paragraph -> list) -> add to tray
      (blocks[1] as HTMLElement).click();
      blocks[3]?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
      const trayBtn = Array.from(preview.element.querySelectorAll('.as-doc-composer-actions button')).find(
        (b) => b.textContent === 'Add to tray',
      ) as HTMLButtonElement;
      trayBtn.click();

      expect(tray).toHaveLength(1);
      expect(tray[0]?.anchor.location).toEqual({
        kind: 'markdown',
        blockIndex: 1,
        startLine: 3,
        endLine: 8,
      });
      expect(validateReferenceAnchorV1(tray[0]?.anchor).ok).toBe(true);

      preview.destroy();
    });

    it('renders pinned notes in margin and jumps back to heading/line location', () => {
      const jumped: DocumentPreviewPin[] = [];
      const pins: DocumentPreviewPin[] = [
        {
          id: 'pin-md-1',
          anchor: {
            kind: 'document_anchor',
            documentKind: 'markdown',
            uri: 'https://example.com/docs/spec.md',
            quote: '## Details',
            location: { kind: 'markdown', headingId: 'details', startLine: 5, endLine: 5 },
          },
          noteText: 'Expand this section',
        },
      ];

      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/docs/spec.md',
          content: sampleMarkdown,
        },
        pins,
        onJumpToPin: (p) => jumped.push(p),
      });
      document.body.appendChild(preview.element);

      const pinnedBlock = preview.element.querySelector('[data-as-md-heading-id="details"]');
      expect(pinnedBlock?.getAttribute('data-as-doc-pinned')).toBe('true');

      const pinCard = preview.element.querySelector('.as-doc-pin-card') as HTMLButtonElement;
      expect(pinCard).not.toBeNull();
      expect(pinCard.textContent).toContain('Expand this section');
      pinCard.click();

      expect(jumped).toHaveLength(1);
      expect(jumped[0]?.id).toBe('pin-md-1');
      expect(pinnedBlock?.getAttribute('data-as-doc-highlighted')).toBe('true');

      preview.destroy();
    });

    it('supports keyboard selection (Enter) on blocks', () => {
      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/docs/spec.md',
          content: sampleMarkdown,
        },
      });
      document.body.appendChild(preview.element);

      const block = preview.element.querySelector('[data-as-md-block-index="2"]') as HTMLElement;
      block.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(preview.getSelection()?.location).toEqual({
        kind: 'markdown',
        blockIndex: 2,
        startLine: 5,
        endLine: 5,
        headingId: 'details',
      });

      preview.destroy();
    });
  });

  describe('PDF preview', () => {
    function createMockPdfAdapter(): PdfPageRendererAdapter {
      return {
        pageCount: 3,
        async renderPage(pageNumber, { document: doc }) {
          const canvas = doc.createElement('div');
          canvas.setAttribute('data-mock-page', String(pageNumber));
          canvas.textContent = `Rendered PDF page ${pageNumber}`;
          return {
            width: 800,
            height: 1000,
            element: canvas,
            textRuns: [
              {
                text: `Summary line on page ${pageNumber}`,
                x: 0.1,
                y: 0.2,
                width: 0.5,
                height: 0.05,
                startOffset: 0,
                endOffset: 24,
              },
            ],
          };
        },
      };
    }

    it('navigates pages, pins text spans, pins normalized rect regions, and jumps via overlays', async () => {
      const direct: DocumentPreviewEmission[] = [];
      const jumped: DocumentPreviewPin[] = [];
      const pins: DocumentPreviewPin[] = [
        {
          id: 'pin-pdf-p2',
          anchor: {
            kind: 'document_anchor',
            documentKind: 'pdf',
            uri: 'https://example.com/report.pdf',
            location: {
              kind: 'pdf',
              pageNumber: 2,
              shape: { kind: 'rect', x: 0.2, y: 0.3, width: 0.4, height: 0.15 },
            },
          },
          noteText: 'Check chart totals',
        },
      ];

      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'pdf',
          uri: 'https://example.com/report.pdf',
          title: 'Annual Report',
          adapter: createMockPdfAdapter(),
        },
        pins,
        onReplyDirect: (e) => direct.push(e),
        onJumpToPin: (p) => jumped.push(p),
      });
      document.body.appendChild(preview.element);
      await flushMicrotasks();

      expect(preview.getCurrentPage()).toBe(1);
      expect(preview.element.querySelector('[data-mock-page="1"]')).not.toBeNull();
      expect(preview.element.querySelectorAll('.as-doc-pdf-marker')).toHaveLength(0);

      // Select text run on page 1 and emit
      const textRun = preview.element.querySelector('.as-doc-pdf-text-run') as HTMLButtonElement;
      expect(textRun).not.toBeNull();
      textRun.click();
      (preview.element.querySelector('.as-doc-composer-actions .as-button-primary') as HTMLButtonElement).click();

      expect(direct).toHaveLength(1);
      expect(direct[0]?.anchor.location).toEqual({
        kind: 'pdf',
        pageNumber: 1,
        textSpan: { startOffset: 0, endOffset: 24 },
      });
      expect(direct[0]?.anchor.quote).toBe('Summary line on page 1');
      expect(validateReferenceAnchorV1(direct[0]?.anchor).ok).toBe(true);

      // Navigate to page 2 -> marker overlay renders
      const nextBtn = preview.element.querySelector('[aria-label="Next page"]') as HTMLButtonElement;
      nextBtn.click();
      await flushMicrotasks();

      expect(preview.getCurrentPage()).toBe(2);
      expect(preview.element.querySelector('[data-mock-page="2"]')).not.toBeNull();
      const marker = preview.element.querySelector('.as-doc-pdf-marker-rect') as HTMLButtonElement;
      expect(marker).not.toBeNull();
      expect(marker.style.left).toBe('20%');
      expect(marker.style.top).toBe('30%');

      // Drag a normalized rect region on stage
      const stage = preview.element.querySelector('.as-doc-pdf-stage') as HTMLElement;
      Object.defineProperty(stage, 'getBoundingClientRect', {
        value: () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000 }),
      });

      const pointerDown = new Event('pointerdown', { bubbles: true }) as PointerEvent;
      Object.defineProperties(pointerDown, {
        button: { value: 0 },
        clientX: { value: 100 },
        clientY: { value: 200 },
      });
      const pointerUp = new Event('pointerup', { bubbles: true }) as PointerEvent;
      Object.defineProperties(pointerUp, {
        button: { value: 0 },
        clientX: { value: 450 },
        clientY: { value: 500 },
      });

      stage.dispatchEvent(pointerDown);
      stage.dispatchEvent(pointerUp);

      const sel = preview.getSelection();
      expect(sel?.location).toEqual({
        kind: 'pdf',
        pageNumber: 2,
        shape: { kind: 'rect', x: 0.1, y: 0.2, width: 0.35, height: 0.3 },
      });
      expect(validateReferenceAnchorV1(sel).ok).toBe(true);

      // Navigate back to page 1, then click pin in margin -> jumps back to page 2
      (preview.element.querySelector('[aria-label="Previous page"]') as HTMLButtonElement).click();
      await flushMicrotasks();
      expect(preview.getCurrentPage()).toBe(1);

      (preview.element.querySelector('[data-as-pin-id="pin-pdf-p2"]') as HTMLButtonElement).click();
      await flushMicrotasks();
      expect(preview.getCurrentPage()).toBe(2);
      expect(jumped).toHaveLength(1);

      preview.destroy();
    });
  });

  describe('Word (.docx) preview', () => {
    const structuredDoc: DocxStructuredDocument = {
      sections: [
        {
          id: 'intro',
          title: 'Introduction',
          blocks: [
            { kind: 'paragraph', text: 'Welcome to the specification.' },
            { kind: 'paragraph', text: 'All requirements are binding.', style: 'quote' },
            {
              kind: 'table',
              headers: ['Role', 'Access'],
              rows: [['Admin', 'Read/Write'], ['Viewer', 'Read-only']],
            },
          ],
        },
      ],
    };

    it('renders structured sections, paragraphs, and tables with pinning & jump-to-location', () => {
      const tray: DocumentPreviewEmission[] = [];
      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'docx',
          uri: 'https://example.com/policy.docx',
          title: 'Policy',
          document: structuredDoc,
        },
        onAddToTray: (e) => tray.push(e),
      });
      document.body.appendChild(preview.element);

      const paragraphs = preview.element.querySelectorAll('.as-doc-docx-paragraph');
      expect(paragraphs).toHaveLength(2);
      expect(preview.element.querySelectorAll('table.as-doc-docx-table td')).toHaveLength(4);

      (paragraphs[1] as HTMLElement).click();
      const trayBtn = Array.from(preview.element.querySelectorAll('.as-doc-composer-actions button')).find(
        (b) => b.textContent === 'Add to tray',
      ) as HTMLButtonElement;
      trayBtn.click();

      expect(tray).toHaveLength(1);
      expect(tray[0]?.anchor.documentKind).toBe('docx');
      expect(tray[0]?.anchor.location).toEqual({
        kind: 'docx',
        sectionId: 'intro',
        paragraphIndex: 1,
      });
      expect(validateReferenceAnchorV1(tray[0]?.anchor).ok).toBe(true);

      expect(preview.jumpToLocation({ kind: 'docx', sectionId: 'intro', paragraphIndex: 0 })).toBe(true);
      expect(paragraphs[0]?.getAttribute('data-as-doc-highlighted')).toBe('true');

      preview.destroy();
    });

    it('supports async DocxDocumentSourceAdapter extraction', async () => {
      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'docx',
          uri: 'https://example.com/async.docx',
          adapter: {
            extract: async () => structuredDoc,
          },
        },
      });
      document.body.appendChild(preview.element);
      await flushMicrotasks();

      expect(preview.element.querySelectorAll('.as-doc-docx-paragraph')).toHaveLength(2);
      preview.destroy();
    });
  });

  describe('Security & contract validation', () => {
    it.each([
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'https:/relative-host-bypass',
      'file:///etc/passwd',
    ])('blocks unsafe URI %s and emits diagnostic', (unsafeUri) => {
      const diagnostics: DocumentPreviewDiagnostic[] = [];
      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: unsafeUri,
          content: '# Should not render',
        },
        onDiagnostic: (d) => diagnostics.push(d),
      });
      document.body.appendChild(preview.element);

      expect(preview.element.getAttribute('data-as-doc-error')).toBe('unsafe_url');
      expect(preview.element.querySelector('.as-doc-md-block')).toBeNull();
      expect(preview.element.querySelector('.as-doc-uri')?.hasAttribute('href')).toBe(false);
      expect(diagnostics.some((d) => d.code === 'unsafe_url')).toBe(true);

      preview.destroy();
    });

    it('neutralizes XSS payloads in Markdown and Word content without executing or creating script elements', () => {
      const mdPreview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/xss.md',
          content: 'Click [evil](javascript:alert(1)) or <img src=x onerror=alert(1)> <script>alert(2)</script>',
        },
      });
      expect(mdPreview.element.querySelector('script')).toBeNull();
      expect(mdPreview.element.querySelector('img')).toBeNull();
      expect(mdPreview.element.querySelector('a.as-link[href^="javascript:"]')).toBeNull();
      mdPreview.destroy();

      const docxPreview = createDocumentPreview({
        document,
        source: {
          kind: 'docx',
          uri: 'https://example.com/xss.docx',
          document: {
            sections: [
              {
                id: 'sec',
                blocks: [{ kind: 'paragraph', text: '<script>alert(1)</script>\u202Etxt' }],
              },
            ],
          },
        },
      });
      expect(docxPreview.element.querySelector('script')).toBeNull();
      expect(docxPreview.element.querySelector('.as-doc-docx-paragraph')?.textContent).toContain('<script>');
      docxPreview.destroy();
    });

    it('rejects invalid pins and non-document_anchor pins via validateReferenceAnchorV1', () => {
      const diagnostics: DocumentPreviewDiagnostic[] = [];
      const badAnchor = {
        kind: 'document_anchor',
        documentKind: 'pdf',
        uri: 'javascript:alert(1)',
        location: { kind: 'pdf', pageNumber: 1 },
      } as unknown as DocumentAnchorV1;

      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/doc.md',
          content: '# Valid doc',
        },
        pins: [{ id: 'bad', anchor: badAnchor }],
        onDiagnostic: (d) => diagnostics.push(d),
      });

      expect(preview.element.querySelectorAll('.as-doc-pin-card')).toHaveLength(0);
      expect(diagnostics.some((d) => d.code === 'invalid_anchor')).toBe(true);
      preview.destroy();
    });

    it('B1: handles huge pin line ranges without enumerating lines into a Set', () => {
      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/huge-range.md',
          content: '# Title\n\nParagraph text.',
        },
        pins: [
          {
            id: 'pin-huge',
            anchor: {
              kind: 'document_anchor',
              documentKind: 'markdown',
              uri: 'https://example.com/huge-range.md',
              location: { kind: 'markdown', startLine: 1, endLine: 2e7 },
            },
            noteText: 'Covers whole doc',
          },
        ],
      });
      document.body.appendChild(preview.element);

      const blocks = preview.element.querySelectorAll('.as-doc-md-block');
      expect(blocks).toHaveLength(2);
      expect(blocks[0]?.getAttribute('data-as-doc-pinned')).toBe('true');
      expect(blocks[1]?.getAttribute('data-as-doc-pinned')).toBe('true');
      preview.destroy();
    });

    it('B2: invalidates pending async DOCX loads when switching to Markdown, inline DOCX, or unsafe URI', async () => {
      let resolveStale!: (doc: DocxStructuredDocument) => void;
      const stalePromise = new Promise<DocxStructuredDocument>((resolve) => {
        resolveStale = resolve;
      });
      const staleDoc: DocxStructuredDocument = {
        sections: [
          {
            id: 'secret',
            blocks: [{ kind: 'paragraph', text: 'STALE_SECRET_CONTENT' }],
          },
        ],
      };

      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'docx',
          uri: 'https://example.com/pending.docx',
          adapter: { extract: () => stalePromise },
        },
      });
      document.body.appendChild(preview.element);

      // Switch to Markdown before async DOCX resolves
      preview.update({
        source: {
          kind: 'markdown',
          uri: 'https://example.com/new.md',
          content: '# Fresh Markdown',
        },
      });
      resolveStale(staleDoc);
      await flushMicrotasks();

      expect(preview.element.textContent).not.toContain('STALE_SECRET_CONTENT');
      expect(preview.element.textContent).toContain('Fresh Markdown');

      // Switch to a valid inline DOCX, then switch to an unsafe URI DOCX and update pins
      preview.update({
        source: {
          kind: 'docx',
          uri: 'https://example.com/inline.docx',
          document: staleDoc,
        },
      });
      expect(preview.element.textContent).toContain('STALE_SECRET_CONTENT');

      preview.update({
        source: {
          kind: 'docx',
          uri: 'javascript:alert(1)',
          document: staleDoc,
        },
      });
      preview.update({
        pins: [
          {
            id: 'p-unsafe',
            anchor: {
              kind: 'document_anchor',
              documentKind: 'docx',
              uri: 'https://example.com/inline.docx',
              location: { kind: 'docx', sectionId: 'secret', paragraphIndex: 0 },
            },
          },
        ],
      });
      expect(preview.element.getAttribute('data-as-doc-error')).toBe('unsafe_url');
      expect(preview.element.textContent).not.toContain('STALE_SECRET_CONTENT');

      preview.destroy();
    });

    it('B3: immediately re-renders Markdown when markdownOptions or onOpenLink changes', () => {
      const firstHandler = vi.fn();
      const secondHandler = vi.fn();
      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/opts.md',
          content: '![Logo](https://cdn.example.com/logo.png)\n\n[Docs](https://example.com/docs)',
        },
        markdownOptions: {
          imagePolicy: { allowedImageOrigins: ['https://cdn.example.com'] },
        },
        onOpenLink: firstHandler,
      });
      document.body.appendChild(preview.element);

      expect(preview.element.querySelectorAll('img')).toHaveLength(1);
      const linkBefore = preview.element.querySelector('a.as-link') as HTMLAnchorElement;
      linkBefore.click();
      expect(firstHandler).toHaveBeenCalledTimes(1);

      // Revoke imagePolicy and swap onOpenLink
      preview.update({
        markdownOptions: { imagePolicy: { allowedImageOrigins: [] } },
        onOpenLink: secondHandler,
      });
      expect(preview.element.querySelectorAll('img')).toHaveLength(0);

      const linkAfter = preview.element.querySelector('a.as-link') as HTMLAnchorElement;
      linkAfter.click();
      expect(firstHandler).toHaveBeenCalledTimes(1);
      expect(secondHandler).toHaveBeenCalledTimes(1);

      preview.destroy();
    });

    it('N1-N6: preserves link Enter key, filters cross-doc pins, catches sync adapter throw, guards invalid inputs, and reveals bidi controls', async () => {
      const diagnostics: DocumentPreviewDiagnostic[] = [];
      const preview = createDocumentPreview({
        document,
        source: {
          kind: 'markdown',
          uri: 'https://example.com/current.md',
          title: 'Title\u202Etxt',
          content: 'Visit [Docs](https://example.com/docs)',
        },
        pins: [
          null as unknown as DocumentPreviewPin,
          {
            id: 'other-doc',
            anchor: {
              kind: 'document_anchor',
              documentKind: 'markdown',
              uri: 'https://example.com/other.md',
              location: { kind: 'markdown', startLine: 1, endLine: 1 },
            },
            noteText: 'Wrong doc\u202E',
          },
          {
            id: 'same-doc',
            anchor: {
              kind: 'document_anchor',
              documentKind: 'markdown',
              uri: 'https://example.com/current.md',
              location: { kind: 'markdown', startLine: 1, endLine: 1 },
            },
            noteText: 'Bidi\u202Enote',
          },
        ],
        onDiagnostic: (d) => diagnostics.push(d),
      });
      document.body.appendChild(preview.element);

      // N6: bidi controls revealed in title and pin note
      expect(preview.element.querySelector('.as-doc-title')?.textContent).not.toContain('\u202E');
      expect(preview.element.querySelector('.as-doc-pin-note')?.textContent).not.toContain('\u202E');

      // N2: only same-doc pin renders
      expect(preview.element.querySelectorAll('.as-doc-pin-card')).toHaveLength(1);
      expect(preview.element.querySelector('.as-doc-pin-card')?.getAttribute('data-as-pin-id')).toBe('same-doc');

      // N1: Enter on link does not select the block
      const link = preview.element.querySelector('a.as-link') as HTMLAnchorElement;
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(preview.getSelection()).toBeNull();

      // N5: jumpToLocation validates input
      expect(
        preview.jumpToLocation({ kind: 'pdf', pageNumber: -1 } as unknown as DocumentAnchorV1['location']),
      ).toBe(false);
      expect(diagnostics.some((d) => d.code === 'invalid_anchor')).toBe(true);

      // N3: sync throw from docx adapter.extract() emits adapter_error
      preview.update({
        source: {
          kind: 'docx',
          uri: 'https://example.com/throw.docx',
          adapter: {
            extract() {
              throw new Error('sync boom');
            },
          },
        },
      });
      expect(diagnostics.some((d) => d.code === 'adapter_error' && d.detail.includes('sync boom'))).toBe(true);
      expect(preview.element.querySelector('.as-doc-error')).not.toBeNull();

      // N4: goToPage ignores NaN/non-finite
      await preview.goToPage(Number.NaN);

      preview.destroy();
    });

    it('cancels a PDF region drag if the page changes before pointerup (mo-lwaicn N2)', async () => {
      const preview = createDocumentPreview({
        source: {
          kind: 'pdf',
          uri: 'https://example.com/drag.pdf',
          title: 'Drag PDF',
          adapter: {
            pageCount: 2,
            renderPage: (pageNumber) => ({
              width: 800,
              height: 1000,
              textContent: `Page ${pageNumber}`,
            }),
          },
        },
      });
      document.body.appendChild(preview.element);
      await Promise.resolve();

      const stage = preview.element.querySelector('.as-doc-pdf-stage') as HTMLElement;
      stage.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 800, height: 1000, right: 800, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

      stage.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 80, clientY: 100, bubbles: true }));
      await preview.goToPage(2);
      stage.dispatchEvent(new PointerEvent('pointerup', { button: 0, clientX: 400, clientY: 500, bubbles: true }));

      expect(preview.getSelection()).toBeNull();
      preview.destroy();
    });

    it('maps DOCX text selection offsets back to raw text when bidi controls are revealed (mo-lwaicn N3)', () => {
      const rawText = `Hello \u200Fworld`;
      const preview = createDocumentPreview({
        source: {
          kind: 'docx',
          uri: 'https://example.com/bidi.docx',
          title: 'Bidi Doc',
          document: {
            sections: [
              {
                id: 'sec-1',
                blocks: [{ kind: 'paragraph', text: rawText }],
              },
            ],
          },
        },
      });
      document.body.appendChild(preview.element);

      const p = preview.element.querySelector('.as-doc-docx-paragraph') as HTMLElement;
      expect(p.textContent).toBe('Hello [U+200F]world');

      const textNode = p.firstChild as Text;
      const range = document.createRange();
      range.setStart(textNode, 'Hello [U+200F]'.length);
      range.setEnd(textNode, 'Hello [U+200F]world'.length);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);

      p.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const anchor = preview.getSelection();
      expect(anchor?.location).toEqual({
        kind: 'docx',
        sectionId: 'sec-1',
        paragraphIndex: 0,
        startOffset: 7,
        endOffset: 12,
      });
      expect(anchor?.quote).toBe('world');

      sel?.removeAllRanges();
      preview.destroy();
    });

    it('uses DOM selection range so selecting text matching a bidi marker substring maps accurately in DOCX and PDF fallback (mo-lwaicn B3)', async () => {
      const rawText = 'Price \u200F200';
      // 1. DOCX paragraph
      const docxPreview = createDocumentPreview({
        source: {
          kind: 'docx',
          uri: 'https://example.com/price.docx',
          title: 'Price Doc',
          document: {
            sections: [
              {
                id: 'sec-price',
                blocks: [{ kind: 'paragraph', text: rawText }],
              },
            ],
          },
        },
      });
      document.body.appendChild(docxPreview.element);
      const p = docxPreview.element.querySelector('.as-doc-docx-paragraph') as HTMLElement;
      expect(p.textContent).toBe('Price [U+200F]200');
      const docxTextNode = p.firstChild as Text;
      const docxRange = document.createRange();
      docxRange.setStart(docxTextNode, 'Price [U+200F]'.length);
      docxRange.setEnd(docxTextNode, 'Price [U+200F]200'.length);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(docxRange);
      p.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const docxAnchor = docxPreview.getSelection();
      expect(docxAnchor?.location).toEqual({
        kind: 'docx',
        sectionId: 'sec-price',
        paragraphIndex: 0,
        startOffset: 7,
        endOffset: 10,
      });
      expect(docxAnchor?.quote).toBe('200');
      sel?.removeAllRanges();
      docxPreview.destroy();

      // 2. PDF fallback text
      const pdfPreview = createDocumentPreview({
        source: {
          kind: 'pdf',
          uri: 'https://example.com/price.pdf',
          title: 'Price PDF',
          adapter: {
            pageCount: 1,
            renderPage: () => ({
              width: 800,
              height: 1000,
              textContent: rawText,
            }),
          },
        },
      });
      document.body.appendChild(pdfPreview.element);
      await Promise.resolve();
      const fallback = pdfPreview.element.querySelector('.as-doc-pdf-text-fallback') as HTMLElement;
      expect(fallback.textContent).toBe('Price [U+200F]200');
      const pdfTextNode = fallback.firstChild as Text;
      const pdfRange = document.createRange();
      pdfRange.setStart(pdfTextNode, 'Price [U+200F]'.length);
      pdfRange.setEnd(pdfTextNode, 'Price [U+200F]200'.length);
      sel?.removeAllRanges();
      sel?.addRange(pdfRange);
      fallback.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      const pdfAnchor = pdfPreview.getSelection();
      expect(pdfAnchor?.location).toEqual({
        kind: 'pdf',
        pageNumber: 1,
        textSpan: { startOffset: 7, endOffset: 10 },
      });
      expect(pdfAnchor?.quote).toBe('200');
      sel?.removeAllRanges();
      pdfPreview.destroy();
    });

    it('blocks PDF region drag while page navigation is in flight (mo-lwaicn)', async () => {
      let resolvePage2!: (page: { width: number; height: number; textContent: string }) => void;
      const preview = createDocumentPreview({
        source: {
          kind: 'pdf',
          uri: 'https://example.com/nav-drag.pdf',
          title: 'Nav Drag PDF',
          adapter: {
            pageCount: 2,
            renderPage: (pageNumber) => {
              if (pageNumber === 1) {
                return { width: 800, height: 1000, textContent: 'Page 1' };
              }
              return new Promise((resolve) => {
                resolvePage2 = resolve;
              });
            },
          },
        },
      });
      document.body.appendChild(preview.element);
      await Promise.resolve();

      const stage = preview.element.querySelector('.as-doc-pdf-stage') as HTMLElement;
      stage.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 800, height: 1000, right: 800, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

      // Start navigation to page 2 without resolving yet.
      const navPromise = preview.goToPage(2);
      stage.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 80, clientY: 100, bubbles: true }));
      stage.dispatchEvent(new PointerEvent('pointerup', { button: 0, clientX: 400, clientY: 500, bubbles: true }));
      expect(preview.getSelection()).toBeNull();

      resolvePage2({ width: 800, height: 1000, textContent: 'Page 2' });
      await navPromise;
      preview.destroy();
    });
  });

  describe('React DocumentPreview adapter', () => {
    it('mounts once, updates pins in place, routes callbacks via stable proxies, and cleans up', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);

      const firstCallback = vi.fn();
      const secondCallback = vi.fn();
      const source = {
        kind: 'markdown' as const,
        uri: 'https://example.com/react.md',
        title: 'React Doc',
        content: '# Hello\n\nBody text.',
      };

      act(() => {
        root.render(
          createElement(DocumentPreview, {
            source,
            pins: [],
            onReplyDirect: firstCallback,
          }),
        );
      });

      const mountedEl = host.querySelector('.as-doc-preview');
      expect(mountedEl).not.toBeNull();

      // Re-render with new callback & pin: must keep same root element (mount once)
      const pin: DocumentPreviewPin = {
        id: 'p1',
        anchor: {
          kind: 'document_anchor',
          documentKind: 'markdown',
          uri: 'https://example.com/react.md',
          location: { kind: 'markdown', headingId: 'hello', startLine: 1, endLine: 1 },
        },
        noteText: 'Updated pin',
      };

      act(() => {
        root.render(
          createElement(DocumentPreview, {
            source,
            pins: [pin],
            onReplyDirect: secondCallback,
          }),
        );
      });

      expect(host.querySelector('.as-doc-preview')).toBe(mountedEl);
      expect(host.querySelectorAll('.as-doc-pin-card')).toHaveLength(1);

      const block = host.querySelector('[data-as-md-heading-id="hello"]') as HTMLElement;
      block.click();
      (host.querySelector('.as-doc-composer-actions .as-button-primary') as HTMLButtonElement).click();

      expect(firstCallback).not.toHaveBeenCalled();
      expect(secondCallback).toHaveBeenCalledTimes(1);

      act(() => {
        root.unmount();
      });
      expect(host.querySelector('.as-doc-preview')).toBeNull();
    });
  });

  describe('Security & parity hardening (mo-lwaicn)', () => {
    it('clears PDF text layer during async page load and binds clicks to the rendered page', async () => {
      let resolvePage2!: (value: PdfRenderedPage) => void;
      const adapter: PdfPageRendererAdapter = {
        pageCount: 2,
        renderPage(pageNumber) {
          if (pageNumber === 1) {
            return {
              width: 800,
              height: 1000,
              textRuns: [{ text: 'Page one text\u202E', x: 0.1, y: 0.1, width: 0.5, height: 0.05 }],
            };
          }
          return new Promise<PdfRenderedPage>((resolve) => {
            resolvePage2 = resolve;
          });
        },
      };

      const preview = createDocumentPreview({
        source: {
          kind: 'pdf',
          uri: 'https://example.com/spec.pdf',
          adapter,
          initialPage: Number.NaN,
        },
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(preview.getCurrentPage()).toBe(1);
      const textRun = preview.element.querySelector('.as-doc-pdf-text-run') as HTMLButtonElement;
      expect(textRun.textContent).toContain('[U+202E]');

      // Start navigating to page 2; text layer must be cleared immediately while loading.
      const navPromise = preview.goToPage(2);
      expect(preview.element.querySelectorAll('.as-doc-pdf-text-run')).toHaveLength(0);

      // Clicking stale button reference from page 1 must still report page 1.
      textRun.click();
      expect(preview.getSelection()?.location).toEqual({
        kind: 'pdf',
        pageNumber: 1,
        textSpan: { startOffset: 0, endOffset: 'Page one text\u202E'.length },
      });

      resolvePage2({
        width: 800,
        height: 1000,
        textRuns: [{ text: 'Page two text', x: 0.1, y: 0.1, width: 0.5, height: 0.05 }],
      });
      await navPromise;
      expect(preview.element.querySelectorAll('.as-doc-pdf-text-run')).toHaveLength(1);
      preview.destroy();
    });

    it('reveals bidi controls in DOCX body text and matches non-canonical pin URIs', () => {
      const preview = createDocumentPreview({
        source: {
          kind: 'docx',
          uri: 'https://example.com',
          document: {
            sections: [
              {
                id: 'sec-1',
                title: 'Title\u202E',
                blocks: [
                  { kind: 'heading', level: 2, text: 'Heading\u202D' },
                  { kind: 'paragraph', text: 'Body\u2066text' },
                  {
                    kind: 'table',
                    caption: 'Cap\u202E',
                    headers: ['Col\u202E'],
                    rows: [['Cell\u202E']],
                  },
                ],
              },
            ],
          },
        },
        pins: [
          {
            id: 'pin-upper',
            anchor: {
              kind: 'document_anchor',
              documentKind: 'docx',
              uri: 'https://EXAMPLE.com',
              location: { kind: 'docx', sectionId: 'sec-1', paragraphIndex: 0 },
            },
            noteText: 'Matched normalized URI',
          },
        ],
      });

      expect(preview.element.textContent).toContain('Title[U+202E]');
      expect(preview.element.textContent).toContain('Heading[U+202D]');
      expect(preview.element.textContent).toContain('Body[U+2066]text');
      expect(preview.element.textContent).toContain('Cap[U+202E]');
      expect(preview.element.textContent).toContain('Col[U+202E]');
      expect(preview.element.textContent).toContain('Cell[U+202E]');
      expect(preview.element.querySelectorAll('.as-doc-pin-card')).toHaveLength(1);
      preview.destroy();
    });
  });
});
