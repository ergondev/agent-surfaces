// The studio: the top bar, the list of pages, the canvas and the inspector. The address holds the complete view.
import { h, render, type Child } from './dom.js';
import { AGNOSTIC, parseOverlay, type Skin, type TokenMap } from './overlay.js';
import { LABELS, type Ctx, type Page } from './page.js';
import { compositePages } from './pages/composites.js';
import { foundations } from './pages/foundations.js';
import { deliveryPage } from './pages/messages.js';
import { primitivePages } from './pages/primitives.js';
import { icon, mark, p, setAssets, setCopy, tick } from './preview/draw.js';
import type { Control } from './specs.js';
import { CANVAS, DENSITIES, FONTS, NO_TWEAKS, contrastPairs, stageTokens, tokensAsCss, type DensityName, type FontName, type Mode, type Tweaks } from './theme.js';
import { FRAMES, LIMITS, densityName, formatView, parseView, type FrameName, type View } from './view.js';

interface Boot {
  readonly base: string;
  readonly version: string;
  readonly date: string;
  readonly sha: string;
  readonly overlay: unknown;
}

const boot = JSON.parse(document.getElementById('catalogue-boot')?.textContent ?? '{}') as Boot;
const overlay = parseOverlay(boot.overlay);
const skins: readonly Skin[] = [AGNOSTIC, ...overlay.skins];
const pages: readonly Page[] = [...foundations, deliveryPage(), ...compositePages(), ...primitivePages()];
const byPath = new Map(pages.map((page) => [page.path, page]));

const app = document.getElementById('app') as HTMLElement;
/** Below this width the list of pages and the inspector open over the canvas. */
const wide = matchMedia('(min-width: 1180px)');

const known = {
  paths: new Map(pages.map((page) => [page.path, new Set(page.states?.map((state) => state.id))])),
  skins: new Set(skins.map((skin) => skin.id)),
  home: 'messages/delivery',
  mode: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
  frame: matchMedia('(max-width: 700px)').matches ? 'mobile' : 'desktop',
} as const;

const readAddress = (): View => parseView(location.pathname, location.search, boot.base, known);

let view = readAddress(),
  panel: 'pages' | 'inspector' | null = null,
  note = '',
  scale = 1,
  width = Infinity;

// ---------------------------------------------------------------- the address

let saving = 0;
function save(): void {
  clearTimeout(saving);
  saving = 0;
  history.replaceState(null, '', formatView(view, boot.base));
}

function go(change: Partial<View>): void {
  const moves = change.path !== undefined && change.path !== view.path;
  if (moves) {
    if (saving) save();
    byPath.get(view.path)?.close?.();
    panel = null;
  }
  view = { ...view, ...(moves ? { state: 'normal', props: {} } : {}), ...change };
  if (moves) {
    history.pushState(null, '', formatView(view, boot.base));
    draw();
    arrive();
  } else {
    // A slider changes the view many times in a second, and a browser limits how often the address can change.
    clearTimeout(saving);
    saving = window.setTimeout(save, 250);
    redraw();
  }
}

/** A new page starts at its top, and a screen reader starts at its title. */
function arrive(): void {
  app.querySelector('.main')?.scrollTo(0, 0);
  scrollTo(0, 0);
  app.querySelector<HTMLElement>('.page-title')?.focus({ preventScroll: true });
}

addEventListener('popstate', () => {
  const next = readAddress();
  if (next.path !== view.path) byPath.get(view.path)?.close?.();
  view = next;
  draw();
});

app.addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest<HTMLElement>('a[data-nav]') : null;
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go({ path: link.dataset['nav'] ?? view.path });
});

// ---------------------------------------------------------------- small helpers of the shell

let noteTimer = 0;
function say(text: string): void {
  note = text;
  clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => ((note = ''), redraw()), 2600);
  redraw();
}

async function copy(text: string, what: string): Promise<void> {
  try {
    // A page with no secure origin has no clipboard, and that ends in the same message.
    await navigator.clipboard.writeText(text);
    say(`Copied: ${what}`);
  } catch {
    say('The browser did not allow the copy');
  }
}

