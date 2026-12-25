// Zero-dependency MessageChannel / postMessage / WebSocket binding for SurfaceDataBindingV1.
// Uses a distinct requestId per mutate call (T3) so retried actionIds never collide.
// Never reconnects on its own: emits `{ type: 'lost' }` and resolves pending mutations as `unknown`.
import type {
  SurfaceDataBindingV1,
  SurfaceFrameV1,
  SurfaceMutationResultV1,
  SurfaceMutationV1,
  SurfaceSourceRefV1,
  SurfaceSubscribeOptionsV1,
} from '../contracts/binding.v1.js';

/** Wire messages sent from the client binding to the channel peer. */
export type ChannelClientMessage =
  | {
      readonly kind: 'subscribe';
      readonly subId: string;
      readonly ref: SurfaceSourceRefV1;
      readonly options?: SurfaceSubscribeOptionsV1;
    }
  | { readonly kind: 'unsubscribe'; readonly subId: string }
  | {
      readonly kind: 'mutate';
      readonly requestId: string;
      readonly mutation: SurfaceMutationV1;
      readonly on?: SurfaceSourceRefV1;
    }
  | { readonly kind: 'signal'; readonly ref: SurfaceSourceRefV1; readonly value: unknown };

/** Wire messages received from the channel peer. */
export type ChannelServerMessage =
  | { readonly kind: 'frame'; readonly subId: string; readonly frame: SurfaceFrameV1 }
  | {
      readonly kind: 'result';
      readonly requestId: string;
      readonly result: SurfaceMutationResultV1;
    };

/** Minimal bidirectional port interface matching MessagePort, Worker, WebSocket wrappers, or test doubles. */
export interface ChannelPort {
  send(message: ChannelClientMessage): void;
  onMessage(handler: (message: ChannelServerMessage) => void): () => void;
  onClose?(handler: () => void): () => void;
}

export interface ChannelBindingOptions {
  /** Bidirectional channel transport. */
  readonly port: ChannelPort;
  /** Optional timeout in milliseconds for `mutate` calls. When exceeded, resolves with `outcome: 'unknown'`. */
  readonly mutateTimeoutMs?: number;
}

export interface ChannelBinding extends SurfaceDataBindingV1 {
  /** Detaches listeners and terminates all active subscriptions/mutations with `lost`/`unknown`. */
  dispose(): void;
}

/**
 * Adapts a DOM `MessagePort`-like object (`postMessage` + `addEventListener('message', ...)`)
 * into a `ChannelPort`.
 */
export function fromMessagePort(port: {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  start?(): void;
}): ChannelPort {
  if (typeof port.start === 'function') {
    port.start();
  }
  return {
    send(message: ChannelClientMessage): void {
      port.postMessage(message);
    },
    onMessage(handler: (message: ChannelServerMessage) => void): () => void {
      const listener = (event: { data: unknown }): void => {
        if (typeof event.data === 'object' && event.data !== null) {
          handler(event.data as ChannelServerMessage);
        }
      };
      port.addEventListener('message', listener);
      return () => port.removeEventListener('message', listener);
    },
  };
}

