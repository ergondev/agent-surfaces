import {
  isSafeSurfaceUrl,
  resolveSafeImageUrl,
  type SurfaceImagePolicyOptions,
} from '../core/contracts.js';

const BIDI_CONTROL_CHARS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Replace hidden Unicode bidirectional control characters with visible escape markers
 * so file paths, links, code, and identifiers cannot disguise their endings or direction.
 */
export function revealBidiControls(input: string): string {
  return input.replace(BIDI_CONTROL_CHARS, (ch) => {
    const hex = ch.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0') ?? '0000';
    return `[U+${hex}]`;
  });
}

/**
 * Validate a link href using `isSafeSurfaceUrl` (`http:`, `https:`, `mailto:`).
 * Rejects `javascript:`, `data:`, `blob:`, `file:`, userinfo (`user@host`), control chars, and backslashes.
 */
export function resolveSafeLinkUrl(href: unknown): string | null {
  if (typeof href !== 'string') {
    return null;
  }
  const trimmed = href.trim();
  if (!trimmed || !isSafeSurfaceUrl(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.username.length > 0 || parsed.password.length > 0)
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return trimmed;
}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Validate and resolve an image/media asset reference against the host image policy.
 * External URLs are blocked by default unless permitted via `SurfaceImagePolicyOptions`.
 * Non-URL asset IDs (e.g. `asset_123`) are forwarded to `policy.resolveAssetUrl` or
 * `policy.resolveImageUrl` when provided, and blocked if no resolver allows them.
 */
export function resolveSafeMediaUrl(
  asset: unknown,
  policy?: SurfaceImagePolicyOptions & {
    readonly resolveAssetUrl?: (assetId: string) => string | boolean | null | undefined;
  },
): string | null {
  if (typeof asset !== 'string') {
    return null;
  }
  const trimmed = asset.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.includes('\\')) {
    return null;
  }
  const direct = resolveSafeImageUrl(trimmed, policy);
  if (direct) {
    return direct;
  }
  // If it is not a URL with a scheme (i.e. an opaque AssetRefV1 ID), allow the host resolver to map it
  if (!URL_SCHEME_RE.test(trimmed) && policy) {
    const resolver = policy.resolveAssetUrl ?? policy.resolveImageUrl;
    if (resolver) {
      const resolved = resolver(trimmed);
      if (typeof resolved === 'string') {
        return resolveSafeImageUrl(resolved, { resolveImageUrl: () => true });
      }
    }
  }
  return null;
}

/**
 * Update an element's `textContent` only when it has changed.
 */
export function setTextIfChanged(el: Node, next: string): void {
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

/**
 * Update an element attribute only when it has changed. Remove it when value is null/undefined.
 */
export function setAttrIfChanged(
  el: Element,
  name: string,
  value: string | null | undefined,
): void {
  if (value === null || value === undefined) {
    if (el.hasAttribute(name)) {
      el.removeAttribute(name);
    }
    return;
  }
  if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}
