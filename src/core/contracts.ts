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
const WEB_URL_WITH_HOST_RE = /^https?:\/\/[^/?#]/i;
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface ParsedUrlLike {
  readonly protocol: string;
  readonly origin: string;
  readonly hostname: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly username: string;
  readonly password: string;
  readonly href: string;
}

interface UrlConstructorLike {
  new (input: string): ParsedUrlLike;
}

function parseRuntimeUrl(input: string): ParsedUrlLike | null {
  const UrlCtor = (globalThis as { URL?: UrlConstructorLike }).URL;
  if (typeof UrlCtor !== 'function') {
    return null;
  }
  try {
    return new UrlCtor(input);
  } catch {
    return null;
  }
}

function trimAsciiSpaces(input: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && input.charCodeAt(start) === 0x20) {
    start += 1;
  }
  while (end > start && input.charCodeAt(end - 1) === 0x20) {
    end -= 1;
  }
  return start === 0 && end === input.length ? input : input.slice(start, end);
}

function parseSafeHttpUrl(url: string): ParsedUrlLike | null {
  if (typeof url !== 'string') {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(url) || url.includes('\\')) {
    return null;
  }
  const trimmed = trimAsciiSpaces(url);
  if (!trimmed || EDGE_NON_ASCII_WS_RE.test(trimmed) || !WEB_URL_WITH_HOST_RE.test(trimmed)) {
    return null;
  }
  const afterSlashes = trimmed.slice(trimmed.indexOf('://') + 3);
  const hostEnd = afterSlashes.search(/[/?#]/);
  const authority = hostEnd === -1 ? afterSlashes : afterSlashes.slice(0, hostEnd);
  if (!authority || AUTHORITY_WS_RE.test(authority)) {
    return null;
  }
  const parsed = parseRuntimeUrl(trimmed);
  if (!parsed) {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (!parsed.hostname || parsed.username.length > 0 || parsed.password.length > 0) {
    return null;
  }
  return parsed;
}

const EDGE_NON_ASCII_WS_RE = /^[\s\u0085\uFEFF]|[\s\u0085\uFEFF]$/;
const AUTHORITY_WS_RE = /[\s\u0085\uFEFF]/;

export function isSafeSurfaceUrl(url: string): boolean {
  if (typeof url !== 'string') {
    return false;
  }

  if (/[\u0000-\u001f\u007f]/.test(url) || url.includes('\\')) {
    return false;
  }

  const trimmed = trimAsciiSpaces(url);
  if (!trimmed || EDGE_NON_ASCII_WS_RE.test(trimmed)) {
    return false;
  }

  const parsed = parseRuntimeUrl(trimmed);
  if (!parsed) {
    return false;
  }

  if (!SAFE_SURFACE_URL_PROTOCOLS.has(parsed.protocol)) {
    return false;
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (!WEB_URL_WITH_HOST_RE.test(trimmed) || parsed.hostname.length === 0) {
      return false;
    }
    const afterSlashes = trimmed.slice(parsed.protocol.length + 2);
    const hostEnd = afterSlashes.search(/[/?#]/);
    const authority = hostEnd === -1 ? afterSlashes : afterSlashes.slice(0, hostEnd);
    return authority.length > 0 && !AUTHORITY_WS_RE.test(authority);
  }

  const rest = trimmed.slice(parsed.protocol.length);
  return rest.length > 0 && !rest.startsWith('//');
}

export interface SurfaceImagePolicyOptions {
  /**
   * Optional allowlist of permitted image origins (e.g. `https://assets.example.org`)
   * or origin + path prefixes (e.g. `https://assets.example.org/team-a/`).
   * When omitted (and `resolveImageUrl` is omitted), external agent image URLs are
   * blocked by default and render safe fallback text instead.
   */
  readonly allowedImageOrigins?: readonly string[] | ReadonlySet<string>;
  /**
   * Optional host resolver for agent-supplied image URLs. Return `true` to allow
   * the original URL, a replacement safe URL string, or `false`/`null`/`undefined`
   * to block rendering the image.
   */
  readonly resolveImageUrl?: (url: string) => string | boolean | null | undefined;
}

function matchesAllowedImageEntry(
  candidate: ParsedUrlLike,
  allowedOrigins: readonly string[] | ReadonlySet<string>,
): boolean {
  const entries =
    allowedOrigins instanceof Set ? allowedOrigins : Array.from(allowedOrigins);
  for (const entry of entries) {
    if (typeof entry !== 'string') {
      continue;
    }
    const allowed = parseSafeHttpUrl(entry);
    if (!allowed) {
      continue;
    }
    if (allowed.search.length > 0 || allowed.hash.length > 0) {
      continue;
    }
    if (allowed.origin !== candidate.origin) {
      continue;
    }
    if (allowed.pathname === '/') {
      return true;
    }
    if (allowed.pathname.endsWith('/')) {
      if (candidate.pathname.startsWith(allowed.pathname)) {
        return true;
      }
    } else if (
      candidate.pathname === allowed.pathname ||
      candidate.pathname.startsWith(`${allowed.pathname}/`)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validates and resolves an agent-supplied image URL against the host policy.
 * Defaults to blocking all external image URLs when no host allowlist or resolver
 * is configured. Rejects backslashes and URL userinfo (`user:pass@host`) and
 * returns the canonical parsed `.href`.
 */
export function resolveSafeImageUrl(
  url: string | undefined,
  options?: SurfaceImagePolicyOptions,
): string | null {
  if (typeof url !== 'string') {
    return null;
  }
  const parsed = parseSafeHttpUrl(url);
  if (!parsed) {
    return null;
  }
  if (!options) {
    return null;
  }

  if (options.resolveImageUrl) {
    const resolved = options.resolveImageUrl(parsed.href);
    if (resolved === true) {
      return parsed.href;
    }
    if (typeof resolved === 'string') {
      const resolvedParsed = parseSafeHttpUrl(resolved);
      return resolvedParsed ? resolvedParsed.href : null;
    }
    return null;
  }

  if (options.allowedImageOrigins) {
    return matchesAllowedImageEntry(parsed, options.allowedImageOrigins)
      ? parsed.href
      : null;
  }

  return null;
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
