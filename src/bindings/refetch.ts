// Zero-dependency Refetch binding for SurfaceDataBindingV1.
// Wraps any plain read/write API (REST, RPC, local query) as a one-shot source:
// each `subscribe` emits one `snapshot` followed by `complete` (H14).
import type {
  SurfaceDataBindingV1,
  SurfaceFrameV1,
  SurfaceMutationResultV1,
  SurfaceMutationV1,
  SurfaceSourceRefV1,
  SurfaceSubscribeOptionsV1,
} from '../contracts/binding.v1.js';
import type { SurfaceDispatchErrorV1 } from '../core/contracts.js';

export interface RefetchSnapshot {
  readonly epoch: string;
  readonly seq: number;
  readonly value: unknown;
  readonly cursor?: string;
}

export interface RefetchBindingOptions {
  /** Performs a single read of `ref`. Should include every write answered before the call opened (H14). */
  readonly read: (
    ref: SurfaceSourceRefV1,
    context: { readonly signal: AbortSignal; readonly options?: SurfaceSubscribeOptionsV1 },
  ) => Promise<RefetchSnapshot>;
  /** Performs a single write. Errors thrown by `write` are mapped to `outcome: 'unknown'`. */
  readonly write: (
    mutation: SurfaceMutationV1,
    on?: SurfaceSourceRefV1,
  ) => Promise<SurfaceMutationResultV1>;
  /** Optional classifier to distinguish fatal read errors (e.g. 401/403/404) from transient failures (`lost`). */
  readonly classifyReadError?: (error: unknown) => {
    readonly fatal: boolean;
    readonly error: SurfaceDispatchErrorV1;
    readonly clear?: boolean;
  } | null;
}

export function createRefetchBinding(options: RefetchBindingOptions): SurfaceDataBindingV1 {
  const { read, write, classifyReadError } = options;

  return {
    subscribe(
      ref: SurfaceSourceRefV1,
      observer: (frame: SurfaceFrameV1) => void,
      subOptions?: SurfaceSubscribeOptionsV1,
    ): { close(): void } {
      const controller = new AbortController();
      let closed = false;

      const notify = (frame: SurfaceFrameV1): void => {
        try {
          observer(frame);
        } catch {
          // Observer exceptions must not break stream cleanup or retry emission.
        }
      };

      void (async () => {
        try {
          const context: {
            readonly signal: AbortSignal;
            readonly options?: SurfaceSubscribeOptionsV1;
          } =
            subOptions !== undefined
              ? { signal: controller.signal, options: subOptions }
              : { signal: controller.signal };
          const snap = await read(ref, context);
          if (closed) return;
          const snapshotFrame: SurfaceFrameV1 =
            snap.cursor !== undefined
              ? {
                  type: 'snapshot',
                  epoch: snap.epoch,
                  seq: snap.seq,
                  value: snap.value,
                  cursor: snap.cursor,
                }
              : {
                  type: 'snapshot',
                  epoch: snap.epoch,
                  seq: snap.seq,
                  value: snap.value,
                };
          notify(snapshotFrame);
          if (closed) return;
          notify({ type: 'complete' });
        } catch (err) {
          if (closed) return;
          if (err instanceof Error && err.name === 'AbortError' && closed) return;
          let classified: ReturnType<NonNullable<RefetchBindingOptions['classifyReadError']>> = null;
          if (classifyReadError) {
            try {
              classified = classifyReadError(err);
            } catch {
              classified = null;
            }
          }
          if (classified) {
            const errorFrame: SurfaceFrameV1 =
              classified.clear !== undefined
                ? {
                    type: 'error',
                    error: classified.error,
                    fatal: classified.fatal,
                    clear: classified.clear,
                  }
                : {
                    type: 'error',
                    error: classified.error,
                    fatal: classified.fatal,
                  };
            notify(errorFrame);
            if (!classified.fatal && !closed) {
              notify({ type: 'lost' });
            }
            return;
          }
          notify({ type: 'lost' });
        }
      })();

      return {
        close(): void {
          if (closed) return;
          closed = true;
          controller.abort();
        },
      };
    },

    async mutate(
      mutation: SurfaceMutationV1,
      on?: SurfaceSourceRefV1,
    ): Promise<SurfaceMutationResultV1> {
      try {
        return await write(mutation, on);
      } catch (err) {
        return {
          ok: false,
          outcome: 'unknown',
          error: {
            code: 'WRITE_ERROR',
            message: err instanceof Error ? err.message : 'Write failed',
            retryable: true,
          },
          actionId: mutation.actionId,
        };
      }
    },
  };
}