setCopy((text) => void copy(text, 'the code'));
const SAMPLES: Readonly<Record<string, string>> = { 'asset:harbour': 'harbour.svg', 'asset:harbour-video': 'harbour.mp4', 'asset:harbour-captions': 'harbour.vtt' };
setAssets((ref) => (Object.hasOwn(SAMPLES, ref) ? `${boot.base}samples/${SAMPLES[ref]}` : null));

/** Motion and glass stay with the stylesheet, because it follows the settings of the person. */
const inlineTokens = (tokens: TokenMap): TokenMap =>
  Object.fromEntries(Object.entries(tokens).filter(([name]) => !name.startsWith('--as-motion-') && name !== '--as-glass-opacity'));

const switcher = (name: string, options: readonly (readonly [string, string])[], value: string, change: (id: string) => void): HTMLElement =>
  p('select', { view: wide.matches ? 'segments' : 'menu', options: options.map(([id, label]) => ({ id, label })), value: [value] }, { key: name, name, on: { change: (ids) => change((ids as string[])[0] ?? value) } });

function open(next: typeof panel): void {
  panel = next;
  draw();
  if (next) app.querySelector<HTMLElement>(`#${next}`)?.focus({ preventScroll: true });
}

function close(): void {
  const opener = panel;
  panel = null;
  draw();
  app.querySelector<HTMLElement>(`[aria-controls="${opener}"]`)?.focus();
}

// ---------------------------------------------------------------- the top bar

const built = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(boot.date));

function bar(): HTMLElement {
  const density = densityName(view.tweaks.space);
  const opener = (id: 'pages' | 'inspector', label: string, glyph: string): HTMLElement =>
    h('button', { type: 'button', class: 'as-button opener', 'data-kind': 'quiet', 'data-k': id, 'aria-expanded': panel === id, 'aria-controls': id, onclick: () => (panel === id ? close() : open(id)) }, icon(glyph), h('span', null, label));
  return h(
    'header',
    { class: 'bar', 'data-k': 'bar' },
    h(
      'div',
      { class: 'bar-line' },
      overlay.homeLink
        ? h('a', { class: 'home', href: overlay.homeLink.href, 'aria-label': `Back to ${overlay.homeLink.label.toLowerCase()}`, title: overlay.homeLink.label }, icon('chevron-right'), h('span', null, overlay.homeLink.label))
        : null,
      opener('pages', 'Pages', 'table'),
      h(
        'div',
        { class: 'brand' },
        h('img', { src: `${boot.base}favicon.svg`, alt: '', width: 24, height: 24 }),
        h('strong', null, 'Agent Surfaces'),
        h('span', { class: 'as-badge' }, `v${boot.version} · Living Preview`),
        h('span', { class: 'build', title: 'Build date and commit' }, `${built} · ${boot.sha}`),
      ),
      opener('inspector', 'Tweak', 'settings'),
    ),
    h(
      'div',
      { class: 'switches', role: 'group', 'aria-label': 'How to look at it' },
      switcher('Skin', skins.map((skin) => [skin.id, skin.label]), view.skin, (skin) => go({ skin })),
      switcher('Mode', [['dark', 'Dark'], ['light', 'Light']], view.mode, (mode) => go({ mode: mode as Mode })),
      switcher(
        'Density',
        [['compact', 'Compact'], ['balanced', 'Balanced'], ['spacious', 'Spacious'], ...(density || wide.matches ? [] : [['', 'Custom'] as const])],
        density ?? '',
        (name) => Object.hasOwn(DENSITIES, name) && go({ tweaks: { ...view.tweaks, space: DENSITIES[name as DensityName] } }),
      ),
      switcher('Frame', Object.entries(FRAMES).map(([id, frame]) => [id, frame.label]), view.frame, (frame) => go({ frame: frame as FrameName })),
    ),
  );
}