export function createChannelBinding(options: ChannelBindingOptions): ChannelBinding {
  const { port, mutateTimeoutMs } = options;
  let nextSubId = 1;
  let nextReqId = 1;
  let disposed = false;

  const subs = new Map<string, (frame: SurfaceFrameV1) => void>();
  const pendingMutations = new Map<
    string,
    { resolve: (result: SurfaceMutationResultV1) => void; timer?: ReturnType<typeof setTimeout> }
  >();

  const failAll = (): void => {
    const activeSubs = Array.from(subs.values());
    subs.clear();
    for (const observer of activeSubs) {
      observer({ type: 'lost' });
    }

    const activeMutations = Array.from(pendingMutations.values());
    pendingMutations.clear();
    for (const entry of activeMutations) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.resolve({
        ok: false,
        outcome: 'unknown',
        error: {
          code: 'CHANNEL_CLOSED',
          message: 'Channel closed before mutation reply arrived',
          retryable: true,
        },
      });
    }
  };

  const offMessage = port.onMessage((message) => {
    if (disposed || typeof message !== 'object' || message === null) return;
    if (message.kind === 'frame') {
      const observer = subs.get(message.subId);
      if (!observer) return;
      if (
        message.frame.type === 'lost' ||
        message.frame.type === 'complete' ||
        (message.frame.type === 'error' && message.frame.fatal)
      ) {
        subs.delete(message.subId);
      }
      observer(message.frame);
      return;
    }
    if (message.kind === 'result') {
      const entry = pendingMutations.get(message.requestId);
      if (!entry) return;
      pendingMutations.delete(message.requestId);
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.resolve(message.result);
    }
  });

  const offClose = port.onClose ? port.onClose(() => failAll()) : undefined;

  return {
    subscribe(
      ref: SurfaceSourceRefV1,
      observer: (frame: SurfaceFrameV1) => void,
      subOptions?: SurfaceSubscribeOptionsV1,
    ): { close(): void } {
      if (disposed) {
        queueMicrotask(() => observer({ type: 'lost' }));
        return { close(): void {} };
      }

      const subId = `sub-${nextSubId++}`;
      subs.set(subId, observer);

      try {
        const message: ChannelClientMessage =
          subOptions !== undefined
            ? { kind: 'subscribe', subId, ref, options: subOptions }
            : { kind: 'subscribe', subId, ref };
        port.send(message);
      } catch {
        subs.delete(subId);
        queueMicrotask(() => observer({ type: 'lost' }));
        return { close(): void {} };
      }

      return {
        close(): void {
          if (!subs.delete(subId)) return;
          if (!disposed) {
            try {
              port.send({ kind: 'unsubscribe', subId });
            } catch {
              // Ignore send failures during close.
            }
          }
        },
      };
    },

    mutate(
      mutation: SurfaceMutationV1,
      on?: SurfaceSourceRefV1,
    ): Promise<SurfaceMutationResultV1> {
      if (disposed) {
        return Promise.resolve({
          ok: false,
          outcome: 'unknown',
          error: {
            code: 'CHANNEL_CLOSED',
            message: 'Channel is disposed',
            retryable: true,
          },
          actionId: mutation.actionId,
        });
      }

      const requestId = `req-${nextReqId++}`;
      return new Promise<SurfaceMutationResultV1>((resolve) => {
        const entry: {
          resolve: (result: SurfaceMutationResultV1) => void;
          timer?: ReturnType<typeof setTimeout>;
        } = { resolve };

        if (mutateTimeoutMs !== undefined && mutateTimeoutMs > 0) {
          entry.timer = setTimeout(() => {
            if (!pendingMutations.delete(requestId)) return;
            resolve({
              ok: false,
              outcome: 'unknown',
              error: {
                code: 'TIMEOUT',
                message: 'Channel mutation timed out',
                retryable: true,
              },
              actionId: mutation.actionId,
            });
          }, mutateTimeoutMs);
        }

        pendingMutations.set(requestId, entry);

        try {
          const message: ChannelClientMessage =
            on !== undefined
              ? { kind: 'mutate', requestId, mutation, on }
              : { kind: 'mutate', requestId, mutation };
          port.send(message);
        } catch {
          pendingMutations.delete(requestId);
          if (entry.timer !== undefined) clearTimeout(entry.timer);
          resolve({
            ok: false,
            outcome: 'unknown',
            error: {
              code: 'SEND_FAILED',
              message: 'Failed to send mutation over channel',
              retryable: true,
            },
            actionId: mutation.actionId,
          });
        }
      });
    },

    signal(ref: SurfaceSourceRefV1, value: unknown): void {
      if (disposed) return;
      try {
        port.send({ kind: 'signal', ref, value });
      } catch {
        // Signals are best-effort; loss is harmless.
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      offMessage();
      if (offClose) offClose();
      failAll();
    },
  };
}
