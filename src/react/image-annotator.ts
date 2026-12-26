import { createElement, useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import {
  createImageAnnotator,
  type ImageAnnotatorController,
  type ImageAnnotatorOptions,
  type ImageAnnotatorOptionsUpdate,
} from '../web/image-annotator.js';

export interface ImageAnnotatorProps extends Omit<ImageAnnotatorOptions, 'document'> {
  readonly className?: string;
}

type ImageAnnotatorCallbacks = Pick<
  ImageAnnotatorOptionsUpdate,
  | 'onAddToTray'
  | 'onReplyDirect'
  | 'onSelectAnnotation'
  | 'onDeleteAnnotation'
  | 'onToolChange'
  | 'onDiagnostic'
  | 'idFactory'
>;

/** A server has no layout, and React warns when a layout effect runs there. */
const useCommitEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

function createCallbackProxies(callbacks: { readonly current: ImageAnnotatorCallbacks }) {
  return {
    onAddToTray: (submission) => callbacks.current.onAddToTray?.(submission),
    onReplyDirect: (submission) => callbacks.current.onReplyDirect?.(submission),
    onSelectAnnotation: (id, entry) => callbacks.current.onSelectAnnotation?.(id, entry),
    onDeleteAnnotation: (id, entry) => callbacks.current.onDeleteAnnotation?.(id, entry),
    onToolChange: (tool) => callbacks.current.onToolChange?.(tool),
    onDiagnostic: (diagnostic) => callbacks.current.onDiagnostic?.(diagnostic),
    idFactory: () => callbacks.current.idFactory?.() ?? '',
  } satisfies ImageAnnotatorCallbacks;
}

/**
 * Thin React adapter over the zero-dependency DOM image region annotator.
 * Mounts once and patches options in place using stable callback proxies.
 */
export function ImageAnnotator(props: ImageAnnotatorProps): ReactElement {
  const {
    className,
    mediaId,
    uri,
    alt,
    imagePolicy,
    objectFit,
    tool,
    readOnly,
    annotations,
    selectedAnnotationId,
    transform,
    defaultLabel,
    notePlaceholder,
    onAddToTray,
    onReplyDirect,
    onSelectAnnotation,
    onDeleteAnnotation,
    onToolChange,
    onDiagnostic,
    idFactory,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<ImageAnnotatorController | null>(null);
  const callbacksRef = useRef<ImageAnnotatorCallbacks>({});
  const proxiesRef = useRef<ReturnType<typeof createCallbackProxies> | null>(null);

  useCommitEffect(() => {
    callbacksRef.current = {
      onAddToTray,
      onReplyDirect,
      onSelectAnnotation,
      onDeleteAnnotation,
      onToolChange,
      onDiagnostic,
      idFactory,
    };
  });

  const hasOnAddToTray = onAddToTray !== undefined;
  const hasOnReplyDirect = onReplyDirect !== undefined;
  const hasOnSelectAnnotation = onSelectAnnotation !== undefined;
  const hasOnDeleteAnnotation = onDeleteAnnotation !== undefined;
  const hasOnToolChange = onToolChange !== undefined;
  const hasOnDiagnostic = onDiagnostic !== undefined;
  const hasIdFactory = idFactory !== undefined;

  useCommitEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    proxiesRef.current ??= createCallbackProxies(callbacksRef);
    const proxies = proxiesRef.current;

    const optionsPatch: ImageAnnotatorOptionsUpdate = {
      mediaId,
      uri,
      alt,
      imagePolicy,
      objectFit,
      tool,
      readOnly,
      annotations,
      selectedAnnotationId,
      transform,
      defaultLabel,
      notePlaceholder,
      onAddToTray: hasOnAddToTray ? proxies.onAddToTray : undefined,
      onReplyDirect: hasOnReplyDirect ? proxies.onReplyDirect : undefined,
      onSelectAnnotation: hasOnSelectAnnotation ? proxies.onSelectAnnotation : undefined,
      onDeleteAnnotation: hasOnDeleteAnnotation ? proxies.onDeleteAnnotation : undefined,
      onToolChange: hasOnToolChange ? proxies.onToolChange : undefined,
      onDiagnostic: hasOnDiagnostic ? proxies.onDiagnostic : undefined,
      idFactory: hasIdFactory ? proxies.idFactory : undefined,
    };

    if (!controllerRef.current) {
      const controller = createImageAnnotator({
        ...optionsPatch,
        document: container.ownerDocument,
      });
      container.appendChild(controller.element);
      controllerRef.current = controller;
      return;
    }

    controllerRef.current.update(optionsPatch);
  }, [
    mediaId,
    uri,
    alt,
    imagePolicy,
    objectFit,
    tool,
    readOnly,
    annotations,
    selectedAnnotationId,
    transform,
    defaultLabel,
    notePlaceholder,
    hasOnAddToTray,
    hasOnReplyDirect,
    hasOnSelectAnnotation,
    hasOnDeleteAnnotation,
    hasOnToolChange,
    hasOnDiagnostic,
    hasIdFactory,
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
    'data-as-react-annotator-host': 'true',
  });
}

export type {
  ImageAnnotationEntry,
  ImageAnnotatorController,
  ImageAnnotatorCrop,
  ImageAnnotatorDiagnostic,
  ImageAnnotatorMediaPolicy,
  ImageAnnotatorOptions,
  ImageAnnotatorOptionsUpdate,
  ImageAnnotatorTransform,
  ImageRegionSubmission,
} from '../web/image-annotator.js';
