// Draws the 29 primitives of the contract for the catalogue. The package renderer replaces this folder when it is on the main branch.
// It holds no product name and no colour value: each look comes from the `--as-*` tokens in preview.css.
import type {
  ActorV1,
  LockV1,
  PlaceV1,
  PlacementV1,
  PrimitiveNameV1,
  PrimitivesV1,
  ShapeV1,
  ToneV1,
} from '../../../src/contracts/index.js';
import { h, s, type Child } from '../dom.js';
import { ICON_PATHS } from './icons.js';
import { inline, markdown, mayOpen } from './markdown.js';
import { statusMeta, type StatusShape } from './statuses.js';

export type Handlers = Readonly<Record<string, (value: unknown) => void>>;
export interface Drawn<T extends PrimitiveNameV1 = PrimitiveNameV1> {
  readonly type: T;
  readonly key?: string | undefined;
  /** The name for a screen reader. A field also shows it. */
  readonly name?: string | undefined;
  /** The surface or the page around it. Two groups of radio buttons with the same name in one document would be one group. */
  readonly scope?: string | undefined;
  readonly on: Handlers;
  readonly children: readonly HTMLElement[];
  readonly place?: PlacementV1 | undefined;
}

let assets: (ref: string) => string | null = () => null;
/** The host turns an asset id into an address. Null: the asset is not available. */
export const setAssets = (resolve: (ref: string) => string | null): void => void (assets = resolve);

let copy: (text: string) => void = () => undefined;
/** The shell copies, and a surface never sees the clipboard. */
export const setCopy = (fn: (text: string) => void): void => void (copy = fn);

// ---------------------------------------------------------------- marks

const SHAPES: Readonly<Record<StatusShape, () => SVGElement>> = {
  dot: () => s('circle', { cx: 6, cy: 6, r: 4, class: 'fill' }),
  hollow: () => s('circle', { cx: 6, cy: 6, r: 3.5 }),
  half: () => s('g', null, s('circle', { cx: 6, cy: 6, r: 3.75 }), s('path', { d: 'M6 2.25a3.75 3.75 0 0 1 0 7.5z', class: 'fill' })),
  diamond: () => s('path', { d: 'M6 1.2 10.8 6 6 10.8 1.2 6z', class: 'fill' }),
  check: () => s('path', { d: 'M2 6.4 4.8 9.2 10 3.4' }),
  cross: () => s('path', { d: 'm2.8 2.8 6.4 6.4m0-6.4L2.8 9.2' }),
  minus: () => s('path', { d: 'M2.4 6h7.2' }),
  square: () => s('rect', { x: 2.5, y: 2.5, width: 7, height: 7, rx: 1, class: 'fill' }),
  triangle: () => s('path', { d: 'M6 1.6 11 10.4H1z', class: 'fill' }),
  // The live sign of work: a quiet track, and an arc that turns.
  ring: () => s('g', null, s('circle', { cx: 6, cy: 6, r: 4.75, class: 'track' }), s('path', { d: 'M6 1.25A4.75 4.75 0 0 1 10.75 6' })),
  warning: () => s('path', { d: 'M6 1.2 11.2 10.6H.8zM6 4.8v2.4M6 8.9h.01' }),
  question: () => s('path', { d: 'M6 1a5 5 0 1 0 0 10A5 5 0 0 0 6 1zM4.7 4.8a1.35 1.35 0 0 1 2.6.45c0 .9-1.3 1.1-1.3 1.85M6 8.7h.01' }),
};

/** A small mark carries the colour, and its shape carries the same meaning without the colour. */
export const mark = (shape: StatusShape, tone: ToneV1): HTMLElement =>
  h('span', { class: 'as-mark', 'data-tone': tone, 'data-shape': shape, 'aria-hidden': 'true' }, s('svg', { viewBox: '0 0 12 12' }, SHAPES[shape]()));

export const icon = (name: string, tone?: ToneV1): HTMLElement =>
  h(
    'span',
    { class: 'as-icon', 'data-tone': tone, 'aria-hidden': 'true' },
    s('svg', { viewBox: '0 0 16 16' }, s('path', { d: Object.hasOwn(ICON_PATHS, name) ? ICON_PATHS[name as keyof typeof ICON_PATHS] : ICON_PATHS.circle })),
  );

// ---------------------------------------------------------------- keyboard

const items = (root: Element): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-rove]')];

/** Arrow keys, Home, End and type-to-find in one list, row of tabs or tree. */
function rove(event: Event): void {
  const key = (event as KeyboardEvent).key;
  const root = event.currentTarget as HTMLElement;
  const all = items(root),
    at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  let to = -1;
  if (key === 'ArrowDown' || key === 'ArrowRight') to = Math.min(at + 1, all.length - 1);
  else if (key === 'ArrowUp' || key === 'ArrowLeft') to = Math.max(at - 1, 0);
  else if (key === 'Home') to = 0;
  else if (key === 'End') to = all.length - 1;
  else if (/^\S$/.test(key) && root.dataset['find'] !== undefined) {
    to = all.findIndex((el, i) => i > at && el.textContent?.trim().toLowerCase().startsWith(key.toLowerCase()));
  }
  if (to < 0) return;
  event.preventDefault();
  all[to]?.focus();
}

