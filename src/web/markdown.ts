import type { SurfaceImagePolicyOptions } from '../core/contracts.js';
import { findTextDirection, isolateText, type TextDirection } from './bidi.js';
import { getTargetElement, hasTag } from './dom.js';
import {
  resolveSafeLinkUrl,
  resolveSafeMediaUrl,
  revealBidiControls,
  setAttrIfChanged,
} from './security.js';

export interface MarkdownRenderOptions {
  readonly imagePolicy?: SurfaceImagePolicyOptions | undefined;
  readonly onOpenLink?: ((href: string) => void) | undefined;
  readonly onDiagnostic?: ((code: 'blocked_image' | 'unsafe_url', detail: string) => void) | undefined;
}

const MAX_INLINE_DEPTH = 6;

/**
 * Precompute matching `(` -> `)` indices for URL spans (whitespace breaks a URL).
 * Runs in O(n) time so balanced parentheses in Markdown URLs are resolved in O(1) per link.
 */
function buildUrlParenMap(text: string): Map<number, number> {
  const map = new Map<number, number>();
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      stack.length = 0;
    } else if (ch === '(') {
      stack.push(i);
    } else if (ch === ')') {
      const open = stack.pop();
      if (open !== undefined) {
        map.set(open, i);
      }
    }
  }
  return map;
}

/**
 * Find the closing delimiter for single `*` emphasis without matching `**`.
 */
function findSingleStarClose(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === '*') {
      if (text[i + 1] === '*') {
        // Skip over `**` pair inside `*...*`
        const nextDouble = text.indexOf('**', i + 2);
        if (nextDouble === -1) {
          i += 2;
        } else {
          i = nextDouble + 2;
        }
        continue;
      }
      return i;
    }
    i++;
  }
  return -1;
}

/**
 * Append inline markdown tokens (bold, italic, inline code, links, images) safely using DOM APIs.
 * Linear-time scanner (no backtracking regexes), supports nested emphasis and balanced parentheses
 * in URLs, reveals bidi control characters, and emits diagnostics for blocked images and links.
 * Never uses `innerHTML`.
 */
function appendInline(
  doc: Document,
  parent: HTMLElement,
  text: string,
  options: MarkdownRenderOptions,
  depth = 0,
): void {
  if (!text) {
    return;
  }
  if (depth >= MAX_INLINE_DEPTH) {
    parent.appendChild(doc.createTextNode(text));
    return;
  }

  const parenMap = text.includes('(') ? buildUrlParenMap(text) : null;
  const lastCloseBracket = parenMap ? text.lastIndexOf(']') : -1;
  let pos = 0;
  let plainStart = 0;
  let noBacktick = false;
  let noCloseBracket = lastCloseBracket === -1;
  let noDoubleStar = false;
  let noSingleStar = false;

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      parent.appendChild(doc.createTextNode(text.slice(plainStart, end)));
    }
  };

  while (pos < text.length) {
    const ch = text[pos];

    // Inline code: `...`
    if (ch === '`' && !noBacktick) {
      const close = text.indexOf('`', pos + 1);
      if (close === -1) {
        noBacktick = true;
        pos++;
        continue;
      }
      if (close > pos + 1) {
        flushPlain(pos);
        const code = doc.createElement('code');
        code.className = 'as-md-inline-code';
        code.setAttribute('dir', 'ltr');
        code.textContent = revealBidiControls(text.slice(pos + 1, close));
        parent.appendChild(code);
        pos = close + 1;
        plainStart = pos;
        continue;
      }
      pos++;
      continue;
    }

    // Image `![alt](url)` or Link `[label](url)`
    if ((ch === '[' || (ch === '!' && text[pos + 1] === '[')) && !noCloseBracket && parenMap) {
      const isImg = ch === '!';
      const labelStart = isImg ? pos + 2 : pos + 1;
      let closeBracket = -1;
      for (let j = labelStart; j < text.length; j++) {
        const cj = text[j];
        if (cj === ']') {
          closeBracket = j;
          break;
        }
        if (cj === '[') {
          break;
        }
      }
      if (closeBracket === -1) {
        if (lastCloseBracket < labelStart) {
          noCloseBracket = true;
        }
        pos += isImg ? 2 : 1;
        continue;
      }
      if (text[closeBracket + 1] === '(') {
        const closeParen = parenMap.get(closeBracket + 1);
        if (closeParen !== undefined && closeParen > closeBracket + 2) {
          const label = text.slice(labelStart, closeBracket);
          const rawUrl = text.slice(closeBracket + 2, closeParen);
          if (isImg || label.length > 0) {
            flushPlain(pos);
            if (isImg) {
              const safeUrl = resolveSafeMediaUrl(rawUrl, options.imagePolicy);
              if (safeUrl) {
                const img = doc.createElement('img');
                img.className = 'as-image-el';
                img.setAttribute('src', safeUrl);
                img.setAttribute('alt', label);
                img.setAttribute('loading', 'lazy');
                img.setAttribute('referrerpolicy', 'no-referrer');
                parent.appendChild(img);
              } else {
                const blocked = doc.createElement('span');
                blocked.className = 'as-media-blocked';
                // These words are not from the author, so they do not decide the direction of the block.
                blocked.setAttribute('dir', 'ltr');
                blocked.textContent = label
                  ? `[Image blocked: ${isolateText(label, 'ltr')}]`
                  : '[Image blocked]';
                parent.appendChild(blocked);
                options.onDiagnostic?.('blocked_image', rawUrl);
              }
            } else {
              const safeHref = resolveSafeLinkUrl(rawUrl);
              const safeLabel = revealBidiControls(label);
              if (safeHref) {
                const a = doc.createElement('a');
                a.className = 'as-link';
                a.setAttribute('href', safeHref);
                a.setAttribute('rel', 'noopener noreferrer');
                a.textContent = safeLabel;
                parent.appendChild(a);
              } else {
                const span = doc.createElement('span');
                span.className = 'as-link-blocked';
                span.textContent = safeLabel;
                parent.appendChild(span);
                options.onDiagnostic?.('unsafe_url', rawUrl);
              }
            }
            pos = closeParen + 1;
            plainStart = pos;
            continue;
          }
        }
      }
      pos += isImg ? 2 : 1;
      continue;
    }

    // Bold: **...**
    if (ch === '*' && text[pos + 1] === '*' && !noDoubleStar) {
      const close = text.indexOf('**', pos + 2);
      if (close === -1) {
        noDoubleStar = true;
        pos += 2;
        continue;
      }
      if (close > pos + 2) {
        flushPlain(pos);
        const strong = doc.createElement('strong');
        appendInline(doc, strong, text.slice(pos + 2, close), options, depth + 1);
        parent.appendChild(strong);
        pos = close + 2;
        plainStart = pos;
        continue;
      }
      pos += 2;
      continue;
    }

    // Italic: *...*
    if (ch === '*' && text[pos + 1] !== '*' && !noSingleStar) {
      const close = findSingleStarClose(text, pos + 1);
      if (close === -1) {
        noSingleStar = true;
        pos++;
        continue;
      }
      if (close > pos + 1) {
        flushPlain(pos);
        const em = doc.createElement('em');
        appendInline(doc, em, text.slice(pos + 1, close), options, depth + 1);
        parent.appendChild(em);
        pos = close + 1;
        plainStart = pos;
        continue;
      }
      pos++;
      continue;
    }

    pos++;
  }

  flushPlain(text.length);
}

