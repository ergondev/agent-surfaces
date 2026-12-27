// The 3-column Living Preview studio: left navigation tree, full middle resizable auto-scaling viewport canvas, and right
// inspector with interactive controls, state toggles, theme presets, props, tokens, and specs.
import { h, render, type Child } from './dom.js';
import { LOOKS, LOOK_NAMES, lookTokens, type LookName } from './looks.js';
import { heightAround } from './measure.js';
import { bestMatch, navOf, type NavArea } from './nav.js';
import { AGNOSTIC, BUILT_IN, DEMO, mergeSkins, parseOverlay, type Skin, type TokenMap } from './overlay.js';
import { CHAPTERS, LABELS, type Ctx, type Page } from './page.js';
import { HOME, allPages } from './pages/index.js';
import { icon, inline, mark, p, setAssets, setCopy, tick } from './preview/draw.js';
import type { Control } from './specs.js';
import { CANVAS, DENSITIES, FONTS, NO_TWEAKS, chromeTokens, contrastPairs, stageTokens, tokensAsCss, type DensityName, type FontName, type Mode, type Tweaks } from './theme.js';
import { FRAMES, LAYOUTS, LIMITS, TOOLBAR_FRAMES, VIEWPORT_BOUNDS, densityName, formatView, panesName, panesOpen, parseView, viewportWidth, type FrameName, type LayoutName, type Panes, type View, type ZoomMode } from './view.js';

interface Boot {
  readonly base: string;
  readonly version: string;
  readonly date: string;
  readonly sha: string;
  readonly overlay: unknown;
}

const boot = JSON.parse(document.getElementById('catalogue-boot')?.textContent ?? '{}') as Boot;
const overlay = parseOverlay(boot.overlay);
const skins: readonly Skin[] = mergeSkins(BUILT_IN, overlay.skins);
const pages = allPages();
const chapters = [...new Set(pages.map((page) => page.group))];
const byPath = new Map(pages.map((page) => [page.path, page]));

const app = document.getElementById('app') as HTMLElement;
/** Below this width the left nav and right inspector open as overlays over the canvas. */
const wide = matchMedia('(min-width: 1180px)');

const known = {
  paths: new Map(pages.map((page) => [page.path, new Set(page.states?.map((state) => state.id))])),
  skins: new Set(skins.map((skin) => skin.id)),
  home: HOME,
  skin: DEMO.id,
  mode: 'dark',
} as const;

const readAddress = (): View => {
  const parsed = parseView(location.pathname, location.search, boot.base, known);
  // A direct workspace visit on a phone needs usable controls. Honour any explicit preview size.
  return parsed.path === 'workspace' && !wide.matches && !new URLSearchParams(location.search).has('frame')
    ? { ...parsed, frame: 'fit' }
    : parsed;
};

let view = readAddress(),
  panel: 'pages' | 'inspector' | null = null,
  note = '',
  /** What a person types to find a page. */
  query = '',
  /** The reference in the list of pages. Null: it is open only while one of its pages is on the screen. */
  reference: boolean | null = null;

// ---------------------------------------------------------------- what is on the screen

const FRESH = { state: 'normal', props: {} } as const;
/** In Docs layout each section has its own state and props. */
const kept = new Map<string, Pick<View, 'state' | 'props'>>();

const pageAt = (path: string): Page => byPath.get(path) ?? (pages[0] as Page);
const shownIn = ({ layout, path }: View): readonly Page[] => (layout === 'docs' ? pages.filter((page) => page.group === pageAt(path).group) : [pageAt(path)]);
const viewAt = (path: string): View => (path === view.path ? view : { ...view, path, ...(kept.get(path) ?? FRESH) });

/** Another section of the guide becomes the one in the address. */
function turnTo(path: string): void {
  if (path === view.path) return;
  const next = viewAt(path);
  kept.set(view.path, { state: view.state, props: view.props });
  view = next;
}

/** Ends everything that a page started, when the page is no longer on the screen. */
function leave(before: readonly Page[]): void {
  const now = new Set(shownIn(view));
  for (const page of before) {
    if (now.has(page)) continue;
    page.close?.();
    kept.delete(page.path);
  }
}

// ---------------------------------------------------------------- the address

let saving = 0;
function save(): void {
  clearTimeout(saving);
  saving = 0;
  history.replaceState(null, '', formatView(view, boot.base));
}

function saveSoon(): void {
  clearTimeout(saving);
  saving = window.setTimeout(save, 250);
}

