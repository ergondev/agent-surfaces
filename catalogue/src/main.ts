// The catalogue around the previews. It opens with the complete agent UI. The studio shows one page between the list of pages and
// the inspector, and the guide shows a complete chapter from top to bottom. The address holds the whole view, so one link gives
// the same picture to everybody.
import { h, render, type Child } from './dom.js';
import { LOOKS, LOOK_NAMES, lookTokens, type LookName } from './looks.js';
import { heightAround } from './measure.js';
import { bestMatch, navOf, type NavArea } from './nav.js';
import { AGNOSTIC, BUILT_IN, COBALT, parseOverlay, type Skin, type TokenMap } from './overlay.js';
import { CHAPTERS, LABELS, type Ctx, type Page } from './page.js';
import { HOME, allPages } from './pages/index.js';
import { icon, inline, mark, p, setAssets, setCopy, tick } from './preview/draw.js';
import type { Control } from './specs.js';
import { CANVAS, DENSITIES, FONTS, NO_TWEAKS, chromeTokens, contrastPairs, stageTokens, tokensAsCss, type DensityName, type FontName, type Mode, type Tweaks } from './theme.js';
import { FRAMES, LAYOUTS, LIMITS, densityName, formatView, panesName, panesOpen, parseView, type FrameName, type LayoutName, type Panes, type View } from './view.js';

interface Boot {
  readonly base: string;
  readonly version: string;
  readonly date: string;
  readonly sha: string;
  readonly overlay: unknown;
}

const boot = JSON.parse(document.getElementById('catalogue-boot')?.textContent ?? '{}') as Boot;
const overlay = parseOverlay(boot.overlay);
const skins: readonly Skin[] = [...BUILT_IN, ...overlay.skins];
const pages = allPages();
const chapters = [...new Set(pages.map((page) => page.group))];
const byPath = new Map(pages.map((page) => [page.path, page]));

const app = document.getElementById('app') as HTMLElement;
/** Below this width the list of pages and the inspector open over the canvas. */
const wide = matchMedia('(min-width: 1180px)');
/** From this width up, each switch in the bar shows all of its options. */
const roomy = matchMedia('(min-width: 1560px)');

const known = {
  paths: new Map(pages.map((page) => [page.path, new Set(page.states?.map((state) => state.id))])),
  skins: new Set(skins.map((skin) => skin.id)),
  home: HOME,
  skin: COBALT.id,
  mode: 'dark',
} as const;

const readAddress = (): View => parseView(location.pathname, location.search, boot.base, known);

let view = readAddress(),
  panel: 'pages' | 'inspector' | null = null,
  note = '',
  /** What a person types to find a page. */
  query = '',
  /** The reference in the list of pages. Null: it is open only while one of its pages is on the screen. */
  reference: boolean | null = null;

// ---------------------------------------------------------------- what is on the screen

const FRESH = { state: 'normal', props: {} } as const;
/** In the guide each section has its own state and props. The address holds the ones of the section that a person used or read last. */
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

/** A slider changes the view many times in a second, and a browser limits how often the address can change. */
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
  // A page of the reference always shows its place in the list, also after a person closed that part.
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

/** A scroll that the page makes by itself does not choose another section. */
let still = 0;

/** A page starts at its top, and a screen reader starts at its title. */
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

/** In the guide, the list of pages follows the section that a person reads. */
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

/** One switch of the catalogue. `open`: it shows all options. Otherwise it is a menu. */
const switcher = (name: string, options: readonly (readonly [string, string])[], value: string, use: (id: string) => void, open: boolean): HTMLElement =>
  h('div', { class: 'switch', 'data-k': name, 'data-open': open }, p('select', { view: open ? 'segments' : 'menu', options: options.map(([id, label]) => ({ id, label })), value: [value] }, { key: name, name, scope: 'catalogue', on: { change: (ids) => use((ids as string[])[0] ?? value) } }));

const layoutSwitch = (): HTMLElement => switcher('Layout', Object.entries(LAYOUTS), view.layout, (layout) => change({ layout: layout as LayoutName }), true);
const directionSwitch = (): HTMLElement => switcher('Direction', LOOK_NAMES.map((name) => [name, LOOKS[name].short]), view.look, (look) => change({ look: look as LookName }), roomy.matches);

