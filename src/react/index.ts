import { createElement, useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import type { Resolved } from '../runtime/surface.js';
import {
  createSurfaceRenderer,
  type SurfaceWebRenderer,
  type WebRendererOptions,
  type WebRendererOptionsUpdate,
} from '../web/renderer.js';

export interface SurfaceRendererProps extends Omit<WebRendererOptions, 'document'> {
  readonly tree: Resolved | null;
  readonly className?: string;
}

type SurfaceCallbacks = Pick<
  WebRendererOptionsUpdate,
  | 'onEvent'
  | 'onAction'
  | 'onOpenLink'
  | 'onCopy'
  | 'onDiagnostic'
  | 'actionIdFactory'
  | 'timeFactory'
>;

interface MountedSurface {
  readonly surfaceId: string;
  readonly renderer: SurfaceWebRenderer;
}

/** A server has no layout, and React warns when a layout effect runs there. */
const useCommitEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

/** Functions that stay the same for the whole life of the component, and call the committed ones. */
function createCallbackProxies(callbacks: { readonly current: SurfaceCallbacks }) {
  return {
    onEvent: (dispatch) => callbacks.current.onEvent?.(dispatch),
    onAction: (mutation) => callbacks.current.onAction?.(mutation),
    onOpenLink: (href, nodeKey) => callbacks.current.onOpenLink?.(href, nodeKey),
    onCopy: (text, nodeKey) => callbacks.current.onCopy?.(text, nodeKey),
    onDiagnostic: (diagnostic) => callbacks.current.onDiagnostic?.(diagnostic),
    actionIdFactory: () => callbacks.current.actionIdFactory?.() ?? '',
    timeFactory: () => callbacks.current.timeFactory?.() ?? new Date().toISOString(),
  } satisfies SurfaceCallbacks;
}

/**
 * Thin React adapter over the zero-dependency `@ergondev/agent-surfaces/web` DOM renderer.
 * Mounts once and patches the keyed DOM tree in place across React re-renders so focus,
 * selection range, scroll position, and typed input text are preserved.
 */
export function SurfaceRenderer(props: SurfaceRendererProps): ReactElement {
  const {
    tree,
    complete,
    className,
    surfaceId,
    page,
    imagePolicy,
    messages,
    resolveMessage,
    onEvent,
    onAction,
    onOpenLink,
    onCopy,
    onDiagnostic,
    actionIdFactory,
    timeFactory,
    device,
    theme,
    scheme,
    motion,
    transparency,
    actionSwapCooldownMs,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef<MountedSurface | null>(null);
  const callbacksRef = useRef<SurfaceCallbacks>({});
  const proxiesRef = useRef<ReturnType<typeof createCallbackProxies> | null>(null);

  // React can render without a commit, for example in a transition that a newer one replaces. So a
  // render changes nothing here. The callbacks and the tree change together in one commit, and a
  // press on the controls that the person sees always goes to the callbacks that belong to them.
  useCommitEffect(() => {
    callbacksRef.current = {
      onEvent,
      onAction,
      onOpenLink,
      onCopy,
      onDiagnostic,
      actionIdFactory,
      timeFactory,
    };
  });

  // A new function for the same callback is no reason to draw again. Only its presence matters.
  const hasOnEvent = onEvent !== undefined;
  const hasOnAction = onAction !== undefined;
  const hasOnOpenLink = onOpenLink !== undefined;
  const hasOnCopy = onCopy !== undefined;
  const hasOnDiagnostic = onDiagnostic !== undefined;
  const hasActionIdFactory = actionIdFactory !== undefined;
  const hasTimeFactory = timeFactory !== undefined;

  useCommitEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    proxiesRef.current ??= createCallbackProxies(callbacksRef);
    const proxies = proxiesRef.current;

    if (mountedRef.current?.surfaceId !== surfaceId) {
      mountedRef.current?.renderer.destroy();
      const renderer = createSurfaceRenderer({ surfaceId, document: container.ownerDocument });
      container.appendChild(renderer.element);
      mountedRef.current = { surfaceId, renderer };
    }
    const { renderer } = mountedRef.current;
    renderer.setOptions({
      page,
      imagePolicy,
      messages,
      resolveMessage,
      device,
      theme,
      scheme,
      motion,
      transparency,
      actionSwapCooldownMs,
      onEvent: hasOnEvent ? proxies.onEvent : undefined,
      onAction: hasOnAction ? proxies.onAction : undefined,
      onOpenLink: hasOnOpenLink ? proxies.onOpenLink : undefined,
      onCopy: hasOnCopy ? proxies.onCopy : undefined,
      onDiagnostic: hasOnDiagnostic ? proxies.onDiagnostic : undefined,
      actionIdFactory: hasActionIdFactory ? proxies.actionIdFactory : undefined,
      timeFactory: hasTimeFactory ? proxies.timeFactory : undefined,
    });
    renderer.update(tree, { page, complete: complete ?? true });
  }, [
    tree,
    page,
    complete,
    surfaceId,
    imagePolicy,
    messages,
    resolveMessage,
    hasOnEvent,
    hasOnAction,
    hasOnOpenLink,
    hasOnCopy,
    hasOnDiagnostic,
    hasActionIdFactory,
    hasTimeFactory,
    device,
    theme,
    scheme,
    motion,
    transparency,
    actionSwapCooldownMs,
  ]);

  // Not a part of the effect above. React also cleans up a layout effect when a `Suspense` boundary
  // only hides the surface, and the text that the person typed must survive that.
  useEffect(
    () => () => {
      mountedRef.current?.renderer.destroy();
      mountedRef.current = null;
    },
    [],
  );

  return createElement('div', {
    ref: containerRef,
    className,
    'data-as-react-host': 'true',
  });
}

