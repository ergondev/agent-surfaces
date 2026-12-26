import { createElement, useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import {
  createDocumentPreview,
  type DocumentPreviewController,
  type DocumentPreviewOptions,
} from '../web/document-preview.js';

export interface DocumentPreviewProps extends Omit<DocumentPreviewOptions, 'document'> {
  readonly className?: string;
}

type DocumentPreviewCallbacks = Pick<
  DocumentPreviewOptions,
  'onReplyDirect' | 'onAddToTray' | 'onJumpToPin' | 'onOpenLink' | 'onDiagnostic'
>;

const useCommitEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

function createCallbackProxies(callbacks: { readonly current: DocumentPreviewCallbacks }) {
  return {
    onReplyDirect: (emission) => callbacks.current.onReplyDirect?.(emission),
    onAddToTray: (emission) => callbacks.current.onAddToTray?.(emission),
    onJumpToPin: (pin) => callbacks.current.onJumpToPin?.(pin),
    onOpenLink: (href) => callbacks.current.onOpenLink?.(href),
    onDiagnostic: (diagnostic) => callbacks.current.onDiagnostic?.(diagnostic),
  } satisfies DocumentPreviewCallbacks;
}

/**
 * Thin React adapter over the zero-dependency `@ergondev/agent-surfaces/web` document preview
 * surface. Mounts once and updates in place with stable callback proxies.
 */
export function DocumentPreview(props: DocumentPreviewProps): ReactElement {
  const {
    source,
    pins,
    markdownOptions,
    onReplyDirect,
    onAddToTray,
    onJumpToPin,
    onOpenLink,
    onDiagnostic,
    className,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<DocumentPreviewController | null>(null);
  const callbacksRef = useRef<DocumentPreviewCallbacks>({});
  const proxiesRef = useRef<ReturnType<typeof createCallbackProxies> | null>(null);

  useCommitEffect(() => {
    callbacksRef.current = {
      onReplyDirect,
      onAddToTray,
      onJumpToPin,
      onOpenLink,
      onDiagnostic,
    };
  });

  const hasOnReplyDirect = onReplyDirect !== undefined;
  const hasOnAddToTray = onAddToTray !== undefined;
  const hasOnJumpToPin = onJumpToPin !== undefined;
  const hasOnOpenLink = onOpenLink !== undefined;
  const hasOnDiagnostic = onDiagnostic !== undefined;

  useCommitEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    proxiesRef.current ??= createCallbackProxies(callbacksRef);
    const proxies = proxiesRef.current;

    const boundCallbacks: DocumentPreviewCallbacks = {
      onReplyDirect: hasOnReplyDirect ? proxies.onReplyDirect : undefined,
      onAddToTray: hasOnAddToTray ? proxies.onAddToTray : undefined,
      onJumpToPin: hasOnJumpToPin ? proxies.onJumpToPin : undefined,
      onOpenLink: hasOnOpenLink ? proxies.onOpenLink : undefined,
      onDiagnostic: hasOnDiagnostic ? proxies.onDiagnostic : undefined,
    };

    if (!controllerRef.current) {
      const controller = createDocumentPreview({
        document: container.ownerDocument,
        source,
        pins,
        markdownOptions,
        ...boundCallbacks,
      });
      container.appendChild(controller.element);
      controllerRef.current = controller;
      return;
    }

    controllerRef.current.update({
      source,
      pins,
      markdownOptions,
      ...boundCallbacks,
    });
  }, [
    source,
    pins,
    markdownOptions,
    hasOnReplyDirect,
    hasOnAddToTray,
    hasOnJumpToPin,
    hasOnOpenLink,
    hasOnDiagnostic,
  ]);

  useEffect(
    () => () => {
      controllerRef.current?.destroy();
      controllerRef.current = null;
    },
    [],
  );

  return createElement('div', {
    ref: containerRef,
    className,
    'data-as-react-document-preview': 'true',
  });
}

export type {
  DocumentPreviewController,
  DocumentPreviewDiagnostic,
  DocumentPreviewEmission,
  DocumentPreviewKind,
  DocumentPreviewOptions,
  DocumentPreviewPin,
  DocumentPreviewSource,
  DocxBlock,
  DocxDocumentSource,
  DocxDocumentSourceAdapter,
  DocxHeadingBlock,
  DocxParagraphBlock,
  DocxSection,
  DocxStructuredDocument,
  DocxTableBlock,
  MarkdownDocumentSource,
  PdfDocumentSource,
  PdfPageRendererAdapter,
  PdfRenderedPage,
  PdfTextRun,
} from '../web/document-preview.js';