/** Tab stays in an open dialog, and goes from its last control to its first one. */
function keepInside(event: KeyboardEvent): void {
  const dialog = (event.currentTarget as HTMLElement).querySelector('.as-overlay-panel');
  const stops = [...(dialog?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]') ?? [])];
  const edge = event.shiftKey ? stops[0] : stops.at(-1),
    at = document.activeElement;
  if (!dialog?.contains(at) || at === edge || (event.shiftKey && at === dialog)) {
    event.preventDefault();
    (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
  }
}

const onEnter = (fn: () => void) => (event: Event) => {
  const key = (event as KeyboardEvent).key;
  if ((key === 'Enter' || key === ' ') && event.target === event.currentTarget) {
    event.preventDefault();
    fn();
  }
};

// ---------------------------------------------------------------- helpers

const lockNote = (lock: LockV1): Child =>
  lock.locked && lock.reason ? h('span', { class: 'as-note' }, icon('lock'), h('span', null, lock.reason)) : null;

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join('')
    .toUpperCase();

/** One of eight quiet colours. The same id always gets the same one. */
export const participant = (id: string): number => ([...id].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7) % 8) + 1;

const box = (shape: ShapeV1 | undefined): { x: number; y: number; w: number; h: number } =>
  shape?.kind === 'box' ? shape : shape?.kind === 'point' ? { x: shape.x, y: shape.y, w: 0, h: 0 } : { x: 0, y: 0, w: 1, h: 1 };
const shapeOf = (place: PlaceV1): ShapeV1 | undefined => (place.kind === 'region' ? place.shape : place.kind === 'time' ? place.shape : undefined);
const percent = (part: number): string => `${Math.round(part * 10000) / 100}%`;

export const count = (value: number): string => new Intl.NumberFormat('en-GB').format(value);

export function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const [hours, minutes, seconds] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  if (hours > 0) return `${hours} h ${minutes} min`;
  return minutes > 0 ? `${minutes} min ${String(seconds).padStart(2, '0')} s` : `${seconds} s`;
}

