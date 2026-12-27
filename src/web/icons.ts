import type { IconV1 } from '../contracts/primitives.v1.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * All 64 closed icon names from `IconV1` mapped to concise SVG path data on a 16x16 viewBox.
 * Pure DOM creation is used (never `innerHTML`).
 */
export const ICON_PATHS: Readonly<Record<IconV1, string>> = {
  add: 'M8 3v10M3 8h10',
  archive: 'M2 4h12v3H2zM3 7v6h10V7M6 10h4',
  'arrow-down': 'M8 3v10M4 9l4 4 4-4',
  'arrow-up': 'M8 13V3M4 7l4-4 4 4',
  attach: 'M14.3 7.4l-6.1 6.1a4 4 0 0 1-5.7-5.7l5.7-5.7A2.7 2.7 0 1 1 12 5.9l-5.7 5.7a1.3 1.3 0 0 1-1.9-1.9l5.7-5.6',
  branch: 'M5 3v10M11 3v3a3 3 0 0 1-3 3H5',
  check: 'M3 8.5l3.2 3.2L13 5',
  'chevron-down': 'M4 6l4 4 4-4',
  'chevron-right': 'M6 4l4 4-4 4',
  circle: 'M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3z',
  clock: 'M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3zM8 5v3l2 1.5',
  close: 'M4 4l8 8M12 4l-8 8',
  code: 'M5.5 5L2.5 8l3 3M10.5 5l3 3-3 3M9 3.5l-2 9',
  comment: 'M3 3.5h10v7H6.5L3 13z',
  copy: 'M5.5 5.5H13v7.5H5.5zM3 10.5V3h7.5',
  cost: 'M8 2.5v11M10.5 5a2 2 0 0 0-2-1.2H7a1.7 1.7 0 0 0 0 3.4h2a1.7 1.7 0 0 1 0 3.4H7a2 2 0 0 1-2-1.2',
  database: 'M3 4.5c0-1.1 2.2-2 5-2s5 .9 5 2-2.2 2-5 2-5-.9-5-2zM3 4.5v7c0 1.1 2.2 2 5 2s5-.9 5-2v-7M3 8c0 1.1 2.2 2 5 2s5-.9 5-2',
  diff: 'M4.5 3v6M2.5 6h4M10 10h3.5M11.7 4v3M2.5 13h11',
  document: 'M4 2.5h5.5l3 3v8H4zM9.5 2.5v3h3M6 8h4M6 10.5h4',
  download: 'M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13h10',
  edit: 'M10.5 3l2.5 2.5L6 12.5H3.5V10z',
  error: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 5v3.5M8 11h.01',
  external: 'M9 3h4v4M13 3L7.5 8.5M6.5 4H3v9h9V9.5',
  eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4z',
  file: 'M4 2.5h5.5l3 3v8H4zM9.5 2.5v3h3',
  filter: 'M2.5 3.5h11L9.5 8v4.5l-3-1.5V8z',
  folder: 'M2.5 4h4l1.5 1.5h5.5v7.5h-11z',
  'full-screen': 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  image: 'M2.5 3.5h11v9h-11zM5.5 6.5a1 1 0 1 0 0 2M3.5 11.5l3-3 2.5 2.5 2-2 1.5 2.5',
  inbox: 'M2.5 9l1.5-5.5h8l1.5 5.5v4h-11zM2.5 9h3l1 1.5h3l1-1.5h3',
  info: 'M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3zM8 7.5v3M8 5.3h.01',
  key: 'M6 10a3 3 0 1 1 2.1-5.1L13.5 10v2.5h-2.5v-1.5H9.5z',
  link: 'M6.5 9.5l3-3M5 7L3.8 8.2a2.5 2.5 0 0 0 3.5 3.5L8.5 10.5M11 9l1.2-1.2a2.5 2.5 0 0 0-3.5-3.5L7.5 5.5',
  lock: 'M4 7.5h8v6H4zM5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2',
  merge: 'M5 3v10M5 6c0 2.5 6 1.5 6 4v3',
  microphone: 'M6 4a2 2 0 1 1 4 0v4a2 2 0 1 1-4 0zM3.5 8a4.5 4.5 0 0 0 9 0M8 12.5v1.5',
  more: 'M4 8h.01M8 8h.01M12 8h.01',
  move: 'M8 2.5v11M2.5 8h11M8 2.5L6.5 4M8 2.5L9.5 4M8 13.5L6.5 12M8 13.5L9.5 12',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  person: 'M8 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM3 13a5 5 0 0 1 10 0',
  agent: 'M3.5 5.5h9v7h-9zM8 3v2.5M6 8.5h.01M10 8.5h.01',
  pin: 'M5.5 3h5l-1 4 2 2H4.5l2-2zM8 9v4.5',
  play: 'M5 3.5l8 4.5-8 4.5z',
  question: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM6.3 6.3a1.75 1.75 0 0 1 3.4.6c0 1.2-1.7 1.4-1.7 2.4M8 11.4h.01',
  quote: 'M4 5h3v3H5.5l-.5 2M9 5h3v3h-1.5l-.5 2',
  refresh: 'M12.5 6A5 5 0 0 0 4 5l-1.5 1.5M3.5 10A5 5 0 0 0 12 11l1.5-1.5',
  remove: 'M3 8h10',
  repeat: 'M3 6h9l-2-2M13 10H4l2 2',
  search: 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10 10l3 3',
  send: 'M2.5 8l11-5-3.5 10.5-2.5-3.5z',
  settings: 'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14',
  shield: 'M8 2.5l5 2v4c0 2.8-2.2 4.5-5 5-2.8-.5-5-2.2-5-5v-4z',
  snooze: 'M3 4.5h4.5L3 9.5h4.5M9 8h4l-4 4.5h4',
  split: 'M3 8h4l4-4M7 8l4 4M11 4h2v2M11 12h2v-2',
  star: 'M8 2.5l1.7 3.5 3.8.5-2.8 2.7.7 3.8L8 11.2 4.6 13l.7-3.8L2.5 6.5l3.8-.5z',
  stop: 'M4.5 4.5h7v7h-7z',
  table: 'M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6',
  terminal: 'M3 4.5l3.5 3.5L3 11.5M8 11.5h5',
  tool: 'M10.5 3a3 3 0 0 0-3.3 4.4L3 11.6 4.4 13l4.2-4.2A3 3 0 0 0 13 5.5l-2 2-1.5-1.5z',
  undo: 'M4 5.5H2.5V3M3 5.5A5 5 0 1 1 5 12',
  upload: 'M8 11V3M4.5 6L8 2.5 11.5 6M3 13h10',
  video: 'M2.5 4.5h8v7h-8zM10.5 7l3-2v6l-3-2z',
  warning: 'M8 2L14.5 13.5h-13zM8 6.5v3.2M8 11.6h.01',
  working: 'M8 3a5 5 0 1 0 5 5',
};

export interface IconLookupResult {
  readonly path: string;
  readonly known: boolean;
}

export function lookupIconPath(name: unknown): IconLookupResult {
  if (typeof name === 'string' && Object.prototype.hasOwnProperty.call(ICON_PATHS, name)) {
    return { path: ICON_PATHS[name as IconV1], known: true };
  }
  return { path: ICON_PATHS.circle, known: false };
}

export function createSvgIcon(doc: Document, iconName: unknown): { svg: SVGSVGElement; known: boolean } {
  const { path, known } = lookupIconPath(iconName);
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'as-icon-svg');

  const pathEl = doc.createElementNS(SVG_NS, 'path');
  pathEl.setAttribute('d', path);
  svg.appendChild(pathEl);
  return { svg, known };
}