/** Opens a page, or goes to a section of the open chapter. */
function visit(path: string): void {
  if (saving) save();
  const before = shownIn(view);
  panel = null;
  query = '';
  if (pageAt(path).area === 'reference') reference = null;
  if (view.layout === 'docs') turnTo(path);
  else view = { ...view, path, ...FRESH };
  leave(before);
  history.pushState(null, '', formatView(view, boot.base));
  draw();
  arrive();
}

/** Changes how a page looks, or the state and the props of one section. */
function change(next: Partial<View>, from = view.path): void {
  const before = shownIn(view),
    turns = next.layout !== undefined && next.layout !== view.layout;
  turnTo(from);
  view = { ...view, ...next };
  saveSoon();
  if (!turns) return redraw();
  leave(before);
  draw();
  arrive();
}

let still = 0;

function arrive(): void {
  still = performance.now() + 500;
  const section = app.querySelector<HTMLElement>(`[data-page="${view.path}"]`),
    first = shownIn(view)[0]?.path === view.path;
  if (first) {
    app.querySelector('.main')?.scrollTo(0, 0);
    scrollTo(0, 0);
  } else section?.scrollIntoView({ block: 'start' });
  section?.querySelector<HTMLElement>('.page-title')?.focus({ preventScroll: true });
}

addEventListener('popstate', () => {
  const before = shownIn(view);
  view = readAddress();
  leave(before);
  draw();
  if (view.layout === 'docs') arrive();
});

app.addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest<HTMLElement>('a[data-nav]') : null;
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  visit(link.dataset['nav'] ?? view.path);
});

let reading = 0;
document.addEventListener(
  'scroll',
  ({ target }) => {
    if (view.layout !== 'docs' || !(target === document || (target instanceof Element && target.classList.contains('main')))) return;
    reading ||= requestAnimationFrame(() => {
      reading = 0;
      if (performance.now() < still) return;
      const line = innerHeight * 0.4;
      const at = [...app.querySelectorAll<HTMLElement>('[data-page]')].filter((section) => section.getBoundingClientRect().top <= line).at(-1)?.dataset['page'];
      if (at === undefined || at === view.path) return;
      turnTo(at);
      saveSoon();
      redraw();
    });
  },
  { capture: true, passive: true },
);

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

const switcher = (name: string, options: readonly (readonly [string, string])[], value: string, use: (id: string) => void, open: boolean): HTMLElement =>
  h('div', { class: 'switch', 'data-k': name, 'data-open': open }, p('select', { view: open ? 'segments' : 'menu', options: options.map(([id, label]) => ({ id, label })), value: [value] }, { key: name, name, scope: 'catalogue', on: { change: (ids) => use((ids as string[])[0] ?? value) } }));

const layoutSwitch = (): HTMLElement => switcher('Layout', Object.entries(LAYOUTS), view.layout, (layout) => change({ layout: layout as LayoutName }), true);

function themeSwitches(): readonly HTMLElement[] {
  const density = densityName(view.tweaks.space);
  return [
    switcher('Direction', LOOK_NAMES.map((name) => [name, LOOKS[name].short]), view.look, (look) => change({ look: look as LookName }), false),
    switcher('Scheme', skins.map((skin) => [skin.id, skin.label]), view.skin, (skin) => change({ skin }), false),
    switcher('Mode', [['dark', 'Dark'], ['light', 'Light']], view.mode, (mode) => change({ mode: mode as Mode }), true),
    switcher(
      'Density',
      [['compact', 'Compact'], ['balanced', 'Balanced'], ['spacious', 'Spacious'], ...(density ? [] : [['', 'Custom'] as const])],
      density ?? '',
      (name) => Object.hasOwn(DENSITIES, name) && change({ tweaks: { ...view.tweaks, space: DENSITIES[name as DensityName] } }),
      false,
    ),
  ];
}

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

// ---------------------------------------------------------------- slim single-row top bar

const built = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(new Date(boot.date));

function bar(): HTMLElement {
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
        h('img', { src: `${boot.base}favicon.svg`, alt: '', width: 22, height: 22 }),
        h('strong', null, 'Agent Surfaces'),
        h('span', { class: 'as-badge' }, `v${boot.version} · Living Preview`),
        h('span', { class: 'build', title: 'Build date and commit' }, `${built} · ${boot.sha}`),
      ),
      h('div', { class: 'bar-end' }, layoutSwitch(), opener('inspector', 'Inspector', 'settings')),
    ),
  );
}

// ---------------------------------------------------------------- left navigation tree & right inspector

function paneButton(id: keyof Panes, panes: Panes): HTMLElement {
  const isOpen = panes[id],
    says = `${isOpen ? 'Close' : 'Open'} the ${id === 'pages' ? 'navigation tree' : 'inspector'}`;
  return h(
    'button',
    { type: 'button', class: 'as-button pane-button', 'data-kind': 'quiet', 'data-icon-only': true, 'data-k': 'pane', 'aria-expanded': isOpen, 'aria-controls': id, title: says, 'aria-label': says, onclick: () => change({ panes: panesName({ ...panes, [id]: !isOpen }) }) },
    icon(isOpen ? 'close' : id === 'pages' ? 'table' : 'settings'),
  );
}

