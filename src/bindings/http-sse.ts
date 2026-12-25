// Zero-dependency HTTP + Server-Sent Events (SSE) binding for SurfaceDataBindingV1.
// Uses only standard Fetch, ReadableStream, TextDecoder, and AbortController.
// Never reconnects on its own: emits `{ type: 'lost' }` and lets the core schedule retries.
import type {
  SurfaceDataBindingV1,
  SurfaceFrameV1,
  SurfaceMutationResultV1,
  SurfaceMutationV1,
  SurfaceSourceRefV1,
  SurfaceSubscribeOptionsV1,
} from '../contracts/binding.v1.js';
import type { SurfaceDispatchErrorV1 } from '../core/contracts.js';
import { isValidFrame, isValidMutationResult } from '../runtime/core.js';

class SseEventTooLargeError extends Error {
  constructor(maxEventBytes: number) {
    super(`SSE event exceeded maximum size of ${maxEventBytes} bytes`);
    this.name = 'SseEventTooLargeError';
  }
}

const textEncoder = new TextEncoder();
function utf8ByteLength(s: string): number {
  return textEncoder.encode(s).byteLength;
}

export const DEFAULT_MUTATE_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_EVENT_BYTES = 1_048_576; // 1 MiB
export const MAX_RETRY_AFTER_MS = 300_000; // 5 min (avoids 32-bit setTimeout overflow)

export interface HttpSseBindingOptions {
  /** Base URL for subscribe/mutate/signal endpoints (e.g. `https://api.example.com/surfaces`). */
  readonly baseUrl: string;
  /** Optional custom `fetch` implementation (defaults to `globalThis.fetch`). */
  readonly fetch?: typeof fetch;
  /** Optional static or dynamic request headers (e.g. authorization tokens). */
  readonly headers?:
    | Readonly<Record<string, string>>
    | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>);
  /** Endpoint path for subscribe requests. Default: `/subscribe`. */
  readonly subscribePath?: string;
  /** Endpoint path for mutate requests. Default: `/mutate`. */
  readonly mutatePath?: string;
  /** Endpoint path for signal requests. Default: `/signal`. */
  readonly signalPath?: string;
  /** Timeout in milliseconds for `mutate` calls (including `headers()`). Default: 30_000. */
  readonly mutateTimeoutMs?: number;
  /** Maximum buffered size in bytes for a single SSE event. Default: 1_048_576 (1 MiB). */
  readonly maxEventBytes?: number;
  /** Fetch redirect mode. Default: `'error'` to prevent leaking auth headers or mutation bodies. */
  readonly redirect?: RequestRedirect;
}

export interface ParseSseStreamOptions {
  /** Maximum buffered size in bytes for a single SSE event. Default: 1_048_576 (1 MiB). */
  readonly maxEventBytes?: number;
}

function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const rel = path.startsWith('/') ? path : `/${path}`;
  return `${base}${rel}`;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function clampRetryAfterMs(ms: number): number {
  if (Number.isNaN(ms) || ms < 0) return 0;
  if (!Number.isFinite(ms)) return MAX_RETRY_AFTER_MS;
  return Math.min(MAX_RETRY_AFTER_MS, Math.round(ms));
}

function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return clampRetryAfterMs(seconds * 1000);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return clampRetryAfterMs(Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

function makeError(code: string, message: string, retryable?: boolean): SurfaceDispatchErrorV1 {
  return retryable === undefined ? { code, message } : { code, message, retryable };
}

function makeAbortError(): Error {
  const err = new Error('Operation timed out');
  err.name = 'AbortError';
  return err;
}

async function resolveHeaders(
  headersOption: HttpSseBindingOptions['headers'],
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  if (!headersOption) return {};
  if (typeof headersOption !== 'function') {
    return { ...headersOption };
  }
  if (!signal) {
    return { ...(await headersOption()) };
  }
  if (signal.aborted) {
    throw makeAbortError();
  }
  return new Promise<Record<string, string>>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve()
      .then(() => headersOption())
      .then(
        (resolved) => {
          signal.removeEventListener('abort', onAbort);
          resolve({ ...resolved });
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
  });
}

async function readErrorBody(response: Response): Promise<SurfaceDispatchErrorV1> {
  const fallback = makeError(
    `HTTP_${response.status}`,
    response.statusText || `HTTP ${response.status}`,
    isRetryableStatus(response.status),
  );
  try {
    const body = (await response.json()) as unknown;
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      const obj = body as Record<string, unknown>;
      const nested =
        typeof obj['error'] === 'object' && obj['error'] !== null && !Array.isArray(obj['error'])
          ? (obj['error'] as Record<string, unknown>)
          : obj;
      if (typeof nested['code'] === 'string' && typeof nested['message'] === 'string') {
        const result: {
          code: string;
          message: string;
          retryable?: boolean;
          details?: Readonly<Record<string, unknown>>;
        } = {
          code: nested['code'],
          message: nested['message'],
        };
        if (typeof nested['retryable'] === 'boolean') {
          result.retryable = nested['retryable'];
        }
        if (
          typeof nested['details'] === 'object' &&
          nested['details'] !== null &&
          !Array.isArray(nested['details'])
        ) {
          result.details = nested['details'] as Readonly<Record<string, unknown>>;
        }
        return result;
      }
    }
  } catch {
    // Ignore non-JSON error body and use HTTP status fallback.
  }
  return fallback;
}