const clock = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const relative = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
const ago = (ms: number): string => {
  const minutes = Math.round(ms / 60000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
  return Math.abs(minutes) < 60 * 36 ? relative.format(Math.round(minutes / 60), 'hour') : relative.format(Math.round(minutes / 1440), 'day');
};

export function timeText(props: PrimitivesV1['time'], now: number): string {
  if (props.ms !== undefined) return duration(props.ms);
  if (props.since) return duration(now - Date.parse(props.since));
  if (props.until) return Date.parse(props.until) > now ? `${duration(Date.parse(props.until) - now)} left` : 'Time is over';
  if (!props.at) return 'No time';
  const at = Date.parse(props.at);
  const parts = { clock: clock.format(at), relative: ago(at - now) };
  return props.style === 'both' ? `${parts.clock}, ${parts.relative}` : parts[props.style ?? 'clock'];
}

/** Clocks and countdowns change in place, once a second, with no new drawing around them. */
export function tick(root: ParentNode, now: number): void {
  for (const el of root.querySelectorAll<HTMLElement>('time[data-runs]')) {
    const text = timeText(JSON.parse(el.dataset['runs'] ?? '{}') as PrimitivesV1['time'], now);
    if (el.textContent !== text) el.textContent = text;
  }
}

// ---------------------------------------------------------------- the 29 primitives

type Draw = { readonly [T in PrimitiveNameV1]: (props: PrimitivesV1[T], node: Drawn) => HTMLElement };

const DRAW: Draw = {
  stack: ({ direction = 'column', gap = 'medium', align, wrap, scroll }, { children, name }) =>
    h(
      'div',
      { class: 'as-stack', 'data-direction': direction, 'data-gap': gap, 'data-align': align, 'data-wrap': wrap, 'data-scroll': scroll, role: name ? 'group' : null, 'aria-label': name },
      children,
    ),

  grid: ({ columns, minWidth = 'medium', gap = 'medium' }, { children }) =>
    h('div', { class: 'as-grid', 'data-gap': gap, 'data-min': columns ? null : minWidth, style: columns ? { '--columns': columns } : {} }, children),

  list: ({ role = 'list', selection = 'none', selected = [], movable = false }, { children, on, name, key }) => {
    const picks = selection !== 'none',
      ids = children.map((child, i) => child.dataset['row'] ?? String(i));
    const pick = (id: string): void => {
      const has = selected.includes(id);
      on['select']?.(selection === 'one' ? [id] : has ? selected.filter((x) => x !== id) : [...selected, id]);
    };
    const move = (id: string, by: number): void => {
      const rest = ids.filter((x) => x !== id),
        to = Math.min(rest.length, Math.max(0, ids.indexOf(id) + by));
      on['move']?.({ id, before: rest[to] ?? null, to: key ?? 'list' });
    };
    const first = Math.max(0, ids.findIndex((id) => selected.includes(id)));
    const row = role === 'menu' ? 'menuitem' : role === 'tree' ? 'treeitem' : picks ? 'option' : role === 'feed' ? 'article' : 'listitem';
    return h(
      'div',
      {
        class: 'as-list',
        role: role === 'options' || (role === 'list' && picks) ? 'listbox' : role === 'feed' ? 'feed' : role,
        'aria-label': name,
        'aria-multiselectable': selection === 'many' ? 'true' : null,
        'data-find': true,
        onkeydown: rove,
      },
      children.length === 0 ? h('p', { class: 'as-empty' }, 'Nothing here yet.') : null,
      children.map((child, i) => {
        const id = ids[i] ?? '',
          chosen = selected.includes(id);
        return h(
          'div',
          {
            class: 'as-item',
            'data-k': id,
            role: row,
            'data-rove': picks || movable,
            tabindex: picks || movable ? (i === first ? 0 : -1) : null,
            'aria-selected': picks ? chosen : null,
            onclick: picks ? () => pick(id) : null,
            onkeydown: (event: Event) => {
              const e = event as KeyboardEvent;
              if (movable && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                e.preventDefault();
                e.stopPropagation();
                move(id, e.key === 'ArrowUp' ? -1 : 1);
              } else if (picks) onEnter(() => pick(id))(e);
            },
            draggable: movable ? 'true' : null,
            ondragstart: (event: Event) => (event as DragEvent).dataTransfer?.setData('text/plain', id),
            ondragover: (event: Event) => movable && event.preventDefault(),
            ondrop: (event: Event) => {
              event.preventDefault();
              const from = (event as DragEvent).dataTransfer?.getData('text/plain');
              if (movable && from && from !== id && ids.includes(from)) move(from, ids.indexOf(id) - ids.indexOf(from));
            },
          },
          picks ? h('span', { class: 'as-tick' }, chosen ? mark('check', 'info') : null) : null,
          h('div', { class: 'as-item-body' }, child),
          movable ? h('span', { class: 'as-handle', title: 'Drag, or press Alt and an arrow key' }, icon('move')) : null,
        );
      }),
    );
  },

  card: ({ selected, tone }, { children, on, name }) =>
    h(
      'div',
      {
        class: 'as-card',
        'aria-label': name,
        'data-selected': selected,
        ...(on['press']
          ? { role: 'button', tabindex: 0, 'aria-pressed': selected === true, onclick: () => on['press']?.(null), onkeydown: onEnter(() => on['press']?.(null)) }
          : {}),
      },
      tone ? h('span', { class: 'as-card-mark' }, mark('dot', tone)) : null,
      h('div', { class: 'as-stack', 'data-gap': 'small' }, children),
    ),

  group: ({ label, level = 3, combobox }, { children, on }) =>
    h(
      'section',
      {
        class: 'as-group',
        'aria-label': label,
        onkeydown: combobox
          ? (event: Event) => {
              const e = event as KeyboardEvent;
              if (e.key === 'Escape') on['cancel']?.(null);
              if (e.key !== 'ArrowDown' || !(e.target instanceof HTMLInputElement)) return;
              e.preventDefault();
              items(e.currentTarget as Element)[0]?.focus();
            }
          : null,
      },
      label ? h(`h${level}`, { class: 'as-heading' }, label) : null,
      children,
    ),

  tabs: ({ items: tabs, active }, { children, on, name }) => {
    const at = Math.max(0, tabs.findIndex((tab) => tab.id === active));
    return h(
      'div',
      { class: 'as-tabs' },
      h(
        'div',
        { class: 'as-tablist', role: 'tablist', 'aria-label': name, onkeydown: rove },
        tabs.map((tab, i) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: 'as-tab',
              'data-k': tab.id,
              'data-rove': true,
              tabindex: i === at ? 0 : -1,
              'aria-selected': i === at,
              onclick: () => on['change']?.(tab.id),
              onfocus: () => tab.id !== active && on['change']?.(tab.id),
            },
            h('span', { class: 'as-tab-face' }, tab.label, tab.count === undefined ? null : h('span', { class: 'as-count' }, count(tab.count))),
          ),
        ),
      ),
      h('div', { role: 'tabpanel', class: 'as-tabpanel', 'aria-label': tabs[at]?.label }, children[at] ?? h('p', { class: 'as-empty' }, 'Nothing here yet.')),
    );
  },

  disclosure: ({ open = false, expandable = true }, { children, on }) =>
    h(
      'div',
      { class: 'as-disclosure' },
      expandable
        ? h(
            'button',
            { type: 'button', class: 'as-disclosure-head', 'aria-expanded': open, onclick: () => on['change']?.(!open) },
            icon(open ? 'chevron-down' : 'chevron-right'),
            children[0],
          )
        : children[0],
      open ? h('div', { class: 'as-disclosure-body' }, children.slice(1)) : null,
    ),

  overlay: ({ kind, open, size = 'normal' }, { children, on, name }) => {
    const close = (): void => on['close']?.(null);
    return h(
      'div',
      {
        class: 'as-overlay',
        'data-kind': kind,
        onkeydown: (event: Event) => {
          if (!open) return;
          const { key } = event as KeyboardEvent;
          if (key === 'Escape') {
            event.preventDefault();
            close();
          } else if (key === 'Tab' && kind === 'dialog') keepInside(event as KeyboardEvent);
        },
      },
      children[0],
      open ? h('div', { class: 'as-backdrop', onclick: close }) : null,
      open
        ? h(
            'div',
            {
              class: 'as-overlay-panel',
              role: kind === 'hint' ? 'tooltip' : kind === 'menu' ? 'menu' : 'dialog',
              'aria-label': name,
              'aria-modal': kind === 'dialog' ? 'true' : null,
              'data-size': size,
              'data-takes-focus': kind !== 'hint',
              tabindex: -1,
            },
            children.slice(1),
          )
        : null,
    );
  },

  divider: () => h('hr', { class: 'as-divider' }),

  text: ({ text, role = 'body', tone = 'normal', lines }) =>
    h(
      'div',
      {
        class: 'as-text',
        'data-role': role,
        'data-tone': tone,
        'data-lines': lines !== undefined,
        style: lines === undefined ? {} : { '--lines': lines },
        title: lines === undefined ? null : text,
        role: role === 'title' || role === 'heading' ? 'heading' : null,
        'aria-level': role === 'title' ? 2 : role === 'heading' ? 3 : null,
      },
      text,
    ),

  markdown: ({ text, streaming }) =>
    h('div', { class: 'as-markdown', 'aria-busy': streaming ? 'true' : null }, markdown(text)),

  code: ({ text, language, lines, wrap, copyable }) => {
    const diff = language === 'diff';
    // eslint-disable-next-line no-control-regex
    const rows = text.replace(/\u001b\[[0-9;]*m/g, '').split('\n');
    return h(
      'figure',
      { class: 'as-code', 'data-wrap': wrap, style: lines === undefined ? {} : { '--lines': lines } },
      language || copyable
        ? h(
            'figcaption',
            { class: 'as-code-head' },
            h('span', null, language ?? ''),
            copyable ? iconButton('copy', 'Copy the code', () => copy(text)) : null,
          )
        : null,
      h(
        'pre',
        { tabindex: 0, 'data-lines': lines !== undefined },
        h(
          'code',
          null,
          rows.map((row) => {
            const sign = diff && /^[+-]/.test(row) ? row.charAt(0) : null;
            return h(
              'span',
              { class: 'as-line', 'data-sign': sign },
              diff ? h('span', { class: 'as-sign', 'data-tone': sign === '+' ? 'success' : sign === '-' ? 'danger' : null }, sign ?? ' ') : null,
              `${diff ? row.slice(sign || row.startsWith(' ') ? 1 : 0) : row}\n`,
            );
          }),
        ),
      ),
    );
  },

  image: ({ asset, alt, ratio, fit = 'cover', region, marks = [] }, { on }) => {
    const src = assets(asset);
    if (!src) return missing('image', alt, 'The picture is not available.');
    const area = region ? box(region) : null;
    return h(
      'figure',
      { class: 'as-image', style: ratio ? { 'aspect-ratio': ratio } : {} },
      h('img', {
        src,
        alt,
        'data-fit': fit,
        loading: 'lazy',
        style: area && area.w > 0 ? { 'transform-origin': '0 0', transform: `scale(${1 / area.w}) translate(${percent(-area.x)}, ${percent(-area.y)})` } : {},
      }),
      marks.map((m, i) => {
        const at = box(shapeOf(m.place));
        return h(
          'button',
          {
            type: 'button',
            class: 'as-pin',
            'data-k': m.id,
            'data-box': at.w > 0,
            'data-state': m.state,
            'aria-pressed': m.selected === true,
            'aria-label': `${i + 1}: ${m.label}`,
            title: m.label,
            style: { left: percent(at.x), top: percent(at.y), ...(at.w > 0 ? { width: percent(at.w), height: percent(at.h) } : {}) },
            onclick: () => on['mark']?.(m.id),
          },
          h('span', null, i + 1),
        );
      }),
    );
  },

  icon: ({ icon: glyph, tone }, { name }) => {
    const el = icon(glyph, tone);
    if (!name) return el;
    el.removeAttribute('aria-hidden');
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', name);
    return el;
  },

  media: ({ kind, asset, poster, captions, range }, { name }) => {
    const src = assets(asset);
    if (!src) return missing(kind === 'video' ? 'video' : 'microphone', name ?? 'Recording', 'The recording is not available.');
    const part = range ? `#t=${range.start / 1000},${range.end / 1000}` : '';
    const track = captions ? assets(captions) : null;
    return h(
      kind,
      { class: 'as-media', src: src + part, controls: true, preload: 'metadata', playsinline: true, poster: poster ? assets(poster) : null, 'aria-label': name },
      track ? h('track', { kind: 'captions', srclang: 'en', label: 'English', src: track }) : null,
    );
  },

  badge: ({ value, tone, max }) =>
    h(
      'span',
      { class: 'as-badge' },
      tone ? mark('dot', tone) : null,
      typeof value === 'number' ? (max !== undefined && value > max ? `${count(max)}+` : count(value)) : value,
    ),

  status: ({ kind, value, attention, label = true, text, tone }) => {
    const meta = statusMeta(kind, value),
      word = text ?? meta.label,
      extra = attention && attention !== 'none' ? statusMeta('attention', attention) : null;
    return h(
      'span',
      { class: 'as-status', role: label ? null : 'img', 'aria-label': label ? null : word },
      mark(meta.shape, tone ?? meta.tone),
      label ? h('span', null, word) : null,
      extra ? [mark(extra.shape, extra.tone), h('span', null, extra.label)] : null,
    );
  },

  avatar: ({ actor, activity }) => avatar(actor, activity),

  link: ({ label, href }, { on }) =>
    mayOpen(href)
      ? h('a', { class: 'as-link', href, target: '_blank', rel: 'noopener noreferrer', onclick: () => on['open']?.(null) }, label)
      : h('span', { class: 'as-status', title: 'The host does not allow this address' }, icon('lock'), h('span', null, `${label} (address not allowed)`)),

  progress: ({ done, failed = 0, total, unit = '', limit, parts, changedAt }, { name }) => {
    const whole = Math.max(total ?? 0, done + failed, limit ?? 0, 1);
    const label = `${count(done)}${total === undefined ? '' : ` of ${count(total)}`}${unit ? ` ${unit}` : ''}`;
    return h(
      'div',
      { class: 'as-progress' },
      h(
        'div',
        { class: 'as-track', role: 'progressbar', 'aria-label': name, 'aria-valuetext': failed ? `${label}, ${count(failed)} failed` : label, 'aria-valuemin': 0, 'aria-valuemax': whole, 'aria-valuenow': done },
        parts
          ? parts.map((part, i) => h('span', { class: 'as-fill', 'data-k': part.id, 'data-part': (i % 8) + 1, style: { width: percent(part.value / whole) } }))
          : [h('span', { class: 'as-fill', style: { width: percent(done / whole) } }), failed ? h('span', { class: 'as-fill', 'data-tone': 'danger', style: { width: percent(failed / whole) } }) : null],
        limit === undefined ? null : h('span', { class: 'as-limit', style: { left: percent(limit / whole) } }),
      ),
      h(
        'div',
        { class: 'as-progress-text' },
        h('span', null, label),
        failed ? h('span', { class: 'as-status' }, mark('cross', 'danger'), `${count(failed)} failed`) : null,
        limit === undefined ? null : h('span', null, `Limit ${count(limit)}`),
        changedAt ? h('span', null, `Changed ${timeText({ at: changedAt, style: 'relative' }, Date.now())}`) : null,
      ),
      parts
        ? h('div', { class: 'as-progress-text' }, parts.map((part, i) => h('span', { class: 'as-status' }, h('span', { class: 'as-part', 'data-part': (i % 8) + 1 }), `${part.label} ${count(part.value)}`)))
        : null,
    );
  },

  sparkline: ({ values, unit = '', tone = 'info' }, { name }) => {
    if (values.length < 2) return h('span', { class: 'as-empty' }, 'Not enough values yet.');
    const low = Math.min(...values),
      span = Math.max(...values) - low || 1,
      point = (value: number, i: number): string => `${((i / (values.length - 1)) * 116 + 2).toFixed(1)},${(26 - ((value - low) / span) * 24).toFixed(1)}`;
    const last = values.at(-1) ?? 0,
      [cx, cy] = point(last, values.length - 1).split(',');
    return h(
      'span',
      { class: 'as-sparkline', role: 'img', 'aria-label': `${name ? `${name}: ` : ''}from ${count(low)} to ${count(low + span)}${unit}, now ${count(last)}${unit}` },
      h('span', { class: 'as-icon', 'data-tone': tone }, s('svg', { viewBox: '0 0 122 28' }, s('polyline', { points: values.map(point).join(' ') }), s('circle', { cx, cy, r: 2.5, class: 'fill' }))),
      h('span', { class: 'as-text', 'data-role': 'number' }, `${count(last)}${unit}`),
    );
  },

  table: ({ columns, rows, sort }, { children, on, name }) => {
    const body = rows
      ? rows.map((row) =>
          h(
            'tr',
            { 'data-k': row.id },
            columns.map((column, i) =>
              h(
                i === 0 ? 'th' : 'td',
                { scope: i === 0 ? 'row' : null, 'data-align': column.align },
                i === 0 && row.tone ? h('span', { class: 'as-status' }, mark('dot', row.tone), String(row.cells[column.id] ?? '')) : String(row.cells[column.id] ?? ''),
              ),
            ),
          ),
        )
      : children.map((row, r) =>
          h(
            'tr',
            { 'data-k': row.dataset['row'] ?? r },
            [...row.children].map((cell, i) => h(i === 0 ? 'th' : 'td', { scope: i === 0 ? 'row' : null, 'data-align': columns[i]?.align }, cell)),
          ),
        );
    return h(
      'div',
      { class: 'as-table', role: 'region', 'aria-label': name ?? 'Table', tabindex: 0 },
      h(
        'table',
        null,
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            columns.map((column) => {
              const sorted = sort?.column === column.id ? sort.direction : null;
              return h(
                'th',
                { scope: 'col', 'data-align': column.align, 'aria-sort': sorted ? (sorted === 'up' ? 'ascending' : 'descending') : null },
                column.sortable
                  ? h(
                      'button',
                      { type: 'button', class: 'as-sort', onclick: () => on['sort']?.({ column: column.id, direction: sorted === 'up' ? 'down' : 'up' }) },
                      column.label,
                      icon(sorted === 'down' ? 'arrow-down' : 'arrow-up'),
                    )
                  : column.label,
              );
            }),
          ),
        ),
        h('tbody', null, body),
      ),
      body.length === 0 ? h('p', { class: 'as-empty' }, 'No rows yet.') : null,
    );
  },

  time: (props) =>
    h('time', { class: 'as-time', datetime: props.at ?? props.since ?? props.until, 'data-runs': props.since || props.until ? JSON.stringify(props) : null }, timeText(props, Date.now())),

  button: ({ label, kind = 'normal', icon: glyph, iconOnly, busy, pressed, current, pick, locked, reason }, { children, on }) => {
    const el = h(
      'button',
      {
        type: 'button',
        class: 'as-button',
        'data-kind': kind,
        'data-icon-only': iconOnly,
        'aria-label': iconOnly ? label : null,
        title: iconOnly ? label : null,
        'aria-pressed': pressed,
        'aria-current': current ? 'true' : null,
        'aria-busy': busy ? 'true' : null,
        'aria-disabled': locked || busy ? 'true' : null,
        onclick: () => {
          if (locked || busy) return;
          if (!pick) return on['press']?.(null);
          const input = document.createElement('input');
          input.type = 'file';
          input.multiple = pick.many === true;
          input.accept = pick.accept?.join(',') ?? '';
          input.onchange = () =>
            on['pick']?.([...(input.files ?? [])].map((file) => ({ ref: `upload:${file.name}`, name: file.name, mediaType: file.type, size: file.size })));
          input.click();
        },
      },
      busy ? mark('ring', 'progress') : glyph ? icon(glyph, kind === 'danger' ? 'danger' : undefined) : kind === 'danger' ? mark('dot', 'danger') : null,
      iconOnly ? null : h('span', null, label),
      children,
    );
    return reason && locked ? h('span', { class: 'as-locked' }, el, lockNote({ locked, reason })) : el;
  },

  field: ({ value, kind = 'text', multiline, placeholder, error, min, max, step, focus, locked, reason }, { on, name }) => {
    const read = (event: Event): string | number => {
      const raw = (event.target as HTMLInputElement).value;
      return kind === 'number' ? Number(raw) : raw;
    };
    const control = h(multiline ? 'textarea' : 'input', {
      class: 'as-input',
      type: multiline ? null : kind === 'colour' ? 'color' : kind,
      rows: multiline ? 3 : null,
      value,
      placeholder,
      min,
      max,
      step,
      autofocus: focus,
      readonly: locked,
      'aria-label': name,
      'aria-invalid': error ? 'true' : null,
      oninput: (event: Event) => on['change']?.(read(event)),
      onchange: (event: Event) => on['commit']?.(read(event)),
      onkeydown: (event: Event) => {
        const e = event as KeyboardEvent;
        if (e.key === 'Escape') on['cancel']?.(null);
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && on['submit']) {
          e.preventDefault();
          on['submit'](read(e));
        }
      },
    });
    return h(
      'label',
      { class: 'as-field', 'data-locked': locked },
      name ? h('span', { class: 'as-label' }, name) : null,
      kind === 'search' ? h('span', { class: 'as-search' }, icon('search'), control) : control,
      error ? h('span', { class: 'as-note', role: 'alert' }, icon('error', 'danger'), h('span', null, error)) : null,
      lockNote({ locked: locked === true, ...(reason ? { reason } : {}) }),
    );
  },

  toggle: ({ on: value, label, style = 'switch', locked, reason }, { on, name }) =>
    h(
      'label',
      { class: 'as-toggle', 'data-style': style, 'data-locked': locked },
      h('input', { type: 'checkbox', role: style === 'switch' ? 'switch' : null, checked: value, disabled: locked, 'aria-label': label ? null : name, onchange: (event: Event) => on['change']?.((event.target as HTMLInputElement).checked) }),
      h('span', { class: 'as-toggle-face', 'aria-hidden': 'true' }, style === 'check' && value ? mark('check', 'neutral') : null),
      label ? h('span', null, label) : null,
      lockNote({ locked: locked === true, ...(reason ? { reason } : {}) }),
    ),

  select: ({ options, value = [], multiple = false, view = 'menu', label, icon: glyph, locked, reason }, { on, name, key, scope }) => {
    if (options.length === 0) return h('p', { class: 'as-empty' }, 'No options yet.');
    const title = label ?? name;
    if (view === 'menu' && !multiple) {
      return h(
        'label',
        { class: 'as-field', 'data-locked': locked },
        title ? h('span', { class: 'as-label' }, title) : null,
        h(
          'span',
          { class: 'as-menu' },
          glyph ? icon(glyph) : null,
          h(
            'select',
            { class: 'as-input', disabled: locked, 'aria-label': title, value: value[0] ?? '', onchange: (event: Event) => on['change']?.([(event.target as HTMLSelectElement).value]) },
            options.map((option) => h('option', { value: option.id, disabled: option.locked }, option.label)),
          ),
          icon('chevron-down'),
        ),
        lockNote({ locked: locked === true, ...(reason ? { reason } : {}) }),
      );
    }
    const group = [scope, key ?? title ?? 'select', view].filter(Boolean).join('-');
    return h(
      'fieldset',
      { class: 'as-select', 'data-view': view === 'menu' ? 'list' : view, disabled: locked, 'data-locked': locked },
      title ? h('legend', { class: 'as-label' }, title) : null,
      h(
        'div',
        { class: 'as-options' },
        options.map((option) => {
          const picked = value.includes(option.id),
            src = option.asset ? assets(option.asset) : null;
          return h(
            'label',
            { class: 'as-option', 'data-k': option.id },
            h('input', {
              type: multiple ? 'checkbox' : 'radio',
              name: group,
              value: option.id,
              checked: picked,
              disabled: option.locked,
              onchange: () => on['change']?.(multiple ? (picked ? value.filter((id) => id !== option.id) : [...value, option.id]) : [option.id]),
            }),
            h(
              'span',
              { class: 'as-option-face' },
              src ? h('img', { src, alt: '' }) : null,
              option.icon ? icon(option.icon) : null,
              h('span', { class: 'as-option-text' }, h('span', null, option.label), option.description && view !== 'segments' ? h('span', { class: 'as-caption' }, option.description) : null),
              view === 'segments' ? null : h('span', { class: 'as-tick' }, picked ? mark('check', 'info') : null),
            ),
          );
        }),
      ),
      lockNote({ locked: locked === true, ...(reason ? { reason } : {}) }),
    );
  },

  slider: ({ value, min, max, step = 1, unit = '', locked, reason }, { on, name }) =>
    h(
      'label',
      { class: 'as-field', 'data-locked': locked },
      h('span', { class: 'as-slider-head' }, h('span', { class: 'as-label' }, name ?? 'Value'), h('span', { class: 'as-text', 'data-role': 'number' }, `${count(value)}${unit}`)),
      h('input', {
        class: 'as-range',
        type: 'range',
        // The limits come first, because a range clamps its value to them.
        min,
        max,
        step,
        value,
        disabled: locked,
        style: { '--at': percent((value - min) / (max - min || 1)) },
        'aria-valuetext': `${count(value)}${unit}`,
        oninput: (event: Event) => on['change']?.(Number((event.target as HTMLInputElement).value)),
        onchange: (event: Event) => on['commit']?.(Number((event.target as HTMLInputElement).value)),
      }),
      lockNote({ locked: locked === true, ...(reason ? { reason } : {}) }),
    ),

  editable_text: (
    { value, format = 'plain', mode = 'edit', allowReset = false, submitLabel = 'Submit', cancelLabel, placeholder, readOnly = false, disabled = false, maxLength, locked, reason },
    { on, name },
  ) => {
    const isLocked = locked === true || disabled === true;
    const isMarkdown = format === 'markdown';
    const viewMode = isMarkdown && mode === 'preview' ? 'preview' : 'edit';
    return h(
      'div',
      { class: 'as-editable', 'data-format': format, 'data-mode': viewMode, 'data-locked': isLocked },
      h(
        'div',
        { class: 'as-editable-head' },
        name ? h('span', { class: 'as-label' }, name) : null,
        h('span', { class: 'as-badge' }, isMarkdown ? 'Markdown' : 'Plain text'),
        isMarkdown
          ? h(
              'div',
              { class: 'as-editable-tabs', role: 'tablist', 'aria-label': 'Editor mode' },
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  class: 'as-editable-tab',
                  'aria-selected': viewMode === 'edit',
                  disabled: isLocked,
                  onclick: () => !isLocked && on['modeChange']?.('edit'),
                },
                'Edit',
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  class: 'as-editable-tab',
                  'aria-selected': viewMode === 'preview',
                  disabled: isLocked,
                  onclick: () => !isLocked && on['modeChange']?.('preview'),
                },
                'Preview',
              ),
            )
          : null,
      ),
      viewMode === 'preview'
        ? h('div', { class: 'as-editable-preview as-markdown', role: 'region', 'aria-label': 'Markdown preview' }, value.trim() ? markdown(value) : h('p', { class: 'as-empty' }, placeholder ?? 'Nothing to preview yet.'))
        : h('textarea', {
            class: 'as-input as-editable-input',
            rows: 5,
            value,
            placeholder,
            readonly: readOnly || isLocked,
            disabled: isLocked,
            maxlength: maxLength,
            'aria-label': name ?? 'Editable text',
            oninput: (event: Event) => on['change']?.((event.target as HTMLTextAreaElement).value),
            onkeydown: (event: Event) => {
              const e = event as KeyboardEvent;
              if (e.key === 'Escape') {
                e.preventDefault();
                on['cancel']?.(null);
              } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !isLocked && !readOnly) {
                e.preventDefault();
                on['submit']?.((e.target as HTMLTextAreaElement).value);
              }
            },
          }),
      h(
        'div',
        { class: 'as-editable-foot' },
        p('button', { label: submitLabel, kind: 'primary', locked: isLocked || readOnly }, { on: { press: () => on['submit']?.(value) } }),
        allowReset ? p('button', { label: 'Reset', kind: 'quiet', icon: 'undo', locked: isLocked || readOnly }, { on: { press: () => on['reset']?.(value) } }) : null,
        cancelLabel ? p('button', { label: cancelLabel, kind: 'quiet', locked: isLocked }, { on: { press: () => on['cancel']?.(null) } }) : null,
        maxLength !== undefined ? h('span', { class: 'as-caption as-editable-count' }, `${count(value.length)} / ${count(maxLength)}`) : null,
      ),
      lockNote({ locked: isLocked, ...(reason ? { reason } : {}) }),
    );
  },
};

