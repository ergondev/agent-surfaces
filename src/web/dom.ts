/** DOM helpers that keep the focus, the caret and a running video while the tree around them changes. */

export const SVG_NS = 'http://www.w3.org/2000/svg';

export function isElementNode(value: unknown): value is Element {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { nodeType?: unknown }).nodeType === 1 &&
    typeof (value as { tagName?: unknown }).tagName === 'string'
  );
}

export function isHtmlElementNode(value: unknown): value is HTMLElement {
  return isElementNode(value) && typeof (value as { focus?: unknown }).focus === 'function';
}

export function hasTag(value: unknown, tag: string): boolean {
  return isElementNode(value) && value.tagName.toLowerCase() === tag;
}

export function getTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') {
    return null;
  }
  if (isElementNode(target)) {
    return target;
  }
  const parent = (target as { parentElement?: unknown }).parentElement;
  return isElementNode(parent) ? parent : null;
}

export function clearChildren(node: Node): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function getActiveElementInRoot(root: Element, doc: Document): Element | null {
  const rootNode = typeof root.getRootNode === 'function' ? root.getRootNode() : doc;
  if (rootNode && 'activeElement' in rootNode) {
    return (rootNode as Document | ShadowRoot).activeElement;
  }
  return doc.activeElement;
}

/** An element that takes text or its own arrow keys from the keyboard. A checkbox does neither. */
export function isTextInputLike(target: EventTarget | null): boolean {
  const el = getTargetElement(target);
  if (!el) {
    return false;
  }
  return hasTag(el, 'input')
    ? (el as HTMLInputElement).type !== 'checkbox'
    : hasTag(el, 'textarea') || hasTag(el, 'select') || isContentEditable(el);
}

/** An element where a held Enter key writes one line after the other. */
export function writesLines(target: EventTarget | null): boolean {
  const el = getTargetElement(target);
  return el !== null && (hasTag(el, 'textarea') || isContentEditable(el));
}

function isContentEditable(el: Element): boolean {
  const attr = el.getAttribute('contenteditable');
  return (el as HTMLElement).isContentEditable === true || attr === 'true' || attr === '';
}

// ---------------------------------------------------------------- order of children

/**
 * Give `container` exactly these children in this order.
 *
 * Only the children that must move do so, and the child that holds `active` never leaves the
 * document. A browser takes the focus from an element that is removed and inserted again, so the
 * other children move around it. `nodes` must not hold a node two times.
 */
export function placeChildren(
  container: Element,
  nodes: readonly Node[],
  active: Element | null,
): void {
  const wanted = new Set<Node>(nodes);
  for (let child = container.firstChild; child; ) {
    const next: ChildNode | null = child.nextSibling;
    if (!wanted.has(child)) {
      container.removeChild(child);
    }
    child = next;
  }

  const position = new Map<Node, number>();
  let ordered = true;
  let index = 0;
  for (let child = container.firstChild; child; child = child.nextSibling) {
    if (child !== nodes[index]) {
      ordered = false;
    }
    position.set(child, index);
    index += 1;
  }
  if (ordered && index === nodes.length) {
    return;
  }

  const current = nodes.map((node) => position.get(node) ?? -1);
  const pinned = active
    ? nodes.findIndex((node, i) => current[i] !== -1 && (node === active || node.contains(active)))
    : -1;
  const inOrder = longestOrderedRun(current, pinned);
  let before: Node | null = null;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (!inOrder.has(i)) {
      moveNode(container, node, before);
    }
    before = node;
  }
}

/** `moveBefore` keeps the focus, an animation and a video of a node that moves. Not every browser has it. */
function moveNode(container: Element, node: Node, before: Node | null): void {
  const move = (container as { moveBefore?: (node: Node, child: Node | null) => void }).moveBefore;
  if (typeof move === 'function' && node.isConnected && container.isConnected) {
    try {
      move.call(container, node, before);
      return;
    } catch {
      // The browser refuses this move. Insert the node the usual way.
    }
  }
  container.insertBefore(node, before);
}

/**
 * The indices of the longest run of children that are in the right order now. These children stay
 * where they are. The child at `pinned` is always a part of the run. A new child has the value -1.
 */
function longestOrderedRun(values: readonly number[], pinned: number): Set<number> {
  const pin = pinned === -1 ? null : values[pinned]!;
  const tails: number[] = [];
  const previous = new Array<number>(values.length).fill(-1);
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!;
    const crossesPin = pin !== null && i !== pinned && (i < pinned ? value > pin : value < pin);
    if (value === -1 || crossesPin) {
      continue;
    }
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[tails[middle]!]! < value) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    if (low > 0) {
      previous[i] = tails[low - 1]!;
    }
    tails[low] = i;
  }
  const run = new Set<number>();
  for (let i = tails.length > 0 ? tails[tails.length - 1]! : -1; i !== -1; i = previous[i]!) {
    run.add(i);
  }
  return run;
}

// ---------------------------------------------------------------- focus

const FOCUSABLE_SELECTOR =
  'a[href], button, input, select, textarea, summary, audio[controls], video[controls], [tabindex], [contenteditable=""], [contenteditable="true"]';

/** The controls inside `scope` that the Tab key reaches, in the order of the document. */
export function getFocusables(scope: Element, root: Element = scope): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) =>
    isFocusable(el, root),
  );
}

export function isFocusable(el: Element, root: Element): boolean {
  return el.closest('[inert]') === null && isControl(el, root);
}