const HEADING_RE = /^(#{1,4})\s+(\S.*)$/;
const FENCE_RE = /^```([a-zA-Z0-9_-]*)/;
const UL_RE = /^[-*]\s+/;
const OL_RE = /^\d+\.\s+/;

function isBlockStart(line: string): boolean {
  return (
    line.trim() === '' ||
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    line.startsWith('> ') ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  );
}

/** The first letter decides, as in a browser. A part that has its own direction does not count. */
function findDirection(node: Node): TextDirection | null {
  if (node.nodeType === 3) {
    return findTextDirection(node.nodeValue ?? '');
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const direction = (child as Element).hasAttribute?.('dir') ? null : findDirection(child);
    if (direction) {
      return direction;
    }
  }
  return null;
}

/**
 * Give a filled block the direction of its own text.
 *
 * `dir="auto"` shows the same, but a browser keeps it up to date. It reads the text of the block
 * again for each child that arrives, and again for each child when the block moves. A block with
 * thousands of children and no letter (`* * * ...`) then costs quadratic time and freezes the tab.
 * Each new text gives a new block here, so one look is enough.
 */
function finishBlock<T extends HTMLElement>(block: T): T {
  block.setAttribute('dir', findDirection(block) ?? 'ltr');
  return block;
}

/** What a press on a link of a container does now. */
const linkOpeners = new WeakMap<Element, (href: string) => void>();

/** One listener for each container. A link that stays the same through many texts needs no new one. */
function openLink(ev: Event): void {
  const container = ev.currentTarget as Element;
  const link = getTargetElement(ev.target)?.closest('a[href]') ?? null;
  const href = container.contains(link) ? link?.getAttribute('href') : null;
  const open = linkOpeners.get(container);
  if (href && open) {
    ev.preventDefault();
    open(href);
  }
}

/** The same kind of part. A link to another place is another link, because it can have the focus. */
const isSamePart = (old: Node, next: Node): boolean =>
  old.nodeName === next.nodeName &&
  (!hasTag(old, 'a') || (old as Element).getAttribute('href') === (next as Element).getAttribute('href'));

/** Give `old` the content of `next`. A selection stays in a text that only grows. */
function patchPart(old: Node, next: Node): void {
  if (old.nodeType === 3) {
    const text = old as Text;
    const { data } = next as Text;
    if (data.startsWith(text.data)) text.appendData(data.slice(text.data.length));
    else text.data = data;
    return;
  }
  const from = old as Element;
  const to = next as Element;
  for (const { name } of Array.from(from.attributes)) {
    if (!to.hasAttribute(name)) from.removeAttribute(name);
  }
  for (const { name, value } of Array.from(to.attributes)) setAttrIfChanged(from, name, value);
  patchChildren(from, to);
}

/**
 * Give `parent` the children of `next`. The parts that stay the same are the same elements, so a
 * link keeps the focus and a selection stays, also while the text grows.
 */
function patchChildren(parent: Node, next: Node): void {
  let first = parent.firstChild;
  while (first && next.firstChild && first.isEqualNode(next.firstChild)) {
    next.removeChild(next.firstChild);
    first = first.nextSibling;
  }
  /** The first of the equal children at the end, or null. */
  let end: ChildNode | null = null;
  while (first && first !== end && next.lastChild) {
    const last: ChildNode = end ? end.previousSibling! : parent.lastChild!;
    if (!last.isEqualNode(next.lastChild)) break;
    next.removeChild(next.lastChild);
    end = last;
  }
  for (let child = next.firstChild; child; child = next.firstChild) {
    next.removeChild(child);
    const old: ChildNode | null = first === end ? null : first;
    first = old ? old.nextSibling : first;
    if (!old) parent.insertBefore(child, end);
    else if (isSamePart(old, child)) patchPart(old, child);
    else parent.replaceChild(child, old);
  }
  while (first && first !== end) {
    const gone = first;
    first = gone.nextSibling;
    parent.removeChild(gone);
  }
}

/**
 * Render safe Markdown blocks into `container` using pure DOM APIs (zero `innerHTML`).
 *
 * The new document is ready before the container changes, and only the parts that differ change.
 */
export function renderSafeMarkdown(
  doc: Document,
  container: HTMLElement,
  source: string,
  options: MarkdownRenderOptions,
): void {
  const content = doc.createDocumentFragment();
  appendBlocks(doc, content, source, options);
  if (options.onOpenLink) {
    linkOpeners.set(container, options.onOpenLink);
    container.addEventListener('click', openLink); // The same listener is there only one time.
  } else {
    linkOpeners.delete(container);
  }

  // The container can follow its content with `dir="auto"`, but not while the content moves in.
  const direction = container.getAttribute('dir');
  container.removeAttribute('dir');
  patchChildren(container, content);
  if (direction !== null) {
    container.setAttribute('dir', direction);
  }
}

function appendBlocks(
  doc: Document,
  container: DocumentFragment,
  source: string,
  options: MarkdownRenderOptions,
): void {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const startI = i;
    const line = lines[i] ?? '';

    if (line.trim() === '') {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      if (i < lines.length) {
        i++;
      }
      const pre = doc.createElement('pre');
      pre.className = 'as-code-pre';
      pre.setAttribute('dir', 'ltr');
      const code = doc.createElement('code');
      code.className = 'as-code-content';
      if (lang) {
        code.setAttribute('data-language', lang);
      }
      code.textContent = revealBidiControls(codeLines.join('\n'));
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    // Heading
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      const level = Math.min(4, Math.max(2, (headingMatch[1] ?? '').length));
      const h = doc.createElement(`h${level}`);
      h.className = 'as-text as-text-heading';
      appendInline(doc, h, headingMatch[2] ?? '', options);
      container.appendChild(finishBlock(h));
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      const bq = doc.createElement('blockquote');
      bq.className = 'as-md-quote';
      const qLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('> ')) {
        qLines.push((lines[i] ?? '').slice(2));
        i++;
      }
      appendInline(doc, bq, qLines.join(' '), options);
      container.appendChild(finishBlock(bq));
      continue;
    }

    // Unordered list
    if (UL_RE.test(line)) {
      const ul = doc.createElement('ul');
      ul.className = 'as-md-list';
      while (i < lines.length && UL_RE.test(lines[i] ?? '')) {
        const li = doc.createElement('li');
        appendInline(doc, li, (lines[i] ?? '').replace(UL_RE, ''), options);
        ul.appendChild(finishBlock(li));
        i++;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    if (OL_RE.test(line)) {
      const ol = doc.createElement('ol');
      ol.className = 'as-md-list';
      while (i < lines.length && OL_RE.test(lines[i] ?? '')) {
        const li = doc.createElement('li');
        appendInline(doc, li, (lines[i] ?? '').replace(OL_RE, ''), options);
        ol.appendChild(finishBlock(li));
        i++;
      }
      container.appendChild(ol);
      continue;
    }

    // Paragraph (guaranteed to consume at least one line)
    const pLines: string[] = [];
    while (i < lines.length && !isBlockStart(lines[i] ?? '')) {
      pLines.push(lines[i] ?? '');
      i++;
    }
    if (pLines.length === 0) {
      pLines.push(line);
      i = startI + 1;
    }
    const p = doc.createElement('p');
    p.className = 'as-text as-text-body';
    appendInline(doc, p, pLines.join(' '), options);
    container.appendChild(finishBlock(p));
  }
}