const hrefOf = (path: string): string => formatView({ ...view, path, ...FRESH }, boot.base);

/** One part of the left navigation tree. */
function navArea({ id, title, open, count, groups }: NavArea): HTMLElement {
  return h(
    'section',
    { class: 'nav-area', 'data-k': id, 'data-area': id },
    h(
      'h2',
      null,
      open === null
        ? title
        : h('button', { type: 'button', class: 'nav-switch', 'aria-expanded': open, onclick: () => ((reference = !open), draw()) }, icon(open ? 'chevron-down' : 'chevron-right'), h('span', null, title), h('span', { class: 'as-count' }, count)),
    ),
    groups.map((group) => [
      group.title === null ? null : h('h3', { 'data-k': `title-${group.title}` }, group.title),
      h('ul', { 'data-k': group.title ?? 'pages' }, group.pages.map((page) => h('li', { 'data-k': page.path }, h('a', { href: hrefOf(page.path), 'data-nav': page.path, 'aria-current': page.path === view.path ? 'page' : null }, page.title)))),
    ]),
  );
}

function list(panes: Panes): HTMLElement {
  const slim = wide.matches && !panes.pages,
    areas = navOf(pages, { path: view.path, query, reference }),
    find = (text: string): void => {
      query = text;
      draw();
    };
  return h(
    'nav',
    { class: 'pages', id: 'pages', 'data-k': 'pages', 'aria-label': 'Pages', tabindex: -1, 'data-open': panel === 'pages', 'data-slim': slim },
    wide.matches ? h('div', { class: 'pane-head', 'data-k': 'head' }, slim ? null : h('strong', null, 'Navigation'), paneButton('pages', panes)) : null,
    slim
      ? null
      : [
          p(
            'field',
            { value: query, kind: 'search', placeholder: 'Find a surface or primitive' },
            {
              key: 'find',
              name: 'Find a page',
              on: {
                change: (value) => find(String(value)),
                submit: () => {
                  const best = bestMatch(pages, query);
                  if (best) visit(best.path);
                },
                cancel: () => query && find(''),
              },
            },
          ),
          areas.length === 0 ? h('p', { class: 'as-empty', 'data-k': 'none' }, 'No page has these words.') : areas.map(navArea),
        ],
  );
}

const tweak = (next: Partial<Tweaks>): void => change({ tweaks: { ...view.tweaks, ...next } });
const words = (name: string): string => (name.charAt(0).toUpperCase() + name.slice(1)).replace(/([a-z])([A-Z])/g, (_all, a: string, b: string) => `${a} ${b.toLowerCase()}`);

function percentSlider(name: string, key: 'radius' | 'border' | 'space', reason?: string): HTMLElement {
  const [min, max] = LIMITS[key];
  return p('slider', { value: Math.round(view.tweaks[key] * 100), min: min * 100, max: max * 100, step: 5, unit: '%', ...(reason ? { locked: true, reason } : {}) }, { key, name, on: { change: (value) => tweak({ [key]: Number(value) / 100 }) } });
}

function propControl(name: string, control: Control, value: unknown, { view: at, go }: Ctx): Child {
  const label = words(name),
    set = (next: string): void => go({ props: { ...at.props, [name]: next } });
  switch (control.kind) {
    case 'toggle':
      return p('toggle', { on: value === true, label }, { key: name, on: { change: (on) => set(String(on)) } });
    case 'text':
      return p('field', { value: String(value ?? ''), ...(control.multiline ? { multiline: true } : {}) }, { key: name, name: label, on: { change: (text) => set(String(text)) } });
    case 'choice': {
      const options = control.options.map((id) => ({ id, label: words(id.replaceAll('_', ' ')) }));
      return p('select', { options: control.optional ? [{ id: '', label: 'Not set' }, ...options] : options, value: [value === undefined ? '' : String(value)] }, { key: name, name: label, on: { change: (ids) => set((ids as string[])[0] ?? '') } });
    }
    case 'number': {
      const has = typeof value === 'number';
      const slider = has ? p('slider', { value, min: control.min, max: control.max, step: control.step ?? 1 }, { key: `${name}-value`, name: label, on: { change: (next) => set(String(next)) } }) : null;
      return control.optional ? [p('toggle', { on: has, label: `Set ${label.toLowerCase()}` }, { key: name, on: { change: (on) => set(on ? String(Math.ceil((control.min + control.max) / 2)) : '') } }), slider] : slider;
    }
  }
}

