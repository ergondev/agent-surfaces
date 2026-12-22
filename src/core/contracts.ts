export const SURFACE_THEME_MODES = ['dark', 'light', 'auto'] as const;

export type SurfaceThemeMode = (typeof SURFACE_THEME_MODES)[number];

export const SURFACE_DISPATCH_STATUSES = [
  'ok',
  'accepted',
  'ignored',
  'error',
] as const;

export type SurfaceDispatchStatus = (typeof SURFACE_DISPATCH_STATUSES)[number];

export interface SurfaceActionEnvelopeV1<
  TType extends string = string,
  TPayload = Record<string, unknown>,
> {
  readonly surfaceId: string;
  readonly type: TType;
  readonly payload?: TPayload;
  readonly actionId?: string;
  readonly timestamp?: string;
  readonly source?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SurfaceDispatchErrorV1 {
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface SurfaceDispatchResultV1<TData = unknown> {
  readonly ok: boolean;
  readonly status?: SurfaceDispatchStatus;
  readonly actionId?: string;
  readonly data?: TData;
  readonly error?: SurfaceDispatchErrorV1;
}

export interface SurfaceHostCapabilitiesV1 {
  readonly supportsStateStore?: boolean;
  readonly supportsOpenLink?: boolean;
  readonly supportsStreaming?: boolean;
  readonly supportsThemeSync?: boolean;
  readonly themeMode?: SurfaceThemeMode;
  readonly protocols?: readonly string[];
  readonly features?: Readonly<Record<string, boolean>>;
}

export interface SurfaceStateStoreV1<TState = Record<string, unknown>> {
  loadState(surfaceId: string): Promise<TState | null> | TState | null;
  saveState(surfaceId: string, patch: Partial<TState>): Promise<void> | void;
}

export interface MemorySurfaceStateStoreV1<TState = Record<string, unknown>>
  extends SurfaceStateStoreV1<TState> {
  loadState(surfaceId: string): TState | null;
  saveState(surfaceId: string, patch: Partial<TState>): void;
  deleteState(surfaceId: string): boolean;
  clear(): void;
  listSurfaceIds(): readonly string[];
}

export interface SurfaceHostAdapterV1<
  TAction = SurfaceActionEnvelopeV1,
  TState = Record<string, unknown>,
> {
  dispatch(
    action: TAction,
  ): Promise<SurfaceDispatchResultV1 | void> | SurfaceDispatchResultV1 | void;
  /**
   * Opens an external link requested by a surface.
   * Hosts must validate `url` against an allowlist such as `isSafeSurfaceUrl`
   * before navigating or launching an external handler.
   */
  openLink?(url: string): Promise<void> | void;
  readonly stateStore?: SurfaceStateStoreV1<TState>;
  readonly capabilities?: SurfaceHostCapabilitiesV1;
}

const SAFE_SURFACE_URL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeSurfaceUrl(url: string): boolean {
  if (typeof url !== 'string') {
    return false;
  }

  if (/[\u0000-\u001f\u007f]/.test(url)) {
    return false;
  }

  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }

  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (!match || !match[1]) {
    return false;
  }

  const protocol = `${match[1].toLowerCase()}:`;
  if (!SAFE_SURFACE_URL_PROTOCOLS.has(protocol)) {
    return false;
  }

  if (protocol === 'http:' || protocol === 'https:') {
    return /^https?:\/\/[^/\s]+/i.test(trimmed);
  }

  return trimmed.length > protocol.length;
}

function cloneValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return seen.get(value) as T;
  }

  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) {
      copy.push(cloneValue(item, seen));
    }
    return copy as unknown as T;
  }

  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }

  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      continue;
    }
    copy[key] = cloneValue(entry, seen);
  }
  return copy as T;
}

export function createMemoryStateStore<TState = Record<string, unknown>>(
  initialState?: Readonly<Record<string, TState>>,
): MemorySurfaceStateStoreV1<TState> {
  const store = new Map<string, TState>();

  if (initialState) {
    for (const [surfaceId, state] of Object.entries(initialState)) {
      store.set(surfaceId, cloneValue(state));
    }
  }

  return {
    loadState(surfaceId: string): TState | null {
      if (!store.has(surfaceId)) {
        return null;
      }
      return cloneValue(store.get(surfaceId) as TState);
    },

    saveState(surfaceId: string, patch: Partial<TState>): void {
      const existing = store.get(surfaceId);
      const next =
        existing !== undefined
          ? ({ ...cloneValue(existing), ...cloneValue(patch) } as TState)
          : (cloneValue(patch) as TState);
      store.set(surfaceId, next);
    },

    deleteState(surfaceId: string): boolean {
      return store.delete(surfaceId);
    },

    clear(): void {
      store.clear();
    },

    listSurfaceIds(): readonly string[] {
      return Array.from(store.keys());
    },
  };
}

export function createSurfaceActionEnvelope<
  TType extends string = string,
  TPayload = Record<string, unknown>,
>(
  input: SurfaceActionEnvelopeV1<TType, TPayload>,
): SurfaceActionEnvelopeV1<TType, TPayload> {
  return { ...input };
}
