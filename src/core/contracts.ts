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
  openLink?(url: string): Promise<void> | void;
  readonly stateStore?: SurfaceStateStoreV1<TState>;
  readonly capabilities?: SurfaceHostCapabilitiesV1;
}

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item)) as unknown as T;
  }

  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }

  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    copy[key] = cloneValue(entry);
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
