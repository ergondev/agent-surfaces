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

  // Stable proxy functions so React re-renders with unchanged callback presence
  // never bump renderer optionsRevision or rebuild Markdown DOM.
  const proxiesRef = useRef<{
    onEvent: NonNullable<WebRendererOptions['onEvent']>;
    onAction: NonNullable<WebRendererOptions['onAction']>;
    onOpenLink: NonNullable<WebRendererOptions['onOpenLink']>;
    onCopy: NonNullable<WebRendererOptions['onCopy']>;
    onDiagnostic: NonNullable<WebRendererOptions['onDiagnostic']>;
    actionIdFactory: NonNullable<WebRendererOptions['actionIdFactory']>;
    timeFactory: NonNullable<WebRendererOptions['timeFactory']>;
  } | null>(null);
  if (!proxiesRef.current) {
    proxiesRef.current = {
      onEvent: (dispatch) => callbacksRef.current.onEvent?.(dispatch),
      onAction: (mutation) => callbacksRef.current.onAction?.(mutation),
      onOpenLink: (href: string, key: string) => callbacksRef.current.onOpenLink?.(href, key),
      onCopy: (text, key) => callbacksRef.current.onCopy?.(text, key),
      onDiagnostic: (diag) => callbacksRef.current.onDiagnostic?.(diag),
      actionIdFactory: () => {
        const fn = callbacksRef.current.actionIdFactory;
        return fn ? fn() : '';
      },
      timeFactory: () => {
        const fn = callbacksRef.current.timeFactory;
        return fn ? fn() : new Date().toISOString();
      },
    };
  }
  const proxies = proxiesRef.current;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const renderer = createSurfaceRenderer({
      surfaceId,
      ...(page ? { page } : {}),
      ...(imagePolicy ? { imagePolicy } : {}),
      ...(messages ? { messages } : {}),
      ...(resolveMessage ? { resolveMessage } : {}),
      ...(device ? { device } : {}),
      ...(theme ? { theme } : {}),
      ...(motion ? { motion } : {}),
      ...(transparency ? { transparency } : {}),
      ...(actionSwapCooldownMs !== undefined ? { actionSwapCooldownMs } : {}),
      ...(onEvent ? { onEvent: proxies.onEvent } : {}),
      ...(onAction ? { onAction: proxies.onAction } : {}),
      ...(onOpenLink ? { onOpenLink: proxies.onOpenLink } : {}),
      ...(onCopy ? { onCopy: proxies.onCopy } : {}),
      ...(onDiagnostic ? { onDiagnostic: proxies.onDiagnostic } : {}),
      ...(actionIdFactory ? { actionIdFactory: proxies.actionIdFactory } : {}),
      ...(timeFactory ? { timeFactory: proxies.timeFactory } : {}),
    });

    rendererRef.current = renderer;
    container.appendChild(renderer.element);
    renderer.render(tree, {
      page,
      complete: complete ?? true,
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
      page,
      imagePolicy,
      messages,
      resolveMessage,
      device,
      theme,
      motion,
      transparency,
      actionSwapCooldownMs,
      onOpenLink: onOpenLink ? proxies.onOpenLink : undefined,
      onEvent: onEvent ? proxies.onEvent : undefined,
      onAction: onAction ? proxies.onAction : undefined,
      onCopy: onCopy ? proxies.onCopy : undefined,
      onDiagnostic: onDiagnostic ? proxies.onDiagnostic : undefined,
      actionIdFactory: actionIdFactory ? proxies.actionIdFactory : undefined,
      timeFactory: timeFactory ? proxies.timeFactory : undefined,
    });
    renderer.update(tree, {
      page,
      complete: complete ?? true,
    });
  }, [
    tree,
    page,
    complete,
    surfaceId,
    imagePolicy,
    messages,
    resolveMessage,
    onOpenLink,
    onEvent,
    onAction,
    onCopy,
    onDiagnostic,
    actionIdFactory,
    timeFactory,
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
