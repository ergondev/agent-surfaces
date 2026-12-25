// The address holds the whole picture. The path names the thing, and the query holds how to look at it.
import { DEFAULT_LOOK, LOOKS, type LookName } from './looks.js';
import { DENSITIES, FONTS, NO_TWEAKS, isHex, type DensityName, type FontName, type Mode, type Tweaks } from './theme.js';

/** `studio`: the pages, one live canvas and the inspector side by side. `docs`: a guide that a person reads from top to bottom. */
export const LAYOUTS = { studio: 'Studio', docs: 'Docs' } as const;
export type LayoutName = keyof typeof LAYOUTS;

/** `fit` has no width of its own: it takes the width that is there, at its real size. */
export const FRAMES = {
  fit: { label: 'Real size', width: null },
  mobile: { label: 'Mobile', width: 390 },
  desktop: { label: 'Desktop', width: 1024 },
  wide: { label: 'Wide', width: 1440 },
  tv: { label: 'TV', width: 1920 },
} as const;
export type FrameName = keyof typeof FRAMES;

/** `auto`: the side panes are open when the surface keeps its real size beside them. The other names say which ones a person opened: both, none, or only one. */
export const PANES = ['auto', 'open', 'closed', 'pages', 'inspector'] as const;
export type PanesName = (typeof PANES)[number];

export interface Panes {
  readonly pages: boolean;
  readonly inspector: boolean;
}
export const panesName = ({ pages, inspector }: Panes): PanesName => (pages && inspector ? 'open' : pages ? 'pages' : inspector ? 'inspector' : 'closed');

export interface View {
  /** For example `primitives/button`. */
  readonly path: string;
  readonly layout: LayoutName;
  readonly look: LookName;
  readonly panes: PanesName;
  readonly skin: string;
  readonly mode: Mode;
  readonly frame: FrameName;
  readonly tweaks: Tweaks;
  /** The example state of the open component. */
  readonly state: string;
  /** Changed props of the open component, as texts. The control of each prop knows its type. */
  readonly props: Readonly<Record<string, string>>;
}

export interface Known {
  /** Each page, with the states that it has. */
  readonly paths: ReadonlyMap<string, ReadonlySet<string>>;
  readonly skins: ReadonlySet<string>;
  readonly home: string;
  readonly skin: string;
  readonly mode: Mode;
}

export const LIMITS = { radius: [0, 2], border: [0, 1], space: [0.6, 1.5] } as const;

const has = (table: object, key: string | null): boolean => key !== null && Object.prototype.hasOwnProperty.call(table, key);

function number(raw: string | null, [min, max]: readonly [number, number], fallback: number): number {
  const value = raw === null || raw.trim() === '' ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** Widths in pixels, the same as in studio.css: the edges of the page and of the canvas, both side panes, and a pane that is only a slim rail. */
const SPACE = { edges: 112, pages: 240, inspector: 304, rail: 56 } as const;

/** Which side panes are open. The guide needs only the list of pages. A page that needs more width gets it first from the inspector and then from the list. */
export function panesOpen(view: Pick<View, 'layout' | 'panes' | 'frame'>, wants: number | undefined, screen: number): Panes {
  if (view.panes !== 'auto') return { pages: view.panes === 'open' || view.panes === 'pages', inspector: view.panes === 'open' || view.panes === 'inspector' };
  if (view.layout === 'docs') return { pages: true, inspector: false };
  const need = view.frame === 'fit' ? (wants ?? 0) : 0,
    free = screen - SPACE.edges - SPACE.pages;
  return { pages: free - SPACE.rail >= need, inspector: free - SPACE.inspector >= need };
}

export const densityName = (space: number): DensityName | null =>
  (Object.keys(DENSITIES) as DensityName[]).find((name) => DENSITIES[name] === space) ?? null;

/** Reads any address. A part that is not known falls back to its default, so an old link still opens. */
export function parseView(pathname: string, search: string, base: string, known: Known): View {
  const inside = pathname.startsWith(base) ? pathname.slice(base.length) : '';
  let path = inside.replace(/^\/+|\/+$/g, '').replace(/\/?index\.html$/, '');
  if (!known.paths.has(path)) path = known.home;
  const query = new URLSearchParams(search);
  const skin = query.get('skin'),
    mode = query.get('mode'),
    frame = query.get('frame'),
    density = query.get('density'),
    font = query.get('font'),
    layout = query.get('layout'),
    look = query.get('direction'),
    panes = query.get('panes'),
    state = query.get('state') ?? 'normal',
    accent = `#${query.get('accent') ?? ''}`;
  const props: Record<string, string> = {};
  for (const [name, value] of query) if (/^p\.[a-zA-Z]+$/.test(name)) props[name.slice(2)] = value;
  return {
    path,
    layout: has(LAYOUTS, layout) ? (layout as LayoutName) : 'studio',
    look: has(LOOKS, look) ? (look as LookName) : DEFAULT_LOOK,
    panes: PANES.includes(panes as PanesName) ? (panes as PanesName) : 'auto',
    skin: skin !== null && known.skins.has(skin) ? skin : known.skin,
    mode: mode === 'dark' || mode === 'light' ? mode : known.mode,
    frame: has(FRAMES, frame) ? (frame as FrameName) : 'fit',
    tweaks: {
      accent: isHex(accent) ? accent.toLowerCase() : NO_TWEAKS.accent,
      radius: number(query.get('radius'), LIMITS.radius, NO_TWEAKS.radius),
      border: number(query.get('border'), LIMITS.border, NO_TWEAKS.border),
      space: has(DENSITIES, density) ? DENSITIES[density as DensityName] : number(density, LIMITS.space, NO_TWEAKS.space),
      font: has(FONTS, font) ? (font as FontName) : NO_TWEAKS.font,
    },
    state: known.paths.get(path)?.has(state) ? state : 'normal',
    props,
  };
}

/** Layout, direction, skin, mode, frame and density are always in the address, so one link gives the same picture on each screen. */
export function formatView(view: View, base: string): string {
  const { tweaks } = view;
  const query = new URLSearchParams({
    layout: view.layout,
    direction: view.look,
    skin: view.skin,
    mode: view.mode,
    frame: view.frame,
    density: densityName(tweaks.space) ?? String(tweaks.space),
  });
  if (view.panes !== 'auto') query.set('panes', view.panes);
  if (tweaks.accent) query.set('accent', tweaks.accent.slice(1));
  if (tweaks.radius !== NO_TWEAKS.radius) query.set('radius', String(tweaks.radius));
  if (tweaks.border !== NO_TWEAKS.border) query.set('border', String(tweaks.border));
  if (tweaks.font !== NO_TWEAKS.font) query.set('font', tweaks.font);
  if (view.state !== 'normal') query.set('state', view.state);
  for (const [name, value] of Object.entries(view.props)) query.set(`p.${name}`, value);
  return `${base}${view.path}?${query.toString()}`;
}