function propControls(page: Page, ctx: Ctx): Child {
  const controls = Object.entries(page.controls ?? {});
  if (controls.length === 0) return null;
  return [
    controls.map(([name, control]) => propControl(name, control, page.value?.(name, ctx.view), ctx)),
    Object.keys(ctx.view.props).length > 0 ? p('button', { label: 'Reset the props', icon: 'undo', kind: 'quiet' }, { key: 'reset-props', on: { press: () => ctx.go({ props: {} }) } }) : null,
  ];
}

const statusLine = (page: Page): HTMLElement => h('span', { class: 'as-status' }, mark(page.label === 'approved' ? 'check' : 'half', page.label === 'approved' ? 'success' : 'info'), LABELS[page.label]);

const stateSwitch = (page: Page, ctx: Ctx): Child => {
  if (!page.states || page.states.length === 0) return null;
  const active = page.states.some((item) => item.id === ctx.view.state) ? ctx.view.state : (page.states[0]?.id ?? 'normal');
  return h(
    'div',
    { class: 'state-pills', role: 'group', 'aria-label': 'State', 'data-k': 'states' },
    page.states.map((item) =>
      h(
        'button',
        {
          type: 'button',
          class: 'state-pill',
          'data-k': item.id,
          'aria-pressed': active === item.id,
          onclick: () => ctx.go({ state: item.id }),
        },
        item.label,
      ),
    ),
  );
};

/** Details that a person opened. */
const opened = new Map<string, boolean>();
function details(key: string, title: string, start: boolean, body: () => Child): HTMLElement {
  const isOpen = opened.get(key) ?? start;
  return h('div', { class: 'details', 'data-k': key }, p('disclosure', { open: isOpen }, { on: { change: (value) => (opened.set(key, value === true), redraw()) }, children: [h('span', null, title), isOpen ? h('div', { class: 'details-body' }, body()) : null] }));
}

const snippetsOf = (page: Page, ctx: Ctx, start: boolean): Child =>
  page.snippets?.(ctx).map(({ title, language, text }, i) => details(`${page.path}/${title}`, title, start && i === 0, () => p('code', { text, language, copyable: true, lines: 18 })));

const gapOf = (page: Page): Child => (page.gaps ? h('p', { class: 'gap', 'data-k': 'gap' }, h('strong', null, 'Not in this preview yet. '), inline(page.gaps)) : null);

