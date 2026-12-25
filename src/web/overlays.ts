import {
  getFocusables,
  getFocusedElement,
  isHtmlElementNode,
  isRendered,
  isRightToLeft,
  isTextInputLike,
  placeChildren,
} from './dom.js';
import { setAttrIfChanged } from './security.js';

/**
 * The dialogs, menus, popovers and hints of one surface.
 *
 * The panels do not live at their place in the tree. They live in a layer that shares one grid cell
 * with the content of the surface. So a panel can never leave the frame of the surface: the frame
 * grows with it, and nothing of the host is covered (rule 4 of `RendererRulesV1`).
 */
export interface Overlay {
  /** The place in the tree. It holds the anchor. */
  readonly place: HTMLElement;
  readonly panel: HTMLElement;
  kind: string;
  /** What the host says. */
  open: boolean;
  /** Open, and the place is on the screen too. A closed tab hides its overlays. */
  shown: boolean;
  /** A later overlay is above an earlier one. */
  order: number;
  /** The element that had the focus when the overlay opened. */
  returnTo: HTMLElement | null;
  /** The overlay that held this element. A draw can remove the element from it. */
  openedFrom: Overlay | null;
}

export interface OverlayStack {
  readonly layer: HTMLElement;
  add(place: HTMLElement): Overlay;
  remove(overlay: Overlay): void;
  /** The overlay on the screen that holds this element. */
  holding(el: Element | null): Overlay | null;
  /** Show and hide the panels after a draw, and move the focus with them. */
  settle(draw: DrawFocus): void;
  /** The controls that the keyboard reaches now, in reading order. A panel comes after its anchor. */
  focusables(): HTMLElement[];
  /** Keep the Tab key in the topmost dialog, and lead it from an anchor into its panel and out. */
  moveTab(ev: KeyboardEvent): void;
  /**
   * The elements from `el` to the edge of the surface. After a panel comes its place in the tree, and
   * nothing behind the topmost dialog is on this path.
   */
  pathFrom(el: Element): Element[];
  /** The panels on the screen that belong to a part of the tree. */
  panelsOf(el: Element): HTMLElement[];
  destroy(): void;
}

export interface DrawFocus {
  /** The element with the focus before the draw. Null when no element had it. */
  readonly before: Element | null;
  /** The overlay that held `before` at that time. The draw can have removed the element itself. */
  readonly within: Overlay | null;
  /**
   * What can take the focus now. `nothing` while the person works in another part of the page, and
   * `dialog` when a press there opened this surface.
   */
  readonly mayTake: 'nothing' | 'dialog' | 'all';
  /** The fields that ask for the focus, because they are on the screen for the first time. */
  readonly takeFields: () => readonly HTMLElement[];
}

/** The panels on the screen, from the bottom to the top. */
interface Stack {
  /** The topmost dialog. */
  readonly dialog: Overlay | null;
  /** The person can use these: all of them, or only the topmost dialog and what opened from it. */
  readonly reach: readonly Overlay[];
  /** The panels behind the dialog. */
  readonly behind: readonly Overlay[];
}

function lastOf<T>(items: readonly T[], matches: (item: T) => boolean): T | null {
  for (let i = items.length - 1; i >= 0; i--) {
    if (matches(items[i]!)) {
      return items[i]!;
    }
  }
  return null;
}

