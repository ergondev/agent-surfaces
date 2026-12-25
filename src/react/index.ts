import { createElement, useEffect, useRef, type ReactElement } from 'react';
import type { Resolved } from '../runtime/surface.js';
import {
  createSurfaceRenderer,
  type SurfaceWebRenderer,
  type WebRendererOptions,
} from '../web/renderer.js';

export interface SurfaceRendererProps extends Omit<WebRendererOptions, 'document'> {
  readonly tree: Resolved | null;
  readonly complete?: boolean;
  readonly className?: string;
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
    onEvent,
    onAction,
    onOpenLink,
    onCopy,
    onDiagnostic,
    actionIdFactory,
    timeFactory,
    device,
    theme,
    motion,
    transparency,
    actionSwapCooldownMs,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<SurfaceWebRenderer | null>(null);
  const callbacksRef = useRef({
    onEvent,
    onAction,
    onOpenLink,
    onCopy,
    onDiagnostic,
    actionIdFactory,
    timeFactory,
  });

  callbacksRef.current = {
    onEvent,
    onAction,
    onOpenLink,
    onCopy,
    onDiagnostic,
    actionIdFactory,
    timeFactory,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const renderer = createSurfaceRenderer({
      surfaceId,
      ...(page ? { page } : {}),
      ...(imagePolicy ? { imagePolicy } : {}),
      ...(device ? { device } : {}),
      ...(theme ? { theme } : {}),
      ...(motion ? { motion } : {}),
      ...(transparency ? { transparency } : {}),
      ...(actionSwapCooldownMs !== undefined ? { actionSwapCooldownMs } : {}),
      onEvent: (dispatch) => callbacksRef.current.onEvent?.(dispatch),
      onAction: (mutation) => callbacksRef.current.onAction?.(mutation),
      onOpenLink: (href, key) => callbacksRef.current.onOpenLink?.(href, key),
      onCopy: (text, key) => callbacksRef.current.onCopy?.(text, key),
      onDiagnostic: (diag) => callbacksRef.current.onDiagnostic?.(diag),
      ...(callbacksRef.current.actionIdFactory
        ? { actionIdFactory: () => callbacksRef.current.actionIdFactory!() }
        : {}),
      ...(callbacksRef.current.timeFactory
        ? { timeFactory: () => callbacksRef.current.timeFactory!() }
        : {}),
    });

    rendererRef.current = renderer;
    container.appendChild(renderer.element);
    renderer.render(tree, {
      ...(page ? { page } : {}),
      ...(complete !== undefined ? { complete } : {}),
    });

    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [surfaceId]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) {
      return;
    }
    renderer.setOptions({
      surfaceId,
      ...(imagePolicy ? { imagePolicy } : {}),
      ...(device ? { device } : {}),
      ...(theme ? { theme } : {}),
      ...(motion ? { motion } : {}),
      ...(transparency ? { transparency } : {}),
      ...(actionSwapCooldownMs !== undefined ? { actionSwapCooldownMs } : {}),
    });
    renderer.update(tree, {
      ...(page ? { page } : {}),
      ...(complete !== undefined ? { complete } : {}),
    });
  }, [
    tree,
    page,
    complete,
    surfaceId,
    imagePolicy,
    device,
    theme,
    motion,
    transparency,
    actionSwapCooldownMs,
  ]);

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