function inspector(page: Page, ctx: Ctx, panes: Panes, bench: Child): HTMLElement {
  const { tweaks } = view,
    pairs = contrastPairs(ctx.tokens),
    low = pairs.filter((pair) => pair.ratio < pair.need).length,
    props = propControls(page, ctx),
    states = view.layout === 'studio' ? stateSwitch(page, ctx) : null,
    tools = view.layout === 'studio' && page.tools ? h('div', { class: 'inspector-tools', role: 'group', 'aria-label': 'Controls', 'data-k': 'tools' }, page.tools(ctx)) : null,
    slim = wide.matches && !panes.inspector,
    lines = view.look === 'dividers' || view.look === 'hairline';
  return h(
    'aside',
    { class: 'inspector', id: 'inspector', 'data-k': 'inspector', 'aria-label': 'Inspector', tabindex: -1, 'data-open': panel === 'inspector', 'data-slim': slim },
    wide.matches
      ? h('div', { class: 'pane-head', 'data-k': 'head' }, slim ? null : h('strong', null, 'Inspector'), paneButton('inspector', panes))
      : h('div', { class: 'pane-head', 'data-k': 'sheet' }, h('strong', null, 'Inspector'), p('button', { label: 'Close the inspector', icon: 'close', iconOnly: true, kind: 'quiet' }, { key: 'close', on: { press: close } })),
    slim
      ? null
      : [
          view.layout === 'studio'
            ? h(
                'section',
                { class: 'tweaks inspector-spec', 'data-k': `spec-${page.path}` },
                h('div', { class: 'spec-head' }, h('h1', { class: 'page-title spec-title', tabindex: -1 }, page.title), h('span', { class: 'as-badge' }, `v${page.version.replace(/\.0$/, '')}`)),
                statusLine(page),
                h('p', { class: 'spec-summary' }, inline(page.summary)),
                gapOf(page),
              )
            : null,
          states ? h('section', { class: 'tweaks', 'data-k': `states-${page.path}` }, h('h3', null, 'States'), states) : null,
          tools ? h('section', { class: 'tweaks', 'data-k': `tools-${page.path}` }, h('h3', null, 'Live controls'), tools) : null,
          bench ? h('section', { class: 'tweaks bench', 'data-k': `bench-${page.path}` }, bench) : null,
          props ? h('section', { class: 'tweaks', 'data-k': `props-${page.path}` }, h('h3', null, view.layout === 'docs' ? `Props of ${page.title.toLowerCase()}` : 'Props'), props) : null,
          h('section', { class: 'tweaks view-tweaks', 'data-k': 'theme' }, h('h3', null, 'Theme & direction'), themeSwitches()),
          h(
            'section',
            { class: 'tweaks', 'data-k': 'tokens' },
            h('h3', null, 'Tokens'),
            p('field', { kind: 'colour', value: tweaks.accent || (ctx.tokens['--as-accent'] ?? '#000000') }, { key: 'accent', name: 'Accent colour', on: { change: (value) => tweak({ accent: String(value).toLowerCase() }) } }),
            percentSlider('Radius scale', 'radius'),
            percentSlider('Line opacity', 'border', lines ? undefined : `${LOOKS[view.look].label} has no lines.`),
            percentSlider('Density scale', 'space'),
            p('select', { options: Object.entries(FONTS).map(([id, font]) => ({ id, label: font.label })), value: [tweaks.font] }, { key: 'font', name: 'Font family', on: { change: (ids) => tweak({ font: ((ids as string[])[0] ?? 'skin') as FontName }) } }),
            p('status', { kind: 'activity', value: low ? 'failed' : 'done', text: low ? `${low} of ${pairs.length} colour pairs are below their limit` : `All ${pairs.length} colour pairs reach their limit` }, { key: 'contrast' }),
            h(
              'div',
              { class: 'tweak-actions' },
              p('button', { label: 'Copy CSS tokens', icon: 'copy', kind: 'primary' }, { key: 'copy', on: { press: () => void copy(tokensAsCss(ctx.skin, view.mode, view.tweaks), 'the CSS tokens') } }),
              p('button', { label: 'Reset', icon: 'undo' }, { key: 'reset', on: { press: () => change({ tweaks: NO_TWEAKS }) } }),
            ),
            ctx.skin.note ? h('p', { class: 'as-caption' }, ctx.skin.note) : null,
          ),
          view.layout === 'studio' && page.rules
            ? h(
                'section',
                { class: 'tweaks', 'data-k': `rules-${page.path}` },
                h('h3', null, 'Design rules'),
                details(`${page.path}/rules`, `${page.rules.length} rules`, false, () => h('ul', { class: 'rules' }, page.rules?.map((rule) => h('li', null, inline(rule))))),
              )
            : null,
          h(
            'section',
            { class: 'tweaks', 'data-k': 'version' },
            h('h3', null, 'Version'),
            h('p', { class: 'version' }, h('strong', null, `v${page.version}`), statusLine(page)),
            h('ol', { class: 'changes' }, page.changes.map((one) => h('li', { 'data-k': one.version }, h('span', { class: 'as-caption' }, `v${one.version}, ${one.date}`), h('span', null, one.text)))),
          ),
          view.layout === 'studio' && page.below
            ? h('section', { class: 'tweaks inspector-below', 'data-k': `below-${page.path}` }, page.below(ctx))
            : null,
          view.layout === 'studio' && page.snippets
            ? h('section', { class: 'tweaks inspector-snippets', 'data-k': `snippets-${page.path}` }, h('h3', null, 'Code & contract'), snippetsOf(page, ctx, false))
            : null,
        ],
  );
}

// ---------------------------------------------------------------- resizable auto-scaling viewport canvas

interface Fit {
  readonly scale: number;
  readonly width: number;
  /** The height of the scaled picture on the screen. */
  readonly tall: number | null;
  /** The scaled width on screen so the interactive drag handle sits directly on the right edge. */
  readonly wide: number | null;
  /** The height that the page needs around an unscaled fluid thread window. */
  readonly around: number | null;
}
const fits = new Map<string, Fit>();
const fitStyle = ({ scale, tall, wide: scaledW, around }: Fit): Record<string, string> => ({
  ...(tall === null ? {} : { '--scale': scale.toFixed(4), '--tall': `${tall}px` }),
  ...(scaledW === null ? {} : { '--scaled-w': `${scaledW}px` }),
  ...(around === null ? {} : { '--around': `${around}px` }),
});

