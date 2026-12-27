// A small DOM helper: `h` makes elements, and `morph` changes a live tree into a new one without a rebuild.
// An element with `data-k` keeps its identity. An element with `data-own` belongs to another part of the page, so `morph` never changes it.

export type Child = Node | string | number | null | undefined | false | readonly Child[];
export type Props = Readonly<Record<string, unknown>>;
type Handler = (event: Event) => void;

const SVG = 'http://www.w3.org/2000/svg';
const handlers = new WeakMap<Element, Map<string, Handler>>();

function listen(el: Element, type: string, fn: Handler): void {
  let own = handlers.get(el);
  if (!own) handlers.set(el, (own = new Map()));
  if (!own.has(type)) el.addEventListener(type, (event) => handlers.get(el)?.get(type)?.(event));
  own.set(type, fn);
}

function apply(el: HTMLElement | SVGElement, name: string, value: unknown): void {
  if (name.startsWith('on') && typeof value === 'function') {
    listen(el, name.slice(2), value as Handler);
  } else if (name === 'style' && typeof value === 'object' && value !== null) {
    for (const [key, part] of Object.entries(value)) {
      if (part !== undefined && part !== null) el.style.setProperty(key, String(part));
    }
  } else if (name === 'value' || name === 'checked' || name === 'selected') {
    (el as unknown as Record<string, unknown>)[name] = value;
    if (name === 'checked' || name === 'selected') el.toggleAttribute(name, value === true);
  } else if (name.startsWith('aria-')) {
    if (value !== undefined && value !== null) el.setAttribute(name, String(value));
  } else if (value === true) {
    el.setAttribute(name, '');
  } else if (value !== false && value !== undefined && value !== null) {
    el.setAttribute(name, String(value));
  }
}

function append(el: Element, child: Child): void {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) for (const part of child as readonly Child[]) append(el, part);
  else el.append(child instanceof Node ? child : String(child));
}

export function h(tag: string, props?: Props | null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  append(el, children);
  // After the children, because a select needs its options before it can take a value.
  for (const [name, value] of Object.entries(props ?? {})) apply(el, name, value);
  return el;
}

export function s(tag: string, props?: Props | null, ...children: Child[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(props ?? {})) apply(el, name, value);
  append(el, children);
  return el;
}

const keyOf = (node: Node | null): string | null => (node instanceof Element ? node.getAttribute('data-k') : null);
const same = (a: Node, b: Node): boolean => a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);

export function morph(live: Element, next: Element): void {
  if (live.hasAttribute('data-own') && next.hasAttribute('data-own')) return;
  for (const { name } of [...live.attributes]) {
    if (name !== 'style' && !next.hasAttribute(name)) live.removeAttribute(name);
  }
  for (const { name, value } of [...next.attributes]) {
    if (name !== 'style' && live.getAttribute(name) !== value) live.setAttribute(name, value);
  }
  const from = live as HTMLElement,
    to = next as HTMLElement;
  if (from.style.cssText !== to.style.cssText) from.style.cssText = to.style.cssText;

  const wanted = handlers.get(next),
    own = handlers.get(live);
  if (own) for (const type of [...own.keys()]) if (!wanted?.has(type)) own.set(type, () => undefined);
  if (wanted) for (const [type, fn] of wanted) listen(live, type, fn);

  morphChildren(live, next);

  if (live instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    if (live.checked !== next.checked) live.checked = next.checked;
    if (live.type !== 'file' && live.value !== next.value) live.value = next.value;
  } else if (live instanceof HTMLTextAreaElement && next instanceof HTMLTextAreaElement) {
    if (live.value !== next.value) live.value = next.value;
  } else if (live instanceof HTMLSelectElement && next instanceof HTMLSelectElement) {
    if (live.value !== next.value) live.value = next.value;
  }
}

function morphChildren(live: Element, next: Element): void {
  const wanted = new Set<string>();
  for (const child of next.childNodes) {
    const key = keyOf(child);
    if (key !== null) wanted.add(key);
  }
  const keyed = new Map<string, ChildNode>();
  for (const child of [...live.childNodes]) {
    const key = keyOf(child);
    if (key === null) continue;
    // First remove what goes away, so that the elements that stay never move.
    if (wanted.has(key)) keyed.set(key, child);
    else child.remove();
  }
  let at: ChildNode | null = live.firstChild;
  for (const child of [...next.childNodes]) {
    const key = keyOf(child);
    const match: ChildNode | null = key !== null ? (keyed.get(key) ?? null) : at !== null && keyOf(at) === null ? at : null;
    if (match && same(match, child)) {
      if (match === at) at = at.nextSibling;
      else live.insertBefore(match, at);
      if (match instanceof Element) morph(match, child as Element);
      else if (match.nodeValue !== child.nodeValue) match.nodeValue = child.nodeValue;
    } else {
      live.insertBefore(child, at);
    }
  }
  while (at) {
    const rest: ChildNode | null = at.nextSibling;
    at.remove();
    at = rest;
  }
}

/** Fills an empty root the first time, and changes it after that. */
export function render(root: Element, ...children: Child[]): void {
  const next = root.cloneNode(false) as Element;
  append(next, children);
  morphChildren(root, next);
}
