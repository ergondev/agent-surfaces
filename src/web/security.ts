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
 * Rejects `javascript:`, `data:`, `blob:`, `file:`, control chars, and backslashes.
 */
export function resolveSafeLinkUrl(href: unknown): string | null {
  if (typeof href !== 'string') {
    return null;
  }
  const trimmed = href.trim();
  if (!trimmed || !isSafeSurfaceUrl(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Validate and resolve an image/media asset reference against the host image policy.
 * External URLs are blocked by default unless permitted via `SurfaceImagePolicyOptions`.
 */
export function resolveSafeMediaUrl(
  asset: unknown,
  policy?: SurfaceImagePolicyOptions,
): string | null {
  if (typeof asset !== 'string') {
    return null;
  }
  return resolveSafeImageUrl(asset, policy);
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