/** Interactive pointer drag handler for resizing the canvas viewport width smoothly between 360px and 1920px. */
function startViewportResize(event: PointerEvent, path: string): void {
  if (event.button !== 0) return;
  event.preventDefault();
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  target.dataset['dragging'] = 'true';
  const startX = event.clientX;
  const currentFit = fits.get(path);
  const startWidth = viewportWidth(view) ?? currentFit?.width ?? 1280;
  const currentScale = currentFit?.scale ?? 1;
  const [minW, maxW] = VIEWPORT_BOUNDS;

  const onMove = (moveEvent: PointerEvent): void => {
    const dx = moveEvent.clientX - startX;
    // Compensate for active auto-scale so dragging tracks naturally.
    const nextWidth = Math.round(Math.min(maxW, Math.max(minW, startWidth + dx / Math.max(0.25, currentScale))));
    if (nextWidth !== view.width) {
      view = { ...view, width: nextWidth };
      saveSoon();
      draw();
    }
  };

  const onEnd = (): void => {
    delete target.dataset['dragging'];
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onEnd);
    target.removeEventListener('pointercancel', onEnd);
  };

  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onEnd);
  target.addEventListener('pointercancel', onEnd);
}

function viewportBar(page: Page, fit: Fit | undefined, line: Child): HTMLElement {
  const targetW = viewportWidth(view);
  const actualW = targetW ?? fit?.width ?? 0;
  const pct = fit ? Math.round(fit.scale * 100) : 100;
  const badgeText = actualW > 0 ? `${actualW}px · ${pct}%` : 'Auto';
  const nextZoom: ZoomMode = view.zoom === 'fit' ? '100' : 'fit';

  return h(
    'div',
    { class: 'viewport-bar', 'data-k': 'viewport-bar', role: 'toolbar', 'aria-label': 'Canvas viewport size' },
    h(
      'div',
      { class: 'viewport-presets' },
      TOOLBAR_FRAMES.map((id) => {
        const preset = FRAMES[id];
        const active = view.width === null && view.frame === id;
        const label = preset.width ? `${preset.label} ${preset.width}` : preset.label;
        return h(
          'button',
          {
            type: 'button',
            class: 'vp-btn',
            'data-k': `vp-${id}`,
            'aria-pressed': active,
            onclick: () => change({ frame: id, width: null }),
          },
          label,
        );
      }),
    ),
    h(
      'div',
      { class: 'viewport-meta' },
      line ? h('div', { class: 'viewport-meter', 'data-k': 'measured' }, line) : null,
      h('span', { class: 'vp-badge', 'data-k': 'vp-badge', title: 'Logical viewport width and active scale' }, badgeText),
      targetW !== null
        ? h(
            'button',
            {
              type: 'button',
              class: 'vp-btn vp-zoom',
              'data-k': 'vp-zoom',
              'aria-pressed': view.zoom === '100',
              title: view.zoom === 'fit' ? 'Switch to 1:1 pixel view' : 'Auto-scale viewport to fit middle column',
              onclick: () => change({ zoom: nextZoom }),
            },
            view.zoom === 'fit' ? 'Auto-fit' : '1:1',
          )
        : null,
      view.width !== null
        ? h(
            'button',
            {
              type: 'button',
              class: 'vp-btn',
              'data-k': 'vp-reset',
              title: 'Reset custom dragged width to preset',
              onclick: () => change({ width: null }),
            },
            'Reset',
          )
        : null,
    ),
  );
}

function canvas(page: Page, ctx: Ctx, look: TokenMap, line: Child = null): HTMLElement {
  const targetW = viewportWidth(view),
    fit = fits.get(page.path),
    phone = view.width === null && view.frame === 'mobile',
    explicit = targetW !== null;
  const stageStyle: Record<string, string> = {
    ...inlineTokens(ctx.tokens),
    ...look,
    ...(explicit ? { width: phone ? `min(${targetW}px, 100%)` : `${targetW}px` } : {}),
  };
  return h(
    'div',
    { class: 'canvas', 'data-k': 'canvas', 'data-zoom': view.zoom },
    viewportBar(page, fit, line),
    h(
      'div',
      { class: 'room', 'data-room': page.path, 'data-explicit': explicit, 'data-zoom': view.zoom, style: fit ? fitStyle(fit) : {} },
      h(
        'div',
        { class: 'viewport-shell', 'data-k': 'viewport-shell' },
        h(
          'div',
          {
            class: 'stage',
            'data-as-theme': view.mode,
            'data-as-scheme': view.skin === 't3' || view.skin === 'ergon' || view.skin === 'demo' ? view.skin : null,
            'data-look': view.look,
            'data-as-device': view.frame === 'tv' && view.width === null ? 'tv' : null,
            style: stageStyle,
          },
          page.stage(ctx),
        ),
        h('button', {
          type: 'button',
          class: 'viewport-handle',
          'data-k': 'viewport-handle',
          'aria-label': `Resize viewport width (${targetW ?? fit?.width ?? 1280} px). Drag or use arrow keys.`,
          title: 'Drag to resize viewport (double-click to reset)',
          onpointerdown: (event: Event) => startViewportResize(event as PointerEvent, page.path),
          ondblclick: () => change({ width: null }),
          onkeydown: (event: Event) => {
            const e = event as KeyboardEvent;
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const step = e.shiftKey ? 80 : 20;
            const current = viewportWidth(view) ?? fit?.width ?? 1280;
            const [minW, maxW] = VIEWPORT_BOUNDS;
            const nextW = Math.min(maxW, Math.max(minW, current + (e.key === 'ArrowRight' ? step : -step)));
            change({ width: nextW });
          },
        }),
      ),
    ),
  );
}