/**
 * Parses an SSE byte stream into complete `data:` payload strings.
 * - Ignores comment lines (`:`) and handles `\r\n`, `\n`, and `\r` line endings across chunks.
 * - Scans newly appended characters only (O(n) total time).
 * - Enforces `maxEventBytes` per event (default 1 MiB).
 * - Drops incomplete events at EOF so truncated streams trigger `lost` instead of `INVALID_FRAME`.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  options: ParseSseStreamOptions = {},
): AsyncGenerator<string, void, undefined> {
  const maxEventBytes = options.maxEventBytes ?? DEFAULT_MAX_EVENT_BYTES;
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let bufferBytes = 0;
  let pendingCr = false;
  let dataLines: string[] = [];
  let eventBytes = 0;

  const flushEvent = (): string | null => {
    if (dataLines.length === 0) return null;
    const payload = dataLines.join('\n');
    dataLines = [];
    eventBytes = 0;
    return payload;
  };

  const processLine = (line: string): string | null => {
    if (line === '') {
      return flushEvent();
    }
    if (line.startsWith(':')) {
      return null;
    }
    if (line.startsWith('data:')) {
      const raw = line.slice(5);
      const piece = raw.startsWith(' ') ? raw.slice(1) : raw;
      eventBytes += utf8ByteLength(piece) + 1;
      if (eventBytes > maxEventBytes) {
        throw new SseEventTooLargeError(maxEventBytes);
      }
      dataLines.push(piece);
    }
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        // Flush any remaining UTF-8 bytes from the decoder, but do NOT emit an
        // incomplete event that was cut off without a trailing blank line.
        decoder.decode();
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      if (chunk.length === 0) continue;

      let start = 0;
      if (pendingCr) {
        pendingCr = false;
        if (chunk.charCodeAt(0) === 10 /* \n */) {
          start = 1;
        }
      }

      for (let i = start; i < chunk.length; i++) {
        const code = chunk.charCodeAt(i);
        if (code === 10 /* \n */ || code === 13 /* \r */) {
          const line = buffer + chunk.slice(start, i);
          buffer = '';
          bufferBytes = 0;
          const event = processLine(line);
          if (event !== null) yield event;
          if (code === 13 /* \r */) {
            if (i + 1 < chunk.length) {
              if (chunk.charCodeAt(i + 1) === 10 /* \n */) i++;
            } else {
              pendingCr = true;
            }
          }
          start = i + 1;
        }
      }

      if (start < chunk.length) {
        const tail = chunk.slice(start);
        buffer += tail;
        bufferBytes += utf8ByteLength(tail);
        if (bufferBytes + eventBytes > maxEventBytes) {
          throw new SseEventTooLargeError(maxEventBytes);
        }
      }
    }
    // Intentionally drop any unterminated event at EOF (H1).
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore cancellation errors on already-closed or errored streams.
    }
    reader.releaseLock();
  }
}

