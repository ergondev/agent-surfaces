import { createElement, useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import {
  createReplyTray,
  type ReplyTrayController,
  type ReplyTrayOptions,
  type ReplyTrayOptionsUpdate,
} from '../web/reply-tray.js';

export interface ReplyTrayProps extends Omit<ReplyTrayOptions, 'document'> {
  readonly className?: string;
  /** Optional ref to access the underlying imperative `ReplyTrayController`. */
  readonly controllerRef?: { current: ReplyTrayController | null };
}

type ReplyTrayCallbacks = Pick<
  ReplyTrayOptionsUpdate,
  'onDispatch' | 'onFocusAnchor' | 'onChange' | 'onError' | 'idFactory' | 'timeFactory'
>;

/** A server has no layout, and React warns when a layout effect runs there. */
const useCommitEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

/** Stable callback proxies that always invoke the latest committed React props. */
function createReplyTrayCallbackProxies(callbacks: { readonly current: ReplyTrayCallbacks }) {
  return {
    onDispatch: (envelope) => callbacks.current.onDispatch?.(envelope),
    onFocusAnchor: (anchor, itemId) => callbacks.current.onFocusAnchor?.(anchor, itemId),
    onChange: (state) => callbacks.current.onChange?.(state),
    onError: (message) => callbacks.current.onError?.(message),
    idFactory: (prefix) => callbacks.current.idFactory?.(prefix) ?? '',
    timeFactory: () => callbacks.current.timeFactory?.() ?? new Date().toISOString(),
  } satisfies ReplyTrayCallbacks;
}

/**
 * Thin React adapter over the zero-dependency `@ergondev/agent-surfaces/web` reply tray.
 * Mounts once and patches in place across re-renders with stable callback proxies.
 */
export function ReplyTray(props: ReplyTrayProps): ReactElement {
  const {
    author,
    initialItems,
    initialSummary,
    ariaLabel,
    enterAction,
    className,
    controllerRef,
    onDispatch,
    onFocusAnchor,
    onChange,
    onError,
    idFactory,
    timeFactory,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef<ReplyTrayController | null>(null);
  const callbacksRef = useRef<ReplyTrayCallbacks>({});
  const proxiesRef = useRef<ReturnType<typeof createReplyTrayCallbackProxies> | null>(null);
  const initialRef = useRef({ initialItems, initialSummary });

  useCommitEffect(() => {
    callbacksRef.current = {
      onDispatch,
      onFocusAnchor,
      onChange,
      onError,
      idFactory,
      timeFactory,
    };
  });

  const hasOnDispatch = onDispatch !== undefined;
  const hasOnFocusAnchor = onFocusAnchor !== undefined;
  const hasOnChange = onChange !== undefined;
  const hasOnError = onError !== undefined;
  const hasIdFactory = idFactory !== undefined;
  const hasTimeFactory = timeFactory !== undefined;

  useCommitEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    proxiesRef.current ??= createReplyTrayCallbackProxies(callbacksRef);
    const proxies = proxiesRef.current;

    if (!mountedRef.current) {
      const init = initialRef.current;
      const trayOptions: ReplyTrayOptions = {
        author,
        document: container.ownerDocument,
        ...(init.initialItems !== undefined ? { initialItems: init.initialItems } : {}),
        ...(init.initialSummary !== undefined ? { initialSummary: init.initialSummary } : {}),
        ...(ariaLabel !== undefined ? { ariaLabel } : {}),
        ...(enterAction !== undefined ? { enterAction } : {}),
        ...(hasOnDispatch ? { onDispatch: proxies.onDispatch } : {}),
        ...(hasOnFocusAnchor ? { onFocusAnchor: proxies.onFocusAnchor } : {}),
        ...(hasOnChange ? { onChange: proxies.onChange } : {}),
        ...(hasOnError ? { onError: proxies.onError } : {}),
        ...(hasIdFactory ? { idFactory: proxies.idFactory } : {}),
        ...(hasTimeFactory ? { timeFactory: proxies.timeFactory } : {}),
      };
      const controller = createReplyTray(trayOptions);
      container.appendChild(controller.element);
      mountedRef.current = controller;
      return;
    }

    mountedRef.current.setOptions({
      author,
      ariaLabel,
      enterAction,
      onDispatch: hasOnDispatch ? proxies.onDispatch : undefined,
      onFocusAnchor: hasOnFocusAnchor ? proxies.onFocusAnchor : undefined,
      onChange: hasOnChange ? proxies.onChange : undefined,
      onError: hasOnError ? proxies.onError : undefined,
      idFactory: hasIdFactory ? proxies.idFactory : undefined,
      timeFactory: hasTimeFactory ? proxies.timeFactory : undefined,
    });
  }, [
    author,
    ariaLabel,
    enterAction,
    hasOnDispatch,
    hasOnFocusAnchor,
    hasOnChange,
    hasOnError,
    hasIdFactory,
    hasTimeFactory,
  ]);

  useCommitEffect(() => {
    if (!controllerRef) {
      return;
    }
    controllerRef.current = mountedRef.current;
    return () => {
      controllerRef.current = null;
    };
  }, [controllerRef]);

  useEffect(
    () => () => {
      mountedRef.current?.destroy();
      mountedRef.current = null;
    },
    [],
  );

  return createElement('div', {
    ref: containerRef,
    className,
    'data-as-reply-tray-react-host': 'true',
  });
}

export type {
  CaptureSelectionOptions,
  ReplyTrayController,
  ReplyTrayEnterAction,
  ReplyTrayOptions,
  ReplyTrayOptionsUpdate,
  ReplyTrayState,
} from '../web/reply-tray.js';