const headOf = (page: Page, level: 'h1' | 'h2'): HTMLElement =>
  h('header', { class: 'page-head' }, h('div', { class: 'page-name' }, h(level, { class: 'page-title', tabindex: -1 }, page.title), h('span', { class: 'as-badge' }, `v${page.version.replace(/\.0$/, '')}`), statusLine(page)), h('p', null, page.summary));

function studio(page: Page, ctx: Ctx, look: TokenMap, bench: Child): HTMLElement {
  const line = page.measured?.(ctx) ?? null;
  return h(
    'div',
    { class: 'page page-studio', 'data-k': `studio-${page.path}`, 'data-page': page.path },
    bench ? h('div', { class: 'bench bench-row-only', 'data-k': 'bench' }, bench) : null,
    canvas(page, ctx, look, line),
  );
}

function section(page: Page, ctx: Ctx, look: TokenMap): HTMLElement {
  const props = propControls(page, ctx);
  return h(
    'section',
    { class: 'page chapter-part', 'data-k': `docs-${page.path}`, 'data-page': page.path, 'aria-label': page.title },
    headOf(page, 'h2'),
    page.rules ? h('ul', { class: 'rules', 'data-k': 'rules' }, page.rules.map((rule) => h('li', null, inline(rule)))) : null,
    h('div', { class: 'play', 'data-k': 'play' }, page.tools ? h('div', { class: 'toolbar', role: 'group', 'aria-label': 'Demo', 'data-k': 'tools' }, page.tools(ctx)) : null, stateSwitch(page, ctx), page.panel ? h('div', { class: 'bench bench-row-only', 'data-k': 'bench' }, page.panel(ctx)) : null, canvas(page, ctx, look, page.measured?.(ctx))),
    props ? details(`${page.path}/props`, 'Change the props', false, () => h('div', { class: 'prop-grid' }, props)) : null,
    snippetsOf(page, ctx, true),
    page.below ? h('div', { class: 'below', 'data-k': 'below' }, page.below(ctx)) : null,
    gapOf(page),
  );
}