function isControl(el: Element, root: Element): boolean {
  const tabIndex = Number.parseInt(el.getAttribute('tabindex') ?? '', 10);
  if (tabIndex < 0 || (el as HTMLButtonElement).disabled === true) {
    return false;
  }
  return el.closest('[aria-hidden="true"]') === null && isRendered(el, root);
}

/** This part has a control, also while it is behind a dialog. An element with `except` is none. */
export function holdsControl(part: Element, root: Element, except: string): boolean {
  return Array.from(part.querySelectorAll(FOCUSABLE_SELECTOR)).some(
    (el) => !el.hasAttribute(except) && isControl(el, root),
  );
}

/** False when the element or a part of the surface around it is not on the screen. */
export function isRendered(el: Element, root: Element): boolean {
  const view = el.isConnected ? el.ownerDocument?.defaultView : null;
  for (let cur: Element | null = el; cur && cur !== root.parentElement; cur = cur.parentElement) {
    if (cur.hasAttribute('hidden') || (cur as HTMLElement).style?.display === 'none') {
      return false;
    }
    if (hasTag(cur, 'dialog') && !cur.hasAttribute('open')) {
      return false;
    }
    if (hasTag(cur, 'details') && !cur.hasAttribute('open') && !el.closest('summary')) {
      return false;
    }
    // A width of the surface (`from`, `upTo`) hides a part with the stylesheet.
    const style = view?.getComputedStyle(cur);
    if (style?.display === 'none' || style?.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

/** In a text from right to left, the first tab is on the right and the arrow keys change sides. */
export function isRightToLeft(el: Element): boolean {
  return el.ownerDocument?.defaultView?.getComputedStyle(el).direction === 'rtl';
}

/** The element with the focus on the page, also inside a shadow root. Null when no element has it. */
export function getFocusedElement(root: Element, doc: Document): Element | null {
  // A closed shadow root around the surface tells only the surface itself what has the focus.
  let active = getActiveElementInRoot(root, doc) ?? doc.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active === doc.body || active === doc.documentElement ? null : active;
}

// ---------------------------------------------------------------- the place of a person in a text

/** The selection of the page, or of the shadow root around `el` in a browser that has one there. */
export function getSelectionAround(el: Element, doc: Document): Selection | null {
  const rootNode = el.getRootNode() as Document | (ShadowRoot & { getSelection?: () => Selection | null });
  return rootNode.getSelection?.() ?? doc.getSelection();
}

/** Some letters that the person selected in an element. `from` can be after `to`. */
interface Selected {
  readonly from: number;
  readonly to: number;
  readonly letters: string;
  /** The text before them. */
  readonly before: string;
}

function readSelected(el: Element, selection: Selection | null): Selected | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode || !el.contains(anchorNode) || !el.contains(focusNode)) {
    return null;
  }
  const placeOf = (node: Node, offset: number): number => {
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    range.setEnd(node, offset);
    return range.toString().length;
  };
  const [from, to] = [placeOf(anchorNode, anchorOffset), placeOf(focusNode, focusOffset)];
  const [start, end] = [Math.min(from, to), Math.max(from, to)];
  const text = el.textContent;
  // A picture has no letters.
  return start === end ? null : { from, to, letters: text.slice(start, end), before: text.slice(0, start) };
}

/**
 * How far the selected letters moved in the new text. Null when they are gone. The signs of a bold
 * text, for example, leave the text when its end arrives. When the same letters are there more than
 * one time, their number stays the same.
 */
function findMove({ letters, before }: Selected, text: string): number | null {
  if (text.startsWith(before + letters)) {
    return 0;
  }
  const count = before.split(letters).length;
  const parts = text.split(letters);
  return parts.length > count ? parts.slice(0, count).join(letters).length - before.length : null;
}

/** The place in the document of a letter of `el`, or of the end of the letter before it. */
function findLetter(el: Element, place: number, isEnd: boolean): readonly [Node, number] {
  const texts = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  let left = place;
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    const { length } = text as Text;
    if (left < length || (isEnd && left === length)) {
      return [text, left];
    }
    left -= length;
  }
  return [el, el.childNodes.length];
}

/**
 * Remember which link of `el` has the focus and which letters the person selected. The result gives
 * both back after a change that made new elements for the same link or for the same letters.
 */
export function holdPlace(el: Element, doc: Document): () => void {
  const active = getActiveElementInRoot(el, doc);
  const link = active && hasTag(active, 'a') && el.contains(active) ? active : null;
  /** More than one link can have the same address. */
  const listSame = (): HTMLElement[] =>
    Array.from(el.querySelectorAll('a')).filter(
      (other) => other.getAttribute('href') === link?.getAttribute('href'),
    );
  const index = link ? listSame().indexOf(link as HTMLElement) : -1;
  const selection = getSelectionAround(el, doc);
  const selected = readSelected(el, selection);

  return () => {
    if (link && !el.contains(link)) {
      listSame()[index]?.focus({ preventScroll: true });
    }
    if (!selection || !selected || readSelected(el, selection)?.letters === selected.letters) {
      return;
    }
    const { from, to } = selected;
    const move = findMove(selected, el.textContent);
    if (move !== null) {
      selection.setBaseAndExtent(
        ...findLetter(el, from + move, from > to),
        ...findLetter(el, to + move, to > from),
      );
    }
  };
}
