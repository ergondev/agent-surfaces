import type { SurfaceImagePolicyOptions } from '../core/contracts.js';
import { findTextDirection, isolateText, type TextDirection, type TextRange } from './bidi.js';
import { getTargetElement, hasTag, holdPlace } from './dom.js';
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
  /** The parts of the source that are values of a message. No value moves the words beside it. */
  readonly values?: readonly TextRange[] | undefined;
  /** The direction of a block with more than one value and no word of its own. */
  readonly pageDirection?: TextDirection | undefined;
}

const MAX_INLINE_DEPTH = 6;

/** A part of the source. */
interface Part {
  readonly text: string;
  /** The mark of the value that each character is from, or a space. Empty for a source without values. */
  readonly mask: string;
}

interface Drawing {
  readonly doc: Document;
  readonly options: MarkdownRenderOptions;
  /** The texts of the block that are from a value, and the elements that show nothing else, with its mark. */
  readonly owners: Map<Node, string>;
  /** Only the text counts. So nothing marks a hidden character or a text of the other direction. */
  readonly isPlain: boolean;
}

const slicePart = ({ text, mask }: Part, start: number, end?: number): Part => ({
  text: text.slice(start, end),
  mask: mask.slice(start, end),
});

/** The lines of one block. A line break inside a value is a part of this value. */
function joinParts(parts: readonly Part[]): Part {
  const masks = parts.map(({ mask }, i) => {
    const next = parts[i + 1]?.mask[0] ?? ' ';
    return mask + (mask[mask.length - 1] === next ? next : ' ');
  });
  return {
    text: parts.map(({ text }) => text).join(' '),
    mask: parts.some(({ mask }) => mask) ? masks.join('').slice(0, -1) : '',
  };
}

/** One character for each value. A value that touches it has another one, also with an empty one between them. */
const markOf = (index: number): string => String.fromCharCode(0x21 + (index % 0xff00));

/** The mark of the one value that all of this source is from. */
function ownerOf(mask: string): string | null {
  const mark = mask[0] ?? ' ';
  return mark !== ' ' && mask === mark.repeat(mask.length) ? mark : null;
}

/** The lines of the source. The values are never a part of what makes a block or a link. */
function splitLines(source: string, values: readonly TextRange[]): Part[] {
  let mask = '';
  values.forEach(([start, end], i) => {
    mask = mask.padEnd(start) + markOf(i).repeat(end - start);
  });
  const all = { text: source, mask: mask && mask.padEnd(source.length) };
  const lines: Part[] = [];
  for (let start = 0; start <= source.length; ) {
    const found = source.indexOf('\n', start);
    const end = found === -1 ? source.length : found;
    const isWindows = found > start && source[found - 1] === '\r';
    lines.push(slicePart(all, start, isWindows ? end - 1 : end));
    start = end + 1;
  }
  return lines;
}

/** Add a text. Each value in it is a node of its own until its block is ready. */
function addText(drawing: Drawing, parent: Node, { text, mask }: Part, isShown = false): void {
  for (let start = 0; start < text.length; ) {
    let end = mask ? start + 1 : text.length;
    while (end < text.length && mask[end] === mask[start]) end += 1;
    const part = text.slice(start, end);
    const node = drawing.doc.createTextNode(isShown ? showControls(drawing, part) : part);
    addPart(drawing, parent, node, mask.slice(start, end));
    start = end;
  }
}

/** Add a text, code or a picture. `mask` is the one of its full source, with the signs around it. */
function addPart({ owners }: Drawing, parent: Node, part: Node, mask: string): void {
  const owner = ownerOf(mask);
  if (owner) owners.set(part, owner);
  parent.appendChild(part);
}

/**
 * Add a link or a word with emphasis that has all of its parts. Nobody sees its signs, so only the
 * parts tell if it is from a value. A sign of the message can also pair with one in the value.
 */
function addGroup({ owners }: Drawing, parent: Node, group: Node): void {
  const parts = Array.from(group.childNodes);
  const owner = parts[0] && owners.get(parts[0]);
  if (owner && parts.every((part) => owners.get(part) === owner)) owners.set(group, owner);
  parent.appendChild(group);
}

/** In a link and in code, a hidden character is visible, so it cannot hide what they do. */
const showControls = ({ isPlain }: Drawing, text: string): string =>
  isPlain ? text : revealBidiControls(text);

