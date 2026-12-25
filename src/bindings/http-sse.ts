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
  /** Optional timeout in milliseconds for `mutate` calls. When exceeded, resolves with `outcome: 'unknown'`. */
  readonly mutateTimeoutMs?: number;
}

const VALID_FRAME_TYPES = new Set([
  'snapshot',
  'delta',
  'link',
  'lost',
  'complete',
  'error',
]);

function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const rel = path.startsWith('/') ? path : `/${path}`;
  return `${base}${rel}`;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

function makeError(code: string, message: string, retryable?: boolean): SurfaceDispatchErrorV1 {
  return retryable === undefined ? { code, message } : { code, message, retryable };
}

function isFrame(value: unknown): value is SurfaceFrameV1 {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === 'string' &&
    VALID_FRAME_TYPES.has((value as { type: string }).type)
  );
}

async function resolveHeaders(
  headersOption: HttpSseBindingOptions['headers'],
): Promise<Record<string, string>> {
  if (!headersOption) return {};
  const resolved = typeof headersOption === 'function' ? await headersOption() : headersOption;
  return { ...resolved };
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
 * Ignores comment lines (`:`) and handles `\r\n`, `\n`, and `\r` line endings.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let dataLines: string[] = [];

  const flushEvent = (): string | null => {
    if (dataLines.length === 0) return null;
    const payload = dataLines.join('\n');
    dataLines = [];
    return payload;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      while (true) {
        const nlIndex = buffer.search(/\r\n|\r|\n/);
        if (nlIndex < 0) break;
        const line = buffer.slice(0, nlIndex);
        const delim =
          buffer[nlIndex] === '\r' && buffer[nlIndex + 1] === '\n' ? 2 : 1;
        buffer = buffer.slice(nlIndex + delim);

        if (line === '') {
          const event = flushEvent();
          if (event !== null) yield event;
          continue;
        }
        if (line.startsWith(':')) {
          // Keep-alive / comment line.
          continue;
        }
        if (line.startsWith('data:')) {
          const raw = line.slice(5);
          dataLines.push(raw.startsWith(' ') ? raw.slice(1) : raw);
        }
      }
    }

    if (buffer.length > 0) {
      if (buffer.startsWith('data:')) {
        const raw = buffer.slice(5);
        dataLines.push(raw.startsWith(' ') ? raw.slice(1) : raw);
      }
    }
    const tail = flushEvent();
    if (tail !== null) yield tail;
  } finally {
    reader.releaseLock();
  }
}

export function createHttpSseBinding(options: HttpSseBindingOptions): SurfaceDataBindingV1 {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const subscribeUrl = joinUrl(options.baseUrl, options.subscribePath ?? '/subscribe');
  const mutateUrl = joinUrl(options.baseUrl, options.mutatePath ?? '/mutate');
  const signalUrl = joinUrl(options.baseUrl, options.signalPath ?? '/signal');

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
        observer(frame);
      };

      void (async () => {
        try {
          const headers = await resolveHeaders(options.headers);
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

          for await (const raw of parseSseStream(response.body)) {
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
              return;
            }
            if (!isFrame(parsed)) {
              emit({
                type: 'error',
                error: makeError('INVALID_FRAME', 'Received unknown frame shape in SSE stream', false),
                fatal: true,
              });
              return;
            }
            emit(parsed);
            if (ended) return;
          }

          // Stream ended without `complete` -> `lost` per contract.
          if (!closed && !ended) {
            emit({ type: 'lost' });
          }
        } catch (err) {
          if (closed || ended) return;
          if (err instanceof Error && err.name === 'AbortError') return;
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
      if (options.mutateTimeoutMs !== undefined && options.mutateTimeoutMs > 0) {
        timeoutId = setTimeout(() => controller.abort(), options.mutateTimeoutMs);
      }

      try {
        const headers = await resolveHeaders(options.headers);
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
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return {
            ok: false,
            outcome: 'unknown',
            error: makeError('INVALID_RESPONSE', 'Mutate response was not a JSON object', true),
            actionId: mutation.actionId,
          };
        }
        return parsed as SurfaceMutationResultV1;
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
          });
        } catch {
          // Signals are best-effort; loss is harmless.
        }
      })();
    },
  };
}

export const createHttpBinding = createHttpSseBinding;