function viewSwitches(open: boolean): readonly HTMLElement[] {
  const density = densityName(view.tweaks.space);
  return [
    switcher('Skin', skins.map((skin) => [skin.id, skin.label]), view.skin, (skin) => change({ skin }), false),
    switcher('Mode', [['dark', 'Dark'], ['light', 'Light']], view.mode, (mode) => change({ mode: mode as Mode }), wide.matches),
    switcher(
      'Density',
      [['compact', 'Compact'], ['balanced', 'Balanced'], ['spacious', 'Spacious'], ...(density || open ? [] : [['', 'Custom'] as const])],
      density ?? '',
      (name) => Object.hasOwn(DENSITIES, name) && change({ tweaks: { ...view.tweaks, space: DENSITIES[name as DensityName] } }),
      open,
    ),
    switcher('Frame', Object.entries(FRAMES).map(([id, frame]) => [id, frame.label]), view.frame, (frame) => change({ frame: frame as FrameName }), false),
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

// ---------------------------------------------------------------- the top bar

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
        h('img', { src: `${boot.base}favicon.svg`, alt: '', width: 24, height: 24 }),
        h('strong', null, 'Agent Surfaces'),
        h('span', { class: 'as-badge' }, `v${boot.version} · Living Preview`),
        h('span', { class: 'build', title: 'Build date and commit' }, `${built} · ${boot.sha}`),
      ),
      wide.matches ? layoutSwitch() : null,
      opener('inspector', 'Tweak', 'settings'),
    ),
    h('div', { class: 'switches', role: 'group', 'aria-label': 'How to look at it' }, wide.matches ? null : layoutSwitch(), directionSwitch(), wide.matches ? viewSwitches(roomy.matches) : null),
  );
}

// ---------------------------------------------------------------- the two side panes

/** Each side pane has its own button, and a closed one stays as a slim rail. */
function paneButton(id: keyof Panes, panes: Panes): HTMLElement {
  const isOpen = panes[id],
    says = `${isOpen ? 'Close' : 'Open'} the ${id === 'pages' ? 'list of pages' : 'inspector'}`;
  return h(
    'button',
    { type: 'button', class: 'as-button pane-button', 'data-kind': 'quiet', 'data-icon-only': true, 'data-k': 'pane', 'aria-expanded': isOpen, 'aria-controls': id, title: says, 'aria-label': says, onclick: () => change({ panes: panesName({ ...panes, [id]: !isOpen }) }) },
    icon(isOpen ? 'close' : id === 'pages' ? 'table' : 'settings'),
  );
}

const hrefOf = (path: string): string => formatView({ ...view, path, ...FRESH }, boot.base);

