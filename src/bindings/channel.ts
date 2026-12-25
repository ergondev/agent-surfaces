// Zero-dependency MessageChannel / postMessage / WebSocket binding for SurfaceDataBindingV1.
// Uses a distinct requestId per mutate call so retried actionIds never collide.
// Never reconnects on its own: emits `{ type: 'lost' }` and resolves pending mutations as `unknown`.
import type {
  SurfaceDataBindingV1,
  SurfaceFrameV1,
  SurfaceMutationResultV1,
  SurfaceMutationV1,
  SurfaceSourceRefV1,
  SurfaceSubscribeOptionsV1,
} from '../contracts/binding.v1.js';
import { isValidFrame, normalizeMutationOutcome } from '../runtime/core.js';

const DEFAULT_MUTATE_TIMEOUT_MS = 30_000;
const MAX_MUTATE_TIMEOUT_MS = 300_000;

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
  /** Timeout in milliseconds for `mutate` calls. Default: 30_000. When exceeded, resolves with `outcome: 'unknown'`. */
  readonly mutateTimeoutMs?: number;
}

export interface ChannelBinding extends SurfaceDataBindingV1 {
  /** Detaches listeners and terminates all active subscriptions/mutations with `lost`/`unknown`. */
  dispose(): void;
}

export interface FromMessagePortOptions {
  /** Required when adapting a Window-like target: exact expected `event.origin`. */
  readonly allowedOrigin?: string;
  /** Required when adapting a Window-like target: exact expected `event.source`. */
  readonly expectedSource?: unknown;
}

interface MessageEventLike {
  readonly data: unknown;
  readonly origin?: string;
  readonly source?: unknown;
}

interface MessagePortLike {
  postMessage(message: unknown, targetOrigin?: string): void;
  addEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  removeEventListener(type: 'close', listener: () => void): void;
  start?(): void;
}

function isWindowLike(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const obj = target as Record<string, unknown>;
  if (typeof globalThis !== 'undefined' && target === globalThis) return true;
  if ('window' in obj && obj['window'] === target) return true;
  if ('location' in obj && 'frames' in obj) return true;
  // MessagePort has `close()` and `start()`; a bare EventTarget without `close` may be a window mock.
  if (typeof obj['close'] !== 'function' && typeof obj['start'] !== 'function' && 'dispatchEvent' in obj) {
    return true;
  }
  return false;
}

