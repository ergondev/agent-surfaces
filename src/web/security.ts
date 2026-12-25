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

const WEB_SCHEME_RE = /^https?:/i;
const WEB_URL_WITH_HOST_RE = /^https?:\/\/[^/?#]/i;

/**
 * Validate a link href using `isSafeSurfaceUrl` (`http:`, `https:`, `mailto:`) and return the
 * parsed, absolute URL. Rejects `javascript:`, `data:`, `blob:`, `file:`, userinfo (`user@host`),
 * control chars, and backslashes.
 *
 * Also rejects web URLs with no `//host` part, such as `https:/settings` or `https:settings`.
 * A standalone parser reads `settings` as the host, but a browser resolves the same text against
 * the page that shows the link, so it opens a path of the host application.
 */
export function resolveSafeLinkUrl(href: unknown): string | null {
  if (typeof href !== 'string') {
    return null;
  }
  const trimmed = href.trim();
  if (!trimmed || !isSafeSurfaceUrl(trimmed)) {
    return null;
  }
  const isWebUrl = WEB_SCHEME_RE.test(trimmed);
  if (isWebUrl && !WEB_URL_WITH_HOST_RE.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (isWebUrl && (parsed.username.length > 0 || parsed.password.length > 0)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
/** Schemes that carry active, inline or local content. They are never an asset ID. */
const CONTENT_SCHEME_RE = /^(?:javascript|vbscript|data|blob|file|filesystem|about|view-source):/i;

/**
 * Validate and resolve an image/media asset reference against the host image policy.
 * External URLs are blocked by default unless permitted via `SurfaceImagePolicyOptions`.
 *
 * Anything that is not a web URL is an opaque asset ID and goes to the host:
 * - IDs with a colon (e.g. `asset:screen-1`) go to `policy.resolveAssetUrl`.
 * - IDs without a colon (e.g. `asset_123`) go to `policy.resolveAssetUrl`, or to
 *   `policy.resolveImageUrl` when no asset resolver exists.
 *
 * The URL that the host returns must itself be a safe `http:` or `https:` URL. An ID that no
 * resolver maps to such a URL is blocked.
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
  if (WEB_SCHEME_RE.test(trimmed)) {
    return resolveSafeImageUrl(trimmed, policy);
  }
  if (!policy || CONTENT_SCHEME_RE.test(trimmed)) {
    return null;
  }
  const resolver = URL_SCHEME_RE.test(trimmed)
    ? policy.resolveAssetUrl
    : (policy.resolveAssetUrl ?? policy.resolveImageUrl);
  const resolved = resolver?.call(policy, trimmed);
  if (typeof resolved !== 'string') {
    return null;
  }
  return resolveSafeImageUrl(resolved, { resolveImageUrl: () => true });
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