/** `a` comes before `b` in the document, or it is around `b`. */
const isBefore = (a: Element, b: Element): boolean =>
  (b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;

const isModal = (overlay: Overlay): boolean => overlay.kind === 'dialog';

const AUTOFOCUS_SELECTOR = '[data-as-autofocus="true"]';
/** The space between an anchor and its panel, in pixels. */
const PANEL_DISTANCE = 4;

export function createOverlayStack(
  root: HTMLElement,
  content: HTMLElement,
  /** The width of the surface changed, so another set of panels can be on the screen. */
  onResize: () => void,
): OverlayStack {
  const doc = root.ownerDocument;
  const overlays = new Set<Overlay>();
  let opened: Overlay[] = [];
  let closed: Overlay[] = [];
  let lastOrder = 0;
  let stopWatching: (() => void) | null = null;

  const layer = doc.createElement('div');
  layer.className = 'as-overlay-layer';
  layer.hidden = true;

  const activeElement = () => getFocusedElement(root, doc);
  const shownOverlays = (): Overlay[] =>
    Array.from(overlays)
      .filter((overlay) => overlay.shown)
      .sort((a, b) => a.order - b.order);

  const readStack = (): Stack => {
    const shown = shownOverlays();
    const dialog = lastOf(shown, isModal);
    if (!dialog) {
      return { dialog, reach: shown, behind: [] };
    }
    // A panel is above the dialog only when it opened from the dialog, or from such a panel.
    const reach = [dialog];
    for (let i = 0; i < reach.length; i++) {
      const { panel } = reach[i]!;
      reach.push(...shown.filter((other) => !reach.includes(other) && panel.contains(other.place)));
    }
    return {
      dialog,
      reach: [dialog, ...shown.filter((other) => other !== dialog && reach.includes(other))],
      behind: shown.filter((other) => !reach.includes(other)),
    };
  };

  // -------------------------------------------------------------- show, hide and place

  const refresh = (before: Element | null, within: Overlay | null) => {
    if (overlays.size === 0 && closed.length === 0) {
      return;
    }
    layer.hidden = false; // A place inside a panel is on the screen only when the layer is.
    const appeared = new Set<Overlay>();
    // A panel can hold the place of another overlay, so a change can need one more pass. The limit is
    // for a panel that takes away the width that it needs, because it adds a scrollbar to the page.
    let changed = true;
    for (let pass = 0; changed && pass <= overlays.size; pass++) {
      changed = false;
      for (const overlay of overlays) {
        const shown = overlay.open && isRendered(overlay.place, root);
        overlay.panel.hidden = !shown;
        if (shown === overlay.shown) {
          continue;
        }
        overlay.shown = shown;
        changed = true;
        if (shown) {
          overlay.order = ++lastOrder;
          appeared.add(overlay);
          opened.push(overlay);
          closed = closed.filter((other) => other !== overlay);
        } else {
          closed.push(overlay);
          opened = opened.filter((other) => other !== overlay);
        }
      }
    }
    for (const overlay of appeared) {
      noteOpener(overlay, before, within);
    }

    const { dialog, reach, behind } = readStack();
    const shown = [...behind, ...reach];
    layer.hidden = shown.length === 0;
    layer.toggleAttribute('data-as-modal', dialog !== null);
    content.toggleAttribute('inert', dialog !== null);
    shown.forEach((overlay, i) => {
      overlay.panel.style.zIndex = String(i + 1);
      overlay.panel.toggleAttribute('inert', behind.includes(overlay));
      if (overlay === dialog) layer.style.setProperty('--as-dialog-order', String(i + 1));
    });
    for (const overlay of Array.from(overlays).sort((a, b) => a.order - b.order)) {
      const { place, panel } = overlay;
      // A screen reader still reads a panel at its place, right after the anchor.
      setAttrIfChanged(place, 'aria-owns', overlay.shown && !isModal(overlay) ? panel.id : null);
      // It also says what changes in the panel, when the overlay or a part around it has `announce`.
      setAttrIfChanged(panel, 'aria-live', place.closest('[aria-live]')?.getAttribute('aria-live'));
    }
    placePanels(shown);
    // Also while a narrow surface hides an open panel. It must come back with the width.
    watchLayout(Array.from(overlays).some(({ open }) => open));
  };

  /** The control that gets the focus back. A panel that closed just now knows its own opener. */
  const noteOpener = (overlay: Overlay, before: Element | null, within: Overlay | null) => {
    overlay.returnTo = within !== overlay && isHtmlElementNode(before) ? before : null;
    overlay.openedFrom = within === overlay ? null : within;
    const seen = new Set([overlay]);
    for (let from = overlay.openedFrom; from && closed.includes(from) && !seen.has(from); ) {
      seen.add(from);
      overlay.returnTo = from.returnTo;
      from = overlay.openedFrom = from.openedFrom;
    }
  };

  const holding = (el: Element | null): Overlay | null =>
    el ? lastOf(shownOverlays(), ({ panel }) => panel.contains(el)) : null;

  /** The size of the surface or the way of the Tab key changed, and no draw did. */
  const refreshNow = () => {
    const active = activeElement();
    refresh(active, holding(active));
  };

  /** Put a panel below its anchor, or above it when there is no space below. */
  const placePanels = (shown: readonly Overlay[]) => {
    const edge = Number.parseFloat(doc.defaultView?.getComputedStyle(content).paddingLeft ?? '') || 0;
    for (const { kind, panel, place } of shown) {
      if (kind === 'dialog') {
        panel.style.removeProperty('margin');
        continue;
      }
      const frame = layer.getBoundingClientRect();
      const anchor = place.getBoundingClientRect();
      const scale = frame.width / layer.offsetWidth || 1; // A host can draw the surface smaller.
      const toFrame = (x: number, y: number) => ({
        x: (x - frame.left) / scale,
        y: (y - frame.top) / scale,
      });
      const start = toFrame(anchor.left, anchor.top);
      const end = toFrame(anchor.right, anchor.bottom);
      const below = end.y + PANEL_DISTANCE;
      const above = start.y - PANEL_DISTANCE - panel.offsetHeight;
      const top = below + panel.offsetHeight <= content.offsetHeight || above < 0 ? below : above;
      const left = Math.min(
        isRightToLeft(place) ? end.x - panel.offsetWidth : start.x,
        layer.offsetWidth - panel.offsetWidth - edge,
      );
      panel.style.margin = `${Math.max(0, top)}px 0 0 ${Math.max(edge, left)}px`;
    }
  };

  /**
   * An anchor moves when the content gets another size, or when something scrolls: a row of the
   * surface, or the page around a dialog that stays in view.
   */
  const watchLayout = (needed: boolean) => {
    if (!needed) {
      stopWatching?.();
      stopWatching = null;
      return;
    }
    if (stopWatching) {
      return;
    }
    const Observer = doc.defaultView?.ResizeObserver;
    const observer = Observer
      ? new Observer(() => {
          refreshNow();
          opened = []; // A new width can show a panel again. That is no reason to move the focus.
          onResize();
        })
      : null;
    observer?.observe(content);
    const onScroll = () => placePanels(shownOverlays());
    // A scroll event inside a shadow root does not reach the document.
    const places = new Set<Node>([doc, root.getRootNode()]);
    for (const place of places) place.addEventListener('scroll', onScroll, true);
    doc.addEventListener('keydown', onPageKey, true);
    root.addEventListener('focusin', onEnter);
    stopWatching = () => {
      observer?.disconnect();
      for (const place of places) place.removeEventListener('scroll', onScroll, true);
      doc.removeEventListener('keydown', onPageKey, true);
      root.removeEventListener('focusin', onEnter);
    };
  };

  // A press beside a dialog must not take the focus out of it.
  const onLayerPress = (ev: MouseEvent) => {
    if (ev.target === layer) {
      ev.preventDefault();
    }
  };
  layer.addEventListener('mousedown', onLayerPress);

  // -------------------------------------------------------------- focus

  const canFocus = (el: Element | null | undefined): el is HTMLElement =>
    isHtmlElementNode(el) &&
    el.isConnected &&
    isRendered(el, root) &&
    el.closest('[inert]') === null &&
    (el as HTMLButtonElement).disabled !== true;

  const firstFocus = ({ panel }: Overlay): HTMLElement =>
    Array.from(panel.querySelectorAll(AUTOFOCUS_SELECTOR)).find(canFocus) ??
    getFocusables(panel, root)[0] ??
    panel;

  /** The opener can be gone too, for example a menu item. Then its own opener is next. */
  const findReturn = (overlay: Overlay): HTMLElement | null => {
    const seen = new Set<Overlay>();
    for (let next: Overlay | null = overlay; next && !seen.has(next); next = next.openedFrom) {
      seen.add(next);
      const target = [next.returnTo, ...getFocusables(next.place, root)].find(canFocus);
      if (target) {
        return target;
      }
    }
    return null;
  };

  const findFocus = (
    { before, within, mayTake }: DrawFocus,
    fields: readonly HTMLElement[],
  ): HTMLElement | null => {
    const { dialog, reach } = readStack();
    // Only a dialog takes the focus from a field that the person types in. The rows of a combobox
    // open in a popover, for example, and the next letter must still go to its field.
    const next = lastOf(
      reach,
      (overlay) =>
        opened.includes(overlay) &&
        overlay.kind !== 'hint' &&
        (isModal(overlay) || !isTextInputLike(before)),
    );
    if (next && (dialog || mayTake === 'all')) {
      return firstFocus(next);
    }
    if (mayTake !== 'all') {
      return null;
    }
    // A field asks for the focus only one time, so it comes before the opener of a closed panel.
    const field = fields.find(canFocus);
    if (field) {
      return field;
    }
    const left = closed
      .filter((overlay) => overlay === within || (before === null && isModal(overlay)))
      .sort((a, b) => a.order - b.order)[0];
    if (left) {
      return findReturn(left) ?? (dialog ? firstFocus(dialog) : null);
    }
    if (before === null) {
      return null;
    }
    if (canFocus(before)) {
      // An element that moves from one container to another one loses the focus in some browsers.
      return activeElement() === null ? before : null;
    }
    const active = activeElement();
    if (active !== before && root.contains(active) && canFocus(active)) {
      return null; // The draw put a new element in the place of the old one, and it has the focus.
    }
    // The control is gone, or it is out of reach under a dialog. With no focus in the panel, the
    // surface would not hear the Escape key any more.
    const home = dialog ?? (within?.shown ? within : null);
    return home && firstFocus(home);
  };

  // -------------------------------------------------------------- the way of the Tab key

  /** The panel that holds `el`, or the content of the surface. */
  const partOf = (el: Element): HTMLElement =>
    shownOverlays().find(({ panel }) => panel.contains(el))?.panel ?? content;

  /**
   * The controls of a part in reading order. Each part stands before its own controls, and a panel
   * comes right after its anchor.
   */
  const readingOrder = (part: HTMLElement, panels: readonly Overlay[]): HTMLElement[] => {
    const controls = getFocusables(part, root);
    const after = new Map<HTMLElement, HTMLElement[]>();
    const inside = panels.filter(({ place }) => part.contains(place));
    for (const { panel, place } of inside.sort((a, b) => (isBefore(a.place, b.place) ? -1 : 1))) {
      const anchor = lastOf(controls, (el) => place.contains(el) || isBefore(el, place)) ?? part;
      after.set(anchor, [...(after.get(anchor) ?? []), ...readingOrder(panel, panels)]);
    }
    return [part, ...controls].flatMap((el) => [el, ...(after.get(el) ?? [])]);
  };

  const readAll = (): HTMLElement[] => {
    const { dialog, reach } = readStack();
    return readingOrder(dialog?.panel ?? content, reach);
  };
  const isStop = (el: HTMLElement): boolean => partOf(el) !== el;
  const focusables = (): HTMLElement[] => readAll().filter(isStop);

  const findStop = (active: Element, step: 1 | -1): HTMLElement | null => {
    const all = readAll();
    let at = all.indexOf(active as HTMLElement);
    const isListed = at !== -1;
    if (!isListed) {
      // The focus is on a text or a row between the controls.
      const part = partOf(active);
      const last = lastOf(all, (el) => partOf(el) === part && isBefore(el, active));
      at = last ? all.indexOf(last) : -1;
    }
    return step === 1
      ? (all.slice(at + 1).find(isStop) ?? null)
      : lastOf(all.slice(0, isListed ? at : at + 1), isStop);
  };

  /**
   * The Tab key that can bring the focus into the surface now, because the focus was not in it. The
   * browser moves the focus after the event and before the next timer.
   */
  let entry: KeyboardEvent | null = null;
  const onPageKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'Tab') return;
    entry = root.contains(activeElement()) ? null : ev;
    setTimeout(() => {
      if (entry === ev) entry = null;
    }, 0);
  };

  /**
   * The panels are behind the content in the document. So the browser comes into the surface at a
   * control that is not the first or the last one in reading order.
   *
   * With no focus on the page, the browser goes on from the last press of the pointer or from a
   * control that is gone. That can be in the middle of the surface, and then its choice is right.
   */
  const onEnter = (ev: FocusEvent) => {
    if (!entry || entry.defaultPrevented) return;
    const { shiftKey } = entry;
    entry = null;
    const last = (stops: HTMLElement[]) => stops[shiftKey ? stops.length - 1 : 0];
    if (ev.target !== last(getFocusables(root))) return;
    const stop = last(focusables());
    if (stop !== ev.target) stop?.focus();
  };

  /** The next stop is outside the surface, and the other parts of it are not on the way. */
  const leaveSurface = (active: Element) => {
    const part = partOf(active);
    for (const other of [content, ...shownOverlays().map(({ panel }) => panel)]) {
      if (other !== part) other.toggleAttribute('inert', true);
    }
    setTimeout(refreshNow, 0);
  };

  return {
    layer,

    add(place) {
      const panel = doc.createElement('div');
      panel.className = 'as-overlay-panel';
      panel.hidden = true;
      const overlay: Overlay = {
        place, panel, kind: 'popover', open: false, shown: false, order: 0,
        returnTo: null, openedFrom: null,
      };
      overlays.add(overlay);
      layer.appendChild(panel);
      return overlay;
    },

    remove(overlay) {
      overlays.delete(overlay);
      if (overlay.shown) {
        overlay.shown = false;
        closed.push(overlay);
      }
      for (const other of overlays) {
        if (other.openedFrom !== overlay) continue;
        other.returnTo = overlay.returnTo;
        other.openedFrom = overlay.openedFrom;
      }
    },

    holding,

    settle(draw) {
      refresh(draw.before, draw.within);
      if (!root.isConnected && overlays.size > 0) {
        return; // Nothing can take the focus yet. The next call gives it to the same panels.
      }
      const fields = root.isConnected ? draw.takeFields() : [];
      const target = draw.mayTake === 'nothing' ? null : findFocus(draw, fields);
      opened = [];
      closed = [];
      placeChildren(layer, Array.from(overlays, ({ panel }) => panel), activeElement());
      if (target?.isConnected && target !== activeElement()) {
        target.focus();
      }
    },

    focusables,

    moveTab(ev) {
      const { dialog, reach } = readStack();
      const active = activeElement();
      if (reach.length === 0 || !active || !root.contains(active)) {
        return;
      }
      const next = findStop(active, ev.shiftKey ? -1 : 1);
      if (next && partOf(next) === partOf(active)) {
        return; // The browser finds this one by itself.
      }
      if (!next && !dialog) {
        leaveSurface(active);
        return;
      }
      ev.preventDefault();
      const list = focusables();
      (next ?? (ev.shiftKey ? list[list.length - 1] : list[0]) ?? dialog?.panel)?.focus();
    },

    pathFrom(el) {
      const { dialog, reach } = readStack();
      const path: Element[] = [];
      const isInReach = !dialog || reach.some(({ panel }) => panel.contains(el));
      for (let at: Element | null = isInReach ? el : dialog.panel; at && at !== root; ) {
        path.push(at);
        const overlay = reach.find(({ panel }) => panel === at);
        if (overlay) path.push(overlay.place);
        if (overlay && overlay === dialog) break;
        at = (overlay?.place ?? at).parentElement;
      }
      return path;
    },

    panelsOf(el) {
      const parts: Element[] = [el];
      for (const { panel, place } of shownOverlays()) {
        if (parts.some((part) => part.contains(place))) parts.push(panel);
      }
      return parts.slice(1) as HTMLElement[];
    },

    destroy() {
      watchLayout(false);
      layer.removeEventListener('mousedown', onLayerPress);
      overlays.clear();
    },
  };
}