function generateId(prefix: string): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `${prefix}-${cryptoObj.randomUUID()}`;
  }
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex}`;
}

function notifyObserver(observer: (frame: SurfaceFrameV1) => void, frame: SurfaceFrameV1): void {
  try {
    observer(frame);
  } catch {
    // Never allow a throwing observer to disrupt other observers or pending mutations.
  }
}

/**
 * Adapts a DOM `MessagePort`-like object (`postMessage` + `addEventListener('message', ...)`)
 * into a `ChannelPort`. Rejects `Window`-like targets unless both `allowedOrigin` and
 * `expectedSource` are supplied and verified on every message event.
 */
export function fromMessagePort(
  port: {
    postMessage(message: unknown, ...args: unknown[]): void;
    addEventListener(type: string, listener: (event: MessageEventLike) => void): void;
    removeEventListener(type: string, listener: (event: MessageEventLike) => void): void;
    start?(): void;
  },
  options: FromMessagePortOptions = {},
): ChannelPort {
  const windowTarget = isWindowLike(port);
  const { allowedOrigin, expectedSource } = options;

  if (windowTarget && (!allowedOrigin || expectedSource === undefined)) {
    throw new Error(
      'fromMessagePort refuses Window-like targets without explicit allowedOrigin and expectedSource options',
    );
  }

  if (typeof port.start === 'function') {
    port.start();
  }

  const p = port as MessagePortLike;
  return {
    send(message: ChannelClientMessage): void {
      if (windowTarget && allowedOrigin) {
        p.postMessage(message, allowedOrigin);
      } else {
        port.postMessage(message);
      }
    },
    onMessage(handler: (message: ChannelServerMessage) => void): () => void {
      const listener = (event: MessageEventLike): void => {
        if (allowedOrigin !== undefined && event.origin !== allowedOrigin) {
          return;
        }
        if (expectedSource !== undefined && event.source !== expectedSource) {
          return;
        }
        if (typeof event.data === 'object' && event.data !== null) {
          handler(event.data as ChannelServerMessage);
        }
      };
      p.addEventListener('message', listener);
      return () => p.removeEventListener('message', listener);
    },
    onClose(handler: () => void): () => void {
      const listener = (): void => handler();
      p.addEventListener('close', listener);
      return () => p.removeEventListener('close', listener);
    },
  };
}

export function createChannelBinding(options: ChannelBindingOptions): ChannelBinding {
  const { port } = options;
  const mutateTimeoutMs = options.mutateTimeoutMs ?? DEFAULT_MUTATE_TIMEOUT_MS;
  let disposed = false;
  let portClosed = false;

  const subs = new Map<string, (frame: SurfaceFrameV1) => void>();
  const pendingMutations = new Map<
    string,
    { resolve: (result: SurfaceMutationResultV1) => void; timer?: ReturnType<typeof setTimeout> }
  >();

  const failAll = (): void => {
    const activeSubs = Array.from(subs.values());
    subs.clear();
    for (const observer of activeSubs) {
      notifyObserver(observer, { type: 'lost' });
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
    if (disposed || portClosed || typeof message !== 'object' || message === null) return;
    if (message.kind === 'frame') {
      const observer = subs.get(message.subId);
      if (!observer) return;
      if (!isValidFrame(message.frame)) {
        subs.delete(message.subId);
        notifyObserver(observer, {
          type: 'error',
          error: {
            code: 'INVALID_FRAME',
            message: 'Received malformed frame over channel',
            retryable: false,
          },
          fatal: true,
        });
        return;
      }
      if (
        message.frame.type === 'lost' ||
        message.frame.type === 'complete' ||
        (message.frame.type === 'error' && message.frame.fatal)
      ) {
        subs.delete(message.subId);
      }
      notifyObserver(observer, message.frame);
      return;
    }
    if (message.kind === 'result') {
      const entry = pendingMutations.get(message.requestId);
      if (!entry) return;
      pendingMutations.delete(message.requestId);
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      const raw = message.result as unknown as Record<string, unknown> | null | undefined;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        entry.resolve({
          ok: false,
          outcome: 'unknown',
          error: {
            code: 'INVALID_RESPONSE',
            message: 'Channel mutation result was not an object',
            retryable: true,
          },
        });
        return;
      }
      const rawOutcome = raw['outcome'];
      const outcome = normalizeMutationOutcome(rawOutcome);
      if (rawOutcome !== outcome) {
        entry.resolve({
          ok: false,
          outcome: 'unknown',
          error: {
            code: 'INVALID_RESPONSE',
            message: 'Channel mutation result had missing or invalid outcome',
            retryable: true,
          },
        });
        return;
      }
      entry.resolve(raw as unknown as SurfaceMutationResultV1);
    }
  });

  const offClose = port.onClose
    ? port.onClose(() => {
        portClosed = true;
        failAll();
      })
    : undefined;

  return {
    subscribe(
      ref: SurfaceSourceRefV1,
      observer: (frame: SurfaceFrameV1) => void,
      subOptions?: SurfaceSubscribeOptionsV1,
    ): { close(): void } {
      if (disposed || portClosed) {
        queueMicrotask(() => notifyObserver(observer, { type: 'lost' }));
        return { close(): void {} };
      }

      const subId = generateId('sub');
      subs.set(subId, observer);

      try {
        const message: ChannelClientMessage =
          subOptions !== undefined
            ? { kind: 'subscribe', subId, ref, options: subOptions }
            : { kind: 'subscribe', subId, ref };
        port.send(message);
      } catch {
        subs.delete(subId);
        queueMicrotask(() => notifyObserver(observer, { type: 'lost' }));
        return { close(): void {} };
      }

      return {
        close(): void {
          if (!subs.delete(subId)) return;
          if (!disposed && !portClosed) {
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
      if (disposed || portClosed) {
        return Promise.resolve({
          ok: false,
          outcome: 'unknown',
          error: {
            code: 'CHANNEL_CLOSED',
            message: portClosed ? 'Channel port is closed' : 'Channel is disposed',
            retryable: true,
          },
          actionId: mutation.actionId,
        });
      }

      const requestId = generateId('req');
      return new Promise<SurfaceMutationResultV1>((resolve) => {
        const entry: {
          resolve: (result: SurfaceMutationResultV1) => void;
          timer?: ReturnType<typeof setTimeout>;
        } = { resolve };

        if (mutateTimeoutMs > 0) {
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
          }, Math.min(mutateTimeoutMs, MAX_MUTATE_TIMEOUT_MS));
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
      if (disposed || portClosed) return;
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
