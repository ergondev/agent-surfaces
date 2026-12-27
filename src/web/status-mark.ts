import { SVG_NS } from './dom.js';
import type { StatusShape } from './statuses.js';

/** These marks have a detail inside, so they need two pixels more than a plain shape. */
const DETAILED: ReadonlySet<StatusShape> = new Set(['ring', 'warning', 'question']);

interface StatusMarkChild {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
}

function statusMarkParts(shape: StatusShape): { readonly size: string; readonly children: readonly StatusMarkChild[] } {
  const size = DETAILED.has(shape) ? '14' : '12';
  const children: StatusMarkChild[] = [];
  const add = (tag: string, attrs: Record<string, string>) => {
    children.push({ tag, attrs });
  };

  const line = { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

  switch (shape) {
    case 'dot':
      add('circle', { cx: '6', cy: '6', r: '4', fill: 'currentColor' });
      break;
    case 'hollow':
      add('circle', { cx: '6', cy: '6', r: '3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' });
      break;
    case 'half':
      add('circle', { cx: '6', cy: '6', r: '3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' });
      add('path', { d: 'M6 2.5a3.5 3.5 0 0 1 0 7z', fill: 'currentColor' });
      break;
    case 'diamond':
      add('path', { d: 'M6 2l4 4-4 4-4-4z', fill: 'currentColor' });
      break;
    case 'check':
      add('path', { d: 'M2.5 6.5l2.5 2.5L9.5 3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      break;
    case 'cross':
      add('path', { d: 'M3 3l6 6M9 3l-6 6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round' });
      break;
    case 'minus':
      add('path', { d: 'M2.5 6h7', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round' });
      break;
    case 'triangle':
      add('path', { d: 'M6 2l4.5 8h-9z', fill: 'currentColor' });
      break;
    case 'ring':
      // A quiet track and an arc that turns. The style sheet turns the arc, and holds it for a person who wants less motion.
      add('circle', { cx: '6', cy: '6', r: '4.75', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-opacity': '0.32' });
      add('path', { class: 'as-active-arc', d: 'M6 1.25A4.75 4.75 0 0 1 10.75 6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
      break;
    case 'warning':
      add('path', { d: 'M6 1.2L11.2 10.6H.8z', ...line });
      add('path', { d: 'M6 4.8v2.4M6 8.9h.01', ...line });
      break;
    case 'question':
      add('circle', { cx: '6', cy: '6', r: '5', ...line });
      add('path', { d: 'M4.7 4.8a1.35 1.35 0 0 1 2.6.45c0 .9-1.3 1.1-1.3 1.85M6 8.7h.01', ...line });
      break;
    case 'square':
    default:
      add('rect', { x: '3', y: '3', width: '6', height: '6', rx: '1', fill: 'currentColor' });
      break;
  }

  return { size, children };
}

/** The mark of a state. Its shape carries the meaning without the colour. */
export function createStatusMarkSvg(doc: Document, shape: StatusShape): SVGSVGElement {
  const { size, children } = statusMarkParts(shape);
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'as-status-mark-svg');

  for (const { tag, attrs } of children) {
    const child = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, v);
    }
    svg.appendChild(child);
  }

  return svg;
}

/** Pure HTML string of the same mark, for fallback string renderers without a DOM. */
export function renderStatusMarkSvgHtml(shape: StatusShape): string {
  const { size, children } = statusMarkParts(shape);
  const inner = children
    .map(({ tag, attrs }) => {
      const serialized = Object.entries(attrs)
        .map(([k, v]) => `${k}="${v}"`)
        .join(' ');
      return `<${tag} ${serialized} />`;
    })
    .join('');
  return `<svg viewBox="0 0 12 12" width="${size}" height="${size}" aria-hidden="true" class="as-status-mark-svg">${inner}</svg>`;
}