export function createHttpSseBinding(options: HttpSseBindingOptions): SurfaceDataBindingV1 {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const subscribeUrl = joinUrl(options.baseUrl, options.subscribePath ?? '/subscribe');
  const mutateUrl = joinUrl(options.baseUrl, options.mutatePath ?? '/mutate');
  const signalUrl = joinUrl(options.baseUrl, options.signalPath ?? '/signal');
  const mutateTimeoutMs = options.mutateTimeoutMs ?? DEFAULT_MUTATE_TIMEOUT_MS;
  const maxEventBytes = options.maxEventBytes ?? DEFAULT_MAX_EVENT_BYTES;
  const redirectMode: RequestRedirect = options.redirect ?? 'error';

  return {
    subscribe(
      ref: SurfaceSourceRefV1,
      observer: (frame: SurfaceFrameV1) => void,
      subOptions?: SurfaceSubscribeOptionsV1,
    ): { close(): void } {
      const controller = new AbortController();
      let closed = false;
      let ended = false;

      const emit = (frame: SurfaceFrameV1): void => {
        if (closed || ended) return;
        if (frame.type === 'lost' || frame.type === 'complete' || (frame.type === 'error' && frame.fatal)) {
          ended = true;
        }
        try {
          observer(frame);
        } catch {
          // Observer exceptions must never abort the stream cleanup or leave state unsettled.
        }
      };

      void (async () => {
        try {
          const headers = await resolveHeaders(options.headers, controller.signal);
          if (closed) return;
          const payload: Record<string, unknown> = { ref };
          if (subOptions?.cursor !== undefined) payload['cursor'] = subOptions.cursor;
          if (subOptions?.awaiting !== undefined) payload['awaiting'] = subOptions.awaiting;

          const response = await fetchFn(subscribeUrl, {
            method: 'POST',
            headers: {
              Accept: 'text/event-stream',
              'Content-Type': 'application/json',
              ...headers,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
            redirect: redirectMode,
          });

          if (closed) return;

          if (!response.ok) {
            if (isRetryableStatus(response.status)) {
              const retryAfterMs = parseRetryAfterMs(response);
              emit(retryAfterMs !== undefined ? { type: 'lost', retryAfterMs } : { type: 'lost' });
            } else {
              const error = await readErrorBody(response);
              emit({ type: 'error', error, fatal: true });
            }
            return;
          }

          if (!response.body) {
            emit({ type: 'lost' });
            return;
          }

          for await (const raw of parseSseStream(response.body, { maxEventBytes })) {
            if (closed || ended) return;
            let parsed: unknown;
            try {
              parsed = JSON.parse(raw);
            } catch {
              // Malformed frame repeats on reconnect; treat as fatal.
              emit({
                type: 'error',
                error: makeError('INVALID_FRAME', 'Received malformed JSON in SSE frame', false),
                fatal: true,
              });
              controller.abort();
              return;
            }
            if (!isValidFrame(parsed)) {
              emit({
                type: 'error',
                error: makeError('INVALID_FRAME', 'Received unknown frame shape in SSE stream', false),
                fatal: true,
              });
              controller.abort();
              return;
            }
            const frame: SurfaceFrameV1 =
              parsed.type === 'lost' && parsed.retryAfterMs != null
                ? { type: 'lost', retryAfterMs: clampRetryAfterMs(parsed.retryAfterMs) }
                : parsed;
            emit(frame);
            if (ended) {
              controller.abort();
              return;
            }
          }

          // Stream ended without `complete` -> `lost` per contract.
          if (!closed && !ended) {
            emit({ type: 'lost' });
          }
        } catch (err) {
          if (closed || ended) return;
          if (err instanceof Error && err.name === 'AbortError' && closed) return;
          if (err instanceof SseEventTooLargeError) {
            emit({
              type: 'error',
              error: makeError('EVENT_TOO_LARGE', err.message, false),
              fatal: true,
            });
            controller.abort();
            return;
          }
          emit({ type: 'lost' });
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
      const controller = new AbortController();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;

      const requestPromise = (async (): Promise<SurfaceMutationResultV1> => {
        try {
          const headers = await resolveHeaders(options.headers, controller.signal);
          const body: Record<string, unknown> = { mutation };
          if (on !== undefined) body['on'] = on;

          const response = await fetchFn(mutateUrl, {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...headers,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
            redirect: redirectMode,
          });

          if (!response.ok) {
            // 409 for an in-flight duplicate actionId and retryable HTTP errors become `unknown`.
            if (response.status === 409 || isRetryableStatus(response.status)) {
              const error = await readErrorBody(response);
              return {
                ok: false,
                outcome: 'unknown',
                error,
                actionId: mutation.actionId,
              };
            }
            const error = await readErrorBody(response);
            return {
              ok: false,
              outcome: 'rejected',
              error,
              actionId: mutation.actionId,
            };
          }

          const parsed = (await response.json()) as unknown;
          if (!isValidMutationResult(parsed)) {
            return {
              ok: false,
              outcome: 'unknown',
              error: makeError('INVALID_RESPONSE', 'Mutate response was malformed or had invalid fields', true),
              actionId: mutation.actionId,
            };
          }
          return parsed as unknown as SurfaceMutationResultV1;
        } catch (err) {
          const isTimeout = err instanceof Error && err.name === 'AbortError';
          return {
            ok: false,
            outcome: 'unknown',
            error: makeError(
              isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
              isTimeout ? 'Mutation request timed out' : 'Mutation request failed',
              true,
            ),
            actionId: mutation.actionId,
          };
        }
      })();

      try {
        if (mutateTimeoutMs > 0) {
          const clampedMs = Math.min(mutateTimeoutMs, MAX_RETRY_AFTER_MS);
          const timeoutPromise = new Promise<SurfaceMutationResultV1>((resolve) => {
            timeoutId = setTimeout(() => {
              controller.abort();
              resolve({
                ok: false,
                outcome: 'unknown',
                error: makeError('TIMEOUT', 'Mutation request timed out', true),
                actionId: mutation.actionId,
              });
            }, clampedMs);
          });
          return await Promise.race([requestPromise, timeoutPromise]);
        }
        return await requestPromise;
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }
    },

    signal(ref: SurfaceSourceRefV1, value: unknown): void {
      void (async () => {
        try {
          const headers = await resolveHeaders(options.headers);
          await fetchFn(signalUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...headers,
            },
            body: JSON.stringify({ ref, value }),
            redirect: redirectMode,
          });
        } catch {
          // Signals are best-effort; loss is harmless.
        }
      })();
    },
  };
}

export const createHttpBinding = createHttpSseBinding;