function guide(shown: readonly Page[], ctxOf: (page: Page) => Ctx, look: TokenMap): Child {
  const group = pageAt(view.path).group,
    at = chapters.indexOf(group),
    first = (step: number): Page | undefined => pages.find((page) => page.group === chapters[at + step]);
  const turn = (page: Page | undefined, label: string): Child => (page ? h('a', { class: 'turn', href: hrefOf(page.path), 'data-nav': page.path, 'data-k': label }, h('span', { class: 'as-caption' }, label), h('strong', null, page.group)) : null);
  return [
    h('header', { class: 'chapter-head', 'data-k': `chapter-${group}` }, h('p', { class: 'as-caption' }, `Chapter ${at + 1} of ${chapters.length}`), h('h1', null, group), h('p', null, CHAPTERS[group] ?? '')),
    shown.map((page) => section(page, ctxOf(page), look)),
    h('nav', { class: 'turns', 'data-k': 'turns', 'aria-label': 'Chapters' }, turn(first(-1), 'Previous chapter'), turn(first(1), 'Next chapter')),
  ];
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
  listed = '',
  dialog: HTMLElement | null = null,
  before: HTMLElement | null = null;

function paint(): void {
  if (view.mode === painted) return;
  painted = view.mode;
  const root = document.documentElement,
    tokens = chromeTokens(view.mode);
  root.dataset['asTheme'] = view.mode;
  for (const [name, value] of Object.entries({ ...inlineTokens(tokens), ...lookTokens('tonal', tokens, view.mode), ...CANVAS[view.mode] })) root.style.setProperty(name, value);
}

function draw(): void {
  const shown = shownIn(view),
    page = pageAt(view.path),
    skin = skins.find((one) => one.id === view.skin) ?? AGNOSTIC,
    tokens = stageTokens(skin, view.mode, view.tweaks, view.frame === 'tv' && view.width === null),
    look = lookTokens(view.look, tokens, view.mode);
  const made = new Map<string, Ctx>();
  const ctxOf = ({ path }: Page): Ctx => {
    const old = made.get(path);
    if (old) return old;
    const ctx: Ctx = { view: viewAt(path), skin, tokens, go: ({ path: to, ...rest }) => (to !== undefined && to !== path ? visit(to) : change(rest, path)), href: hrefOf, redraw, copy: (text, what) => void copy(text, what) };
    made.set(path, ctx);
    return ctx;
  };
  const docs = view.layout === 'docs',
    panes = panesOpen(view, page.wants, innerWidth),
    bench = page.panel?.(ctxOf(page)) ?? null,
    inPane = wide.matches && panes.inspector;
  document.title = `${page.title} · Agent Surfaces`;
  paint();
  app.dataset['layout'] = view.layout;
  app.toggleAttribute('data-left-slim', !panes.pages);
  app.toggleAttribute('data-right-slim', !panes.inspector);
  render(
    app,
    bar(),
    list(panes),
    h('main', { class: 'main', id: 'main', 'data-k': 'main', tabindex: -1 }, docs ? h('div', { class: 'guide', 'data-k': 'guide' }, guide(shown, ctxOf, look)) : studio(page, ctxOf(page), look, inPane ? null : bench)),
    inspector(page, ctxOf(page), panes, inPane && !docs ? bench : null),
    panel === 'pages' ? h('div', { class: 'shade', 'data-k': 'shade', onclick: close }) : null,
    h('div', { class: 'note', 'data-k': 'note', role: 'status' }, note ? h('span', null, note) : null),
  );
  for (const one of shown) {
    const stage = app.querySelector<HTMLElement>(`[data-room="${one.path}"] .stage`);
    if (stage) one.after?.(stage, ctxOf(one));
  }
  app.toggleAttribute('data-fills', windowIn(app) !== null);
  watch();
  if (listed !== view.path) {
    listed = view.path;
    if (wide.matches) app.querySelector('.pages [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  const now = app.querySelector<HTMLElement>('.stage [data-takes-focus]');
  if (now && now !== dialog) {
    before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    now.focus({ preventScroll: true });
  } else if (!now && dialog) before?.focus({ preventScroll: true });
  dialog = now;
}

// ---------------------------------------------------------------- auto-scaling viewport observer

let fitting = 0;
const watched = new Set<Element>();
const sizes = new ResizeObserver(() => {
  fitting ||= requestAnimationFrame(() => {
    fitting = 0;
    fit();
  });
});

function watch(): void {
  const now = new Set(app.querySelectorAll('.room, .room .stage'));
  for (const el of watched) if (!now.has(el)) (sizes.unobserve(el), watched.delete(el));
  for (const el of now) if (!watched.has(el)) (sizes.observe(el), watched.add(el));
  fit();
}

const windowIn = (within: Element): Element | null => (wide.matches && view.layout === 'studio' && viewportWidth(view) === null ? within.querySelector('.workspace, [data-window]') : null);

/** Reserves room on both sides of the centred frame so the 17px right-edge drag handle is never clipped. */
const HANDLE_SPACE = 36;

function fit(): void {
  let news = false;
  for (const room of app.querySelectorAll<HTMLElement>('.room')) {
    const stage = room.querySelector<HTMLElement>('.stage');
    if (!stage) continue;
    const path = room.dataset['room'] ?? '',
      old = fits.get(path),
      targetW = viewportWidth(view),
      real = targetW === null,
      width = stage.offsetWidth || targetW || room.clientWidth;
    const avail = Math.max(200, room.clientWidth - HANDLE_SPACE);
    const scale = real || view.zoom === '100' ? 1 : Math.min(1, avail / (width || 1));
    const thread = windowIn(stage),
      around = thread && heightAround(thread.getBoundingClientRect(), room.parentElement?.getBoundingClientRect().bottom ?? 0, app.querySelector('.main')?.scrollTop ?? 0);
    const tall = real ? null : Math.ceil(stage.offsetHeight * scale);
    const scaledW = real ? null : Math.ceil(width * scale);
    const next: Fit = { width, scale, tall, wide: scaledW, around };
    fits.set(path, next);
    const style = fitStyle(next);
    for (const name of ['--scale', '--tall', '--scaled-w', '--around']) room.style.setProperty(name, style[name] ?? null);
    if (!old || Math.abs(old.scale - scale) > 0.004 || old.width !== width || old.tall !== tall) news = true;
  }
  if (news) redraw();
}

addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && panel && !event.defaultPrevented) close();
});
wide.addEventListener('change', () => ((panel = null), draw()));
addEventListener('resize', redraw);
setInterval(() => tick(app, Date.now()), 1000);

draw();
save();
if (view.layout === 'docs') arrive();
