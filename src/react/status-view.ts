import { createElement, useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import type { StatusViewSpecV1 } from '../contracts/status-view.v1.js';
import {
  createStatusViewRenderer,
  type StatusViewActionEvent,
  type StatusViewController,
  type StatusViewRendererOptions,
} from '../web/status-view.js';

export interface StatusViewProps extends Omit<StatusViewRendererOptions, 'document'> {
  readonly spec: StatusViewSpecV1 | null;
  readonly className?: string;
}

const useCommitEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

export function StatusView(props: StatusViewProps): ReactElement {
  const {
    spec,
    className,
    theme,
    scheme,
    allowedImageOrigins,
    resolveImageUrl,
    onAction,
    onOpenLink,
    onOpenThread,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<StatusViewController | null>(null);
  const callbacksRef = useRef<{
    onAction?: ((event: StatusViewActionEvent) => void) | undefined;
    onOpenLink?: StatusViewRendererOptions['onOpenLink'] | undefined;
    onOpenThread?: StatusViewRendererOptions['onOpenThread'] | undefined;
  }>({});

  useCommitEffect(() => {
    callbacksRef.current = { onAction, onOpenLink, onOpenThread };
  });

  const hasOnAction = onAction !== undefined;
  const hasOnOpenLink = onOpenLink !== undefined;
  const hasOnOpenThread = onOpenThread !== undefined;

  useCommitEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const opts: StatusViewRendererOptions = {
      document: container.ownerDocument,
      ...(theme !== undefined ? { theme } : {}),
      ...(scheme !== undefined ? { scheme } : {}),
      ...(allowedImageOrigins !== undefined ? { allowedImageOrigins } : {}),
      ...(resolveImageUrl !== undefined ? { resolveImageUrl } : {}),
      ...(hasOnAction ? { onAction: (event) => callbacksRef.current.onAction?.(event) } : {}),
      ...(hasOnOpenLink
        ? { onOpenLink: (href, ctx) => callbacksRef.current.onOpenLink?.(href, ctx) }
        : {}),
      ...(hasOnOpenThread
        ? { onOpenThread: (link, ctx) => callbacksRef.current.onOpenThread?.(link, ctx) }
        : {}),
    };

    if (!controllerRef.current) {
      const controller = createStatusViewRenderer(opts);
      container.appendChild(controller.element);
      controllerRef.current = controller;
      controller.update(spec);
    } else {
      controllerRef.current.update(spec, opts);
    }
  }, [
    spec,
    theme,
    scheme,
    allowedImageOrigins,
    resolveImageUrl,
    hasOnAction,
    hasOnOpenLink,
    hasOnOpenThread,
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
    'data-as-react-status-view': 'true',
  });
}

export type {
  StatusViewActionEvent,
  StatusViewController,
  StatusViewRendererOptions,
} from '../web/status-view.js';