// ---------------------------------------------------------------- the list of pages

const hrefOf = (path: string): string => formatView({ ...view, path, state: 'normal', props: {} }, boot.base);

function list(): HTMLElement {
  const groups = [...new Set(pages.map((page) => page.group))];
  return h(
    'nav',
    { class: 'pages', id: 'pages', 'data-k': 'pages', 'aria-label': 'Pages', tabindex: -1, 'data-open': panel === 'pages' },
    groups.map((group) =>
      h(
        'section',
        { 'data-k': group },
        h('h2', null, group),
        h(
          'ul',
          null,
          pages
            .filter((page) => page.group === group)
            .map((page) => h('li', { 'data-k': page.path }, h('a', { href: hrefOf(page.path), 'data-nav': page.path, 'aria-current': page.path === view.path ? 'page' : null }, page.title))),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- the canvas

const statusLine = (page: Page): HTMLElement => h('span', { class: 'as-status' }, mark(page.label === 'approved' ? 'check' : 'half', page.label === 'approved' ? 'success' : 'info'), LABELS[page.label]);

function canvas(page: Page, ctx: Ctx): HTMLElement {
  const frame = FRAMES[view.frame],
    phone = view.frame === 'mobile';
  return h(
    'main',
    { class: 'main', id: 'main', 'data-k': 'main', tabindex: -1 },
    h(
      'div',
      { class: 'page', 'data-k': page.path },
      h(
        'header',
        { class: 'page-head' },
        h('div', { class: 'page-name' }, h('h1', { class: 'page-title', tabindex: -1 }, page.title), h('span', { class: 'as-badge' }, `v${page.version.replace(/\.0$/, '')}`), statusLine(page)),
        h('p', null, page.summary),
      ),
      page.tools ? h('div', { class: 'toolbar', role: 'group', 'aria-label': 'Demo' }, page.tools(ctx)) : null,
      page.states
        ? h('div', { class: 'toolbar', role: 'group', 'aria-label': 'State' }, p('select', { view: 'segments', options: page.states, value: [view.state] }, { key: 'state', on: { change: (ids) => go({ state: (ids as string[])[0] ?? 'normal' }) } }))
        : null,
      h(
        'div',
        { class: 'canvas' },
        h('p', { class: 'as-caption on-canvas' }, `${frame.label}, ${view.frame === 'tv' ? 'seen from three metres, ' : ''}${phone ? Math.min(frame.width, width) : frame.width} px wide${scale < 0.995 ? `, shown at ${Math.round(scale * 100)}%` : ''}`),
        h(
          'div',
          { class: 'room' },
          h('div', { class: 'stage', 'data-as-theme': view.mode, 'data-as-device': view.frame === 'tv' ? 'tv' : null, style: { ...inlineTokens(ctx.tokens), width: phone ? `min(${frame.width}px, 100%)` : `${frame.width}px` } }, page.stage(ctx)),
        ),
      ),
      page.below ? page.below(ctx) : null,
    ),
  );
}

// ---------------------------------------------------------------- the inspector

const tweak = (change: Partial<Tweaks>): void => go({ tweaks: { ...view.tweaks, ...change } });
const setProp = (name: string, value: string): void => go({ props: { ...view.props, [name]: value } });
const words = (name: string): string => (name.charAt(0).toUpperCase() + name.slice(1)).replace(/([a-z])([A-Z])/g, (_all, a: string, b: string) => `${a} ${b.toLowerCase()}`);

function percentSlider(name: string, key: 'radius' | 'border' | 'space'): HTMLElement {
  const [min, max] = LIMITS[key];
  return p('slider', { value: Math.round(view.tweaks[key] * 100), min: min * 100, max: max * 100, step: 5, unit: '%' }, { key, name, on: { change: (value) => tweak({ [key]: Number(value) / 100 }) } });
}

function propControl(name: string, control: Control, value: unknown): Child {
  const label = words(name);
  switch (control.kind) {
    case 'toggle':
      return p('toggle', { on: value === true, label }, { key: name, on: { change: (on) => setProp(name, String(on)) } });
    case 'text':
      return p('field', { value: String(value ?? ''), ...(control.multiline ? { multiline: true } : {}) }, { key: name, name: label, on: { change: (text) => setProp(name, String(text)) } });
    case 'choice': {
      const options = control.options.map((id) => ({ id, label: words(id.replaceAll('_', ' ')) }));
      return p('select', { options: control.optional ? [{ id: '', label: 'Not set' }, ...options] : options, value: [value === undefined ? '' : String(value)] }, { key: name, name: label, on: { change: (ids) => setProp(name, (ids as string[])[0] ?? '') } });
    }
    case 'number': {
      const set = typeof value === 'number';
      const slider = set ? p('slider', { value, min: control.min, max: control.max, step: control.step ?? 1 }, { key: `${name}-value`, name: label, on: { change: (next) => setProp(name, String(next)) } }) : null;
      return control.optional ? [p('toggle', { on: set, label: `Set ${label.toLowerCase()}` }, { key: name, on: { change: (on) => setProp(name, on ? String(Math.ceil((control.min + control.max) / 2)) : '') } }), slider] : slider;
    }
  }
}

function inspector(page: Page, ctx: Ctx): HTMLElement {
  const { tweaks } = view,
    pairs = contrastPairs(ctx.tokens),
    low = pairs.filter((pair) => pair.ratio < pair.need).length,
    controls = Object.entries(page.controls ?? {});
  return h(
    'aside',
    { class: 'inspector', id: 'inspector', 'data-k': 'inspector', 'aria-label': 'Inspector', tabindex: -1, 'data-open': panel === 'inspector' },
    h('div', { class: 'inspector-head' }, h('h2', null, 'Tweak'), p('button', { label: 'Close the inspector', icon: 'close', iconOnly: true, kind: 'quiet' }, { key: 'close', on: { press: close } })),
    controls.length > 0
      ? h(
          'section',
          { class: 'tweaks', 'data-k': `props-${page.path}` },
          h('h3', null, 'Props'),
          controls.map(([name, control]) => propControl(name, control, page.value?.(name, view))),
          Object.keys(view.props).length > 0 ? p('button', { label: 'Reset the props', icon: 'undo', kind: 'quiet' }, { key: 'reset-props', on: { press: () => go({ props: {} }) } }) : null,
        )
      : null,
    h(
      'section',
      { class: 'tweaks', 'data-k': 'tokens' },
      h('h3', null, 'Tokens'),
      p('field', { kind: 'colour', value: tweaks.accent || (ctx.tokens['--as-accent'] ?? '#000000') }, { key: 'accent', name: 'Accent colour', on: { change: (value) => tweak({ accent: String(value).toLowerCase() }) } }),
      percentSlider('Radius scale', 'radius'),
      percentSlider('Border opacity', 'border'),
      percentSlider('Density scale', 'space'),
      p('select', { options: Object.entries(FONTS).map(([id, font]) => ({ id, label: font.label })), value: [tweaks.font] }, { key: 'font', name: 'Font family', on: { change: (ids) => tweak({ font: ((ids as string[])[0] ?? 'skin') as FontName }) } }),
      p('status', { kind: 'activity', value: low ? 'failed' : 'done', text: low ? `${low} of ${pairs.length} colour pairs are below their limit` : `All ${pairs.length} colour pairs reach their limit` }, { key: 'contrast' }),
      h(
        'div',
        { class: 'tweak-actions' },
        p('button', { label: 'Copy CSS tokens', icon: 'copy', kind: 'primary' }, { key: 'copy', on: { press: () => copy(tokensAsCss(ctx.skin, view.mode, view.tweaks), 'the CSS tokens') } }),
        p('button', { label: 'Reset', icon: 'undo' }, { key: 'reset', on: { press: () => go({ tweaks: NO_TWEAKS }) } }),
      ),
      ctx.skin.note ? h('p', { class: 'as-caption' }, ctx.skin.note) : null,
    ),
    h(
      'section',
      { class: 'tweaks', 'data-k': 'version' },
      h('h3', null, 'Version'),
      h('p', { class: 'version' }, h('strong', null, `v${page.version}`), statusLine(page)),
      h('ol', { class: 'changes' }, page.changes.map((change) => h('li', { 'data-k': change.version }, h('span', { class: 'as-caption' }, `v${change.version}, ${change.date}`), h('span', null, change.text)))),
    ),
  );
}

// ---------------------------------------------------------------- drawing

let queued = 0;
function redraw(): void {
  queued ||= requestAnimationFrame(() => {
    queued = 0;
    draw();
  });
}

let painted = '',
  dialog: HTMLElement | null = null,
  before: HTMLElement | null = null;

/** The skin and the mode are for the complete studio. The tweaks are only for the canvas, so a strange tweak never hides its own control. */
function paint(skin: Skin): void {
  const key = `${skin.id} ${view.mode}`;
  if (key === painted) return;
  painted = key;
  const root = document.documentElement;
  root.dataset['asTheme'] = view.mode;
  for (const [name, value] of Object.entries({ ...inlineTokens(stageTokens(skin, view.mode, NO_TWEAKS)), ...CANVAS[view.mode] })) root.style.setProperty(name, value);
}

function draw(): void {
  const page = byPath.get(view.path) ?? (pages[0] as Page),
    skin = skins.find((one) => one.id === view.skin) ?? AGNOSTIC;
  const ctx: Ctx = { view, skin, tokens: stageTokens(skin, view.mode, view.tweaks, view.frame === 'tv'), go, href: hrefOf, redraw, copy };
  document.title = `${page.title} · Agent Surfaces`;
  paint(skin);
  render(
    app,
    bar(),
    list(),
    canvas(page, ctx),
    inspector(page, ctx),
    panel === 'pages' ? h('div', { class: 'shade', 'data-k': 'shade', onclick: close }) : null,
    h('div', { class: 'note', 'data-k': 'note', role: 'status' }, note ? h('span', null, note) : null),
  );
  const stage = app.querySelector<HTMLElement>('.stage'),
    room = app.querySelector<HTMLElement>('.room');
  if (!stage || !room) return;
  page.after?.(stage, ctx);
  watch(room, stage);

  // Focus goes into a dialog when it opens, and comes back when it closes.
  const now = stage.querySelector<HTMLElement>('[data-takes-focus]');
  if (now && now !== dialog) {
    before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    now.focus({ preventScroll: true });
  } else if (!now && dialog) before?.focus({ preventScroll: true });
  dialog = now;
}

// ---------------------------------------------------------------- the frame keeps its real width, and becomes smaller only on the screen

let watched: HTMLElement | null = null,
  fitting = 0;
// In the next picture, because a change of size inside the observer starts the observer again.
const sizes = new ResizeObserver(() => {
  fitting ||= requestAnimationFrame(() => {
    fitting = 0;
    fit();
  });
});

function watch(room: HTMLElement, stage: HTMLElement): void {
  if (watched !== stage) {
    sizes.disconnect();
    sizes.observe(room);
    sizes.observe(stage);
    watched = stage;
  }
  fit();
}

function fit(): void {
  const stage = watched,
    room = stage?.parentElement;
  if (!stage || !room) return;
  // A phone never shows a smaller picture of a phone: its frame takes the width that is there, so each target keeps its size.
  const now = stage.offsetWidth,
    next = Math.min(1, room.clientWidth / now);
  app.style.setProperty('--scale', String(next));
  app.style.setProperty('--tall', `${Math.ceil(stage.offsetHeight * next)}px`);
  if (Math.abs(next - scale) > 0.004 || now !== width) {
    scale = next;
    width = now;
    redraw();
  }
}

addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && panel && !event.defaultPrevented) close();
});
wide.addEventListener('change', () => ((panel = null), draw()));
setInterval(() => tick(app, Date.now()), 1000);

draw();
save();