export type {
  SurfacePressDispatch,
  SurfaceRenderUpdateOptions,
  SurfaceWebRenderer,
  WebRendererDiagnostic,
  WebRendererOptions,
} from '../web/renderer.js';

export type { SurfaceScheme } from '../tokens/index.js';

export { VideoAnnotator } from './video-annotator.js';
export type {
  VideoAnnotatorProps,
  VideoAnnotationCommitEvent,
  VideoAnnotationDispatchMode,
  VideoAnnotationDraft,
  VideoAnnotationTool,
  VideoAnnotatorController,
  VideoAnnotatorDiagnostic,
  VideoAnnotatorOptions,
  VideoAnnotatorUpdateOptions,
  VideoMediaPolicyOptions,
  VideoVoiceDictationAdapter,
  VideoVoiceDictationChunk,
  VideoVoiceDictationContext,
} from './video-annotator.js';
export { ReplyTray } from './reply-tray.js';
export type {
  CaptureSelectionOptions,
  ReplyTrayController,
  ReplyTrayEnterAction,
  ReplyTrayOptions,
  ReplyTrayOptionsUpdate,
  ReplyTrayProps,
  ReplyTrayState,
} from './reply-tray.js';

export { ImageAnnotator } from './image-annotator.js';
export type {
  ImageAnnotationEntry,
  ImageAnnotatorController,
  ImageAnnotatorCrop,
  ImageAnnotatorDiagnostic,
  ImageAnnotatorMediaPolicy,
  ImageAnnotatorOptions,
  ImageAnnotatorOptionsUpdate,
  ImageAnnotatorProps,
  ImageAnnotatorTransform,
  ImageRegionSubmission,
} from './image-annotator.js';

export { DocumentPreview } from './document-preview.js';
export type { DocumentPreviewProps } from './document-preview.js';

export { StatusView } from './status-view.js';
export type {
  StatusViewActionEvent,
  StatusViewController,
  StatusViewProps,
  StatusViewRendererOptions,
} from './status-view.js';