/** One part of the list. The reference has a switch, so its 28 names never stand between a person and the live surfaces. */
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
    wide.matches ? h('div', { class: 'pane-head', 'data-k': 'head' }, slim ? null : h('strong', null, 'Pages'), paneButton('pages', panes)) : null,
    slim
      ? null
      : [
          p(
            'field',
            { value: query, kind: 'search', placeholder: 'Find a page' },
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

function inspector(page: Page, ctx: Ctx, panes: Panes, bench: Child): HTMLElement {
  const { tweaks } = view,
    pairs = contrastPairs(ctx.tokens),
    low = pairs.filter((pair) => pair.ratio < pair.need).length,
    props = propControls(page, ctx),
    slim = wide.matches && !panes.inspector,
    lines = view.look === 'dividers' || view.look === 'hairline';
  return h(
    'aside',
    { class: 'inspector', id: 'inspector', 'data-k': 'inspector', 'aria-label': 'Inspector', tabindex: -1, 'data-open': panel === 'inspector', 'data-slim': slim },
    wide.matches
      ? h('div', { class: 'pane-head', 'data-k': 'head' }, slim ? null : h('strong', null, 'Tweak'), paneButton('inspector', panes))
      : h('div', { class: 'pane-head', 'data-k': 'sheet' }, h('strong', null, 'Tweak'), p('button', { label: 'Close the inspector', icon: 'close', iconOnly: true, kind: 'quiet' }, { key: 'close', on: { press: close } })),
    slim
      ? null
      : [
          wide.matches ? null : h('section', { class: 'tweaks view-tweaks', 'data-k': 'view' }, h('h3', null, 'View'), viewSwitches(false)),
          bench ? h('section', { class: 'tweaks bench', 'data-k': `bench-${page.path}` }, bench) : null,
          props ? h('section', { class: 'tweaks', 'data-k': `props-${page.path}` }, h('h3', null, view.layout === 'docs' ? `Props of ${page.title.toLowerCase()}` : 'Props'), props) : null,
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
          h(
            'section',
            { class: 'tweaks', 'data-k': 'version' },
            h('h3', null, 'Version'),
            h('p', { class: 'version' }, h('strong', null, `v${page.version}`), statusLine(page)),
            h('ol', { class: 'changes' }, page.changes.map((one) => h('li', { 'data-k': one.version }, h('span', { class: 'as-caption' }, `v${one.version}, ${one.date}`), h('span', null, one.text)))),
          ),
        ],
  );
}

// ---------------------------------------------------------------- the canvas

interface Fit {
  readonly scale: number;
  readonly width: number;
  /** The height of the picture on the screen. The real size needs none. */
  readonly tall: number | null;
  /** The height that the page needs around the window of a thread. Null: no window fills this page. */
  readonly around: number | null;
}
/** What the browser measured for each canvas. */
const fits = new Map<string, Fit>();
const fitStyle = ({ scale, tall, around }: Fit): Record<string, string> => ({
  ...(tall === null ? {} : { '--scale': scale.toFixed(4), '--tall': `${tall}px` }),
  ...(around === null ? {} : { '--around': `${around}px` }),
});

function canvas(page: Page, ctx: Ctx, look: TokenMap, line: Child = null): HTMLElement {
  const frame = FRAMES[view.frame],
    fit = fits.get(page.path),
    phone = view.frame === 'mobile';
  const width = fit?.width ?? frame.width;
  return h(
    'div',
    { class: 'canvas', 'data-k': 'canvas' },
    h('p', { class: 'as-caption on-canvas' }, `${frame.label}${view.frame === 'tv' ? ', seen from three metres' : ''}${width ? `, ${width} px wide` : ''}${fit && fit.scale < 0.995 ? `, shown at ${Math.round(fit.scale * 100)}%` : ''}`),
    line ? h('div', { class: 'on-canvas', 'data-k': 'measured' }, line) : null,
    h(
      'div',
      { class: 'room', 'data-room': page.path, style: fit ? fitStyle(fit) : {} },
      h(
        'div',
        { class: 'stage', 'data-as-theme': view.mode, 'data-look': view.look, 'data-as-device': view.frame === 'tv' ? 'tv' : null, style: { ...inlineTokens(ctx.tokens), ...look, ...(frame.width === null ? {} : { width: phone ? `min(${frame.width}px, 100%)` : `${frame.width}px` }) } },
        page.stage(ctx),
      ),
    ),
  );
}

const stateSwitch = (page: Page, ctx: Ctx): Child =>
  page.states ? h('div', { class: 'toolbar', role: 'group', 'aria-label': 'State', 'data-k': 'states' }, p('select', { view: 'segments', options: page.states, value: [ctx.view.state] }, { key: 'state', scope: page.path, on: { change: (ids) => ctx.go({ state: (ids as string[])[0] ?? 'normal' }) } })) : null;

/** Details that a person opened. The first snippet of a section of the guide is open from the start. */
const opened = new Map<string, boolean>();
function details(key: string, title: string, start: boolean, body: () => Child): HTMLElement {
  const isOpen = opened.get(key) ?? start;
  return h('div', { class: 'details', 'data-k': key }, p('disclosure', { open: isOpen }, { on: { change: (value) => (opened.set(key, value === true), redraw()) }, children: [h('span', null, title), isOpen ? h('div', { class: 'details-body' }, body()) : null] }));
}

const snippetsOf = (page: Page, ctx: Ctx, start: boolean): Child =>
  page.snippets?.(ctx).map(({ title, language, text }, i) => details(`${page.path}/${title}`, title, start && i === 0, () => p('code', { text, language, copyable: true, lines: 18 })));

const headOf = (page: Page, level: 'h1' | 'h2'): HTMLElement =>
  h('header', { class: 'page-head' }, h('div', { class: 'page-name' }, h(level, { class: 'page-title', tabindex: -1 }, page.title), h('span', { class: 'as-badge' }, `v${page.version.replace(/\.0$/, '')}`), statusLine(page)), h('p', null, page.summary));

const gapOf = (page: Page): Child => (page.gaps ? h('p', { class: 'gap', 'data-k': 'gap' }, h('strong', null, 'Not in this preview yet. '), inline(page.gaps)) : null);

function studio(page: Page, ctx: Ctx, look: TokenMap, bench: Child): HTMLElement {
  const states = stateSwitch(page, ctx),
    tools = page.tools ? h('div', { class: 'toolbar', role: 'group', 'aria-label': 'Demo', 'data-k': 'tools' }, page.tools(ctx)) : null,
    line = page.measured?.(ctx) ?? null,
    beside = wide.matches ? line : null;
  return h(
    'div',
    { class: 'page', 'data-k': `studio-${page.path}`, 'data-page': page.path },
    // The buttons share a line with the states or with the name, so the surface gets the height.
    h('div', { class: 'page-top', 'data-k': 'top' }, headOf(page, 'h1'), states ? null : tools, beside),
    states ? h('div', { class: 'page-bar', 'data-k': 'bar' }, states, tools) : null,
    bench ? h('div', { class: 'bench bench-row-only', 'data-k': 'bench' }, bench) : null,
    canvas(page, ctx, look, beside ? null : line),
    page.below ? h('div', { class: 'below', 'data-k': 'below' }, page.below(ctx)) : null,
    h('div', { class: 'below', 'data-k': 'more' }, gapOf(page), page.rules ? details(`${page.path}/rules`, 'Rules', false, () => h('ul', { class: 'rules' }, page.rules?.map((rule) => h('li', null, inline(rule))))) : null, snippetsOf(page, ctx, false)),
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

/** On a phone a row of options scrolls to the side. A new choice comes into view once, and then the row is free again. */
const chosenIn = new WeakMap<Element, string>();
function reveal(): void {
  for (const row of app.querySelectorAll<HTMLElement>(".toolbar > [data-view='segments']")) {
    const option = row.querySelector('input:checked')?.closest('label'),
      name = option?.textContent ?? '',
      first = !chosenIn.has(row);
    if (!option || chosenIn.get(row) === name) continue;
    chosenIn.set(row, name);
    // A part of the next option is visible too, so a person sees that the row continues.
    const more = 40,
      edge = row.getBoundingClientRect(),
      { left, right } = option.getBoundingClientRect(),
      by = right + more > edge.right ? right + more - edge.right : left - more < edge.left ? left - more - edge.left : 0;
    if (by !== 0) row.scrollBy({ left: by, behavior: first || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }
}

let painted = '',
  listed = '',
  dialog: HTMLElement | null = null,
  before: HTMLElement | null = null;

/** The catalogue has its own neutral colours and never follows a skin. So everything that a switch changes is the component. */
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
    tokens = stageTokens(skin, view.mode, view.tweaks, view.frame === 'tv'),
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
    const stage = app.querySelector<HTMLElement>(`[data-room="${one.path}"] > .stage`);
    if (stage) one.after?.(stage, ctxOf(one));
  }
  app.toggleAttribute('data-fills', windowIn(app) !== null);
  watch();
  reveal();
  if (listed !== view.path) {
    listed = view.path;
    if (wide.matches) app.querySelector('.pages [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  // Focus goes into a dialog when it opens, and comes back when it closes.
  const now = app.querySelector<HTMLElement>('.stage [data-takes-focus]');
  if (now && now !== dialog) {
    before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    now.focus({ preventScroll: true });
  } else if (!now && dialog) before?.focus({ preventScroll: true });
  dialog = now;
}

// ---------------------------------------------------------------- a frame keeps its real width, and becomes smaller only on the screen

let fitting = 0;
const watched = new Set<Element>();
// In the next picture, because a change of size inside the observer starts the observer again.
const sizes = new ResizeObserver(() => {
  fitting ||= requestAnimationFrame(() => {
    fitting = 0;
    fit();
  });
});

function watch(): void {
  const now = new Set(app.querySelectorAll('.room, .room > .stage'));
  for (const el of watched) if (!now.has(el)) (sizes.unobserve(el), watched.delete(el));
  for (const el of now) if (!watched.has(el)) (sizes.observe(el), watched.add(el));
  fit();
}

/** The window of a thread, when it has its real size and stands alone on a page of the studio. It then fills the page. */
const windowIn = (within: Element): Element | null => (wide.matches && view.layout === 'studio' && FRAMES[view.frame].width === null ? within.querySelector('.workspace, [data-window]') : null);

function fit(): void {
  let news = false;
  for (const room of app.querySelectorAll<HTMLElement>('.room')) {
    const stage = room.firstElementChild as HTMLElement,
      path = room.dataset['room'] ?? '',
      old = fits.get(path);
    // A phone never shows a smaller picture of a phone: its frame takes the width that is there, so each target keeps its size.
    const width = stage.offsetWidth,
      scale = Math.min(1, room.clientWidth / (width || 1)),
      real = FRAMES[view.frame].width === null;
    const thread = windowIn(stage),
      around = thread && heightAround(thread.getBoundingClientRect(), room.parentElement?.getBoundingClientRect().bottom ?? 0, app.querySelector('.main')?.scrollTop ?? 0);
    const next: Fit = { width, scale, tall: real ? null : Math.ceil(stage.offsetHeight * scale), around };
    fits.set(path, next);
    const style = fitStyle(next);
    for (const name of ['--scale', '--tall', '--around']) room.style.setProperty(name, style[name] ?? null);
    if (!old || Math.abs(old.scale - scale) > 0.004 || old.width !== width) news = true;
  }
  if (news) redraw();
}

addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && panel && !event.defaultPrevented) close();
});
for (const query of [wide, roomy]) query.addEventListener('change', () => ((panel = null), draw()));
addEventListener('resize', redraw);
setInterval(() => tick(app, Date.now()), 1000);

draw();
save();
if (view.layout === 'docs') arrive();