export function avatar(actor: ActorV1, activity?: string, small = false): HTMLElement {
  const src = actor.avatar ? assets(actor.avatar) : null;
  return h(
    'span',
    { class: 'as-avatar', 'data-actor': actor.kind, 'data-small': small, 'data-part': participant(actor.id), role: 'img', 'aria-label': actor.onBehalfOf ? `${actor.name}, for ${actor.onBehalfOf}` : actor.name, title: actor.name },
    h('span', { class: 'as-face', 'aria-hidden': 'true' }, src ? h('img', { src, alt: '' }) : initials(actor.name).slice(0, small ? 1 : 2)),
    activity ? mark(statusMeta('activity', activity).shape, statusMeta('activity', activity).tone) : null,
  );
}

const missing = (glyph: string, title: string, why: string): HTMLElement =>
  h('div', { class: 'as-missing', role: 'img', 'aria-label': `${title}. ${why}` }, icon(glyph), h('span', null, title), h('span', { class: 'as-caption' }, why));

const iconButton = (glyph: 'copy', label: string, press: () => void): HTMLElement =>
  p('button', { label, icon: glyph, iconOnly: true, kind: 'quiet' }, { on: { press } });

/** A primitive of the closed list, with its props from any source. */
export function draw<T extends PrimitiveNameV1>(node: Drawn<T>, props: PrimitivesV1[T]): HTMLElement {
  const el = (DRAW[node.type] as (props: PrimitivesV1[T], node: Drawn) => HTMLElement)(props, node);
  if (node.key !== undefined) el.setAttribute('data-k', node.key);
  const { grow, from, upTo, stick } = node.place ?? {};
  if (grow) el.setAttribute('data-grow', '');
  if (from) el.setAttribute('data-from', from);
  if (upTo) el.setAttribute('data-up-to', upTo);
  if (stick) el.setAttribute('data-stick', stick);
  return el;
}

export interface More extends PlacementV1 {
  readonly key?: string;
  readonly name?: string;
  readonly scope?: string;
  readonly on?: Handlers;
  readonly children?: readonly (HTMLElement | null | undefined | false)[];
}

/** Writes a primitive in code. The compiler checks the props against the contract. */
export function p<T extends PrimitiveNameV1>(type: T, props: PrimitivesV1[T], more: More = {}): HTMLElement {
  const { key, name, scope, on = {}, children = [], ...place } = more;
  return draw({ type, key, name, scope, on, children: children.filter((child): child is HTMLElement => child instanceof HTMLElement), place }, props);
}

export { inline };