/** An element for a text that could move the words around it. Null for any other text. */
function isolate({ doc, isPlain }: Drawing, text: string, around: TextDirection): Element | null {
  const isolated = isPlain ? text : isolateText(text, around);
  if (isolated === text) {
    return null;
  }
  // The element does the work of the two outer marks.
  return takeApart(doc, [doc.createTextNode(isolated.slice(1, -1))]);
}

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
function appendInline(drawing: Drawing, parent: HTMLElement, part: Part, depth = 0): void {
  const { doc, options } = drawing;
  const { text, mask } = part;
  if (!text) {
    return;
  }
  if (depth >= MAX_INLINE_DEPTH) {
    addText(drawing, parent, part);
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
      addText(drawing, parent, slicePart(part, plainStart, end));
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
        code.textContent = showControls(drawing, text.slice(pos + 1, close));
        addPart(drawing, parent, code, mask.slice(pos, close + 1));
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
            const source = mask.slice(pos, closeParen + 1);
            if (isImg) {
              const safeUrl = resolveSafeMediaUrl(rawUrl, options.imagePolicy);
              if (safeUrl) {
                const img = doc.createElement('img');
                img.className = 'as-image-el';
                img.setAttribute('src', safeUrl);
                img.setAttribute('alt', label);
                img.setAttribute('loading', 'lazy');
                img.setAttribute('referrerpolicy', 'no-referrer');
                addPart(drawing, parent, img, source);
              } else {
                const blocked = doc.createElement('span');
                blocked.className = 'as-media-blocked';
                // These words are not from the author, so they do not decide the direction of the block.
                blocked.setAttribute('dir', 'ltr');
                const part = isolate(drawing, label, 'ltr');
                if (part) blocked.append('[Image blocked: ', part, ']');
                else blocked.textContent = label ? `[Image blocked: ${label}]` : '[Image blocked]';
                addPart(drawing, parent, blocked, source);
                options.onDiagnostic?.('blocked_image', rawUrl);
              }
            } else {
              const safeHref = resolveSafeLinkUrl(rawUrl);
              const link = doc.createElement(safeHref ? 'a' : 'span');
              link.className = safeHref ? 'as-link' : 'as-link-blocked';
              if (safeHref) {
                link.setAttribute('href', safeHref);
                link.setAttribute('rel', 'noopener noreferrer');
              } else {
                options.onDiagnostic?.('unsafe_url', rawUrl);
              }
              addText(drawing, link, slicePart(part, labelStart, closeBracket), true);
              addGroup(drawing, parent, link);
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
        appendInline(drawing, strong, slicePart(part, pos + 2, close), depth + 1);
        addGroup(drawing, parent, strong);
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
        appendInline(drawing, em, slicePart(part, pos + 1, close), depth + 1);
        addGroup(drawing, parent, em);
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

/** For example code. The words around it see it as one sign, and it does not see them. */
const hasOwnDirection = (part: Node): boolean =>
  part.nodeType !== 3 && (part as Element).hasAttribute('dir');

/** The direction of the first letter in these parts. The parts in `skipped` do not count. */
function findPartsDirection(
  parts: Iterable<Node>,
  skipped?: ReadonlyMap<Node, string>,
): TextDirection | null {
  for (const part of parts) {
    if (skipped?.has(part) || hasOwnDirection(part)) continue;
    const isText = part.nodeType === 3;
    const found = isText
      ? findTextDirection(part.nodeValue ?? '')
      : findPartsDirection(Array.from(part.childNodes), skipped);
    if (found) {
      return found;
    }
  }
  return null;
}

/**
 * Take these parts into an element that keeps their order and does not move the words around it.
 * Without `dir`, a browser would read all of its text again for each part that goes in.
 */
function takeApart(doc: Document, parts: readonly Node[]): HTMLElement {
  const value = doc.createElement('bdi');
  value.setAttribute('dir', findPartsDirection(parts) ?? 'ltr');
  for (const part of parts) value.appendChild(part);
  return value;
}

/** The marks of the values that a person sees here, and a space for each other part. */
function listSeen(
  part: Node,
  owners: ReadonlyMap<Node, string>,
  seen = new Set<string>(),
): ReadonlySet<string> {
  for (let child = part.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3 && !child.nodeValue?.trim()) continue;
    const isOne = child.nodeType === 3 || hasTag(child, 'img') || hasOwnDirection(child);
    if (isOne) seen.add(owners.get(child) ?? ' ');
    else listSeen(child, owners, seen);
  }
  return seen;
}

/**
 * True when these parts of a value can move the words around it. Then it needs an element of its own,
 * and each hidden mark in it ends inside.
 */
function closeMarks(parts: readonly Node[], around: TextDirection): boolean {
  let isMoving = false;
  for (const part of parts) {
    if (part.nodeType !== 3) {
      const inner = hasOwnDirection(part) ? [] : Array.from(part.childNodes);
      isMoving = closeMarks(inner, around) || isMoving;
      continue;
    }
    const text = part as Text;
    const isolated = isolateText(text.data, around);
    if (isolated !== text.data) {
      text.data = isolated.slice(1, -1); // The element does the work of the two outer marks.
      isMoving = true;
    }
  }
  return isMoving;
}

/**
 * Put each value that could move the words around it in an element of its own. A value can have many
 * parts, for example a bold word, and only together they keep their order.
 */
function isolateValues(drawing: Drawing, parent: Node, around: TextDirection): void {
  const { doc, owners } = drawing;
  for (let child = parent.firstChild; child; ) {
    const owner = owners.get(child);
    const parts = [child];
    let next = child.nextSibling;
    for (; owner && next && owners.get(next) === owner; next = next.nextSibling) parts.push(next);
    if (!owner) {
      isolateValues(drawing, child, around);
    } else if (closeMarks(parts, around)) {
      parent.insertBefore(takeApart(doc, parts), next);
    }
    child = next;
  }
}

/**
 * Give a filled block the direction of its own text.
 *
 * `dir="auto"` shows the same, but a browser keeps it up to date. It reads the text of the block
 * again for each child that arrives, and again for each child when the block moves. A block with
 * thousands of children and no letter (`* * * ...`) then costs quadratic time and freezes the tab.
 * Each new text gives a new block here, so one look is enough.
 *
 * The first letter decides, as in a browser. But when a block has values, only its words decide, and
 * the page does when it has no words. A block that is all words or all one value is like any other text.
 */
function finishBlock<T extends HTMLElement>(drawing: Drawing, block: T): T {
  const { owners, options } = drawing;
  if (owners.size === 0) {
    block.setAttribute('dir', findPartsDirection([block]) ?? 'ltr');
    return block;
  }
  if (listSeen(block, owners).size === 1) owners.clear();
  const page = owners.size > 0 ? options.pageDirection : null;
  const direction = findPartsDirection([block], owners) ?? page ?? 'ltr';
  block.setAttribute('dir', direction);
  isolateValues(drawing, block, direction);
  owners.clear();
  block.normalize();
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
 * link keeps the focus and a selection stays, also while the text grows. A part that gets another
 * parent is a new element. For example, the end of a bold text can arrive after the link in it.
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
  appendBlocks({ doc, options, owners: new Map(), isPlain: false }, content, source);
  if (options.onOpenLink) {
    linkOpeners.set(container, options.onOpenLink);
    container.addEventListener('click', openLink); // The same listener is there only one time.
  } else {
    linkOpeners.delete(container);
  }

  // The container can follow its content with `dir="auto"`, but not while the content moves in.
  const direction = container.getAttribute('dir');
  const givePlaceBack = holdPlace(container, doc);
  container.removeAttribute('dir');
  patchChildren(container, content);
  givePlaceBack();
  if (direction !== null) {
    container.setAttribute('dir', direction);
  }
}

/** The text that a person sees for this source, block after block and with no mark of the renderer. */
export function readMarkdownText(
  doc: Document,
  source: string,
  options: MarkdownRenderOptions,
): string {
  const content = doc.createDocumentFragment();
  appendBlocks({ doc, options, owners: new Map(), isPlain: true }, content, source);
  return content.textContent ?? '';
}

function appendBlocks(drawing: Drawing, container: DocumentFragment, source: string): void {
  const { doc, options } = drawing;
  const parts = splitLines(source, (!drawing.isPlain && options.values) || []);
  const lines = parts.map(({ text }) => text);
  let i = 0;

  /** The current line without what makes it a block of its kind. */
  const restOf = (length: number): Part => slicePart(parts[i]!, length);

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
      code.textContent = showControls(drawing, codeLines.join('\n'));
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
      appendInline(drawing, h, restOf(line.length - (headingMatch[2] ?? '').length));
      container.appendChild(finishBlock(drawing, h));
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      const bq = doc.createElement('blockquote');
      bq.className = 'as-md-quote';
      const qLines: Part[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('> ')) {
        qLines.push(restOf(2));
        i++;
      }
      appendInline(drawing, bq, joinParts(qLines));
      container.appendChild(finishBlock(drawing, bq));
      continue;
    }

    // Unordered list
    if (UL_RE.test(line)) {
      const ul = doc.createElement('ul');
      ul.className = 'as-md-list';
      for (let mark = UL_RE.exec(line); mark; mark = UL_RE.exec(lines[i] ?? '')) {
        const li = doc.createElement('li');
        appendInline(drawing, li, restOf(mark[0].length));
        ul.appendChild(finishBlock(drawing, li));
        i++;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    if (OL_RE.test(line)) {
      const ol = doc.createElement('ol');
      ol.className = 'as-md-list';
      for (let mark = OL_RE.exec(line); mark; mark = OL_RE.exec(lines[i] ?? '')) {
        const li = doc.createElement('li');
        appendInline(drawing, li, restOf(mark[0].length));
        ol.appendChild(finishBlock(drawing, li));
        i++;
      }
      container.appendChild(ol);
      continue;
    }

    // Paragraph (guaranteed to consume at least one line)
    do i++;
    while (i < lines.length && !isBlockStart(lines[i] ?? ''));
    const p = doc.createElement('p');
    p.className = 'as-text as-text-body';
    appendInline(drawing, p, joinParts(parts.slice(startI, i)));
    container.appendChild(finishBlock(drawing, p));
  }
}
