import {
  isSafeStatusViewHttpUrl,
  STATUS_VIEW_SCHEMA_ID,
  validateStatusViewSpecV1,
  type StatusViewCellValueV1,
  type StatusViewChartSectionV1,
  type StatusViewProgressSectionV1,
  type StatusViewProgressV1,
  type StatusViewSectionV1,
  type StatusViewSpecV1,
  type StatusViewTableSectionV1,
  type StatusViewToneV1,
  type StatusViewTreeNodeV1,
  type StatusViewTreeSectionV1,
} from '../contracts/status-view.v1.js';
import { createStatusMarkSvg, renderStatusMarkSvgHtml } from './status-mark.js';
import { shapeOfState } from './statuses.js';
import {
  resolveSafeImageUrl,
  type SurfaceImagePolicyOptions,
} from '../core/contracts.js';
import type { SurfaceScheme } from '../tokens/index.js';

export interface StatusViewActionEvent {
  readonly kind: 'open_link' | 'open_thread' | 'action_ref';
  readonly href?: string;
  readonly threadLink?: string;
  readonly actionRef?: string;
  readonly sectionId?: string;
  readonly itemId?: string;
}

export interface StatusViewRendererOptions extends SurfaceImagePolicyOptions {
  readonly document?: Document;
  readonly theme?: 'light' | 'dark';
  readonly scheme?: SurfaceScheme;
  readonly onAction?: (event: StatusViewActionEvent) => void;
  readonly onOpenLink?: (href: string, context: { sectionId?: string; itemId?: string }) => void;
  readonly onOpenThread?: (threadLink: string, context: { sectionId?: string; itemId?: string }) => void;
}

export interface StatusViewController {
  readonly element: HTMLElement;
  update(spec: StatusViewSpecV1 | null, nextOptions?: Partial<StatusViewRendererOptions>): void;
  setOptions(options: Partial<StatusViewRendererOptions>): void;
  destroy(): void;
}

const VALID_TONES = new Set<StatusViewToneV1>([
  'neutral',
  'info',
  'progress',
  'success',
  'warning',
  'danger',
]);

function safeTone(tone: StatusViewToneV1 | undefined): StatusViewToneV1 {
  return tone && VALID_TONES.has(tone) ? tone : 'neutral';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatProgressCounts(progress: StatusViewProgressV1): string {
  const unit = progress.unit ? ` ${progress.unit}` : '';
  const base = `${progress.done} / ${progress.total}${unit}`;
  if (progress.failed !== undefined && progress.failed > 0) {
    return `${base} (${progress.failed} failed)`;
  }
  return base;
}

function computeProgressPct(progress: StatusViewProgressV1): number {
  if (progress.total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((progress.done / progress.total) * 100)));
}

function formatTimeCell(at: string, label?: string): { text: string; title: string } {
  if (label && label.trim().length > 0) {
    return { text: label, title: at };
  }
  const parsed = Date.parse(at);
  if (!Number.isNaN(parsed)) {
    try {
      const formatted = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(parsed));
      return { text: formatted, title: at };
    } catch {
      return { text: at, title: at };
    }
  }
  return { text: at, title: at };
}

function getToneCssVar(tone: StatusViewToneV1): string {
  switch (tone) {
    case 'info':
      return 'var(--as-accent, #2563eb)';
    case 'progress':
      return 'var(--as-status-progress, var(--as-accent, #2563eb))';
    case 'success':
      return 'var(--as-status-success, #16a34a)';
    case 'warning':
      return 'var(--as-status-warning, #d97706)';
    case 'danger':
      return 'var(--as-status-danger, #dc2626)';
    default:
      return 'var(--as-fg-muted, #64748b)';
  }
}

export function getStatusViewCss(): string {
  return `
.as-status-view {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-md, 14px);
  color: var(--as-fg, #0f172a);
  font-family: var(--as-font-sans, system-ui, -apple-system, sans-serif);
  font-size: var(--as-font-size-sm, 13px);
  line-height: 1.45;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  overflow-x: clip;
}
.as-status-view *, .as-status-view *::before, .as-status-view *::after {
  box-sizing: border-box;
  min-width: 0;
}
.as-sv-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.as-sv-title {
  margin: 0;
  font-size: var(--as-font-size-md, 16px);
  font-weight: 600;
  color: var(--as-fg, #0f172a);
  overflow-wrap: anywhere;
}
.as-sv-subtitle, .as-sv-summary {
  margin: 0;
  color: var(--as-fg-muted, #64748b);
  overflow-wrap: anywhere;
}
.as-sv-query-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.as-sv-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--as-radius-pill, 999px);
  border: 1px solid var(--as-border, rgba(148, 163, 184, 0.35));
  background: var(--as-surface-subtle, rgba(148, 163, 184, 0.1));
  color: var(--as-fg-muted, #475569);
  font-size: 11px;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.as-sv-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: var(--as-space-sm, 10px);
}
.as-sv-metric {
  padding: 10px 12px;
  border-radius: var(--as-radius-md, 10px);
  border: 1px solid var(--as-border, rgba(148, 163, 184, 0.3));
  background: var(--as-surface-card, var(--as-surface, #ffffff));
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.as-sv-metric-label {
  font-size: 11px;
  color: var(--as-fg-muted, #64748b);
  overflow-wrap: anywhere;
}
.as-sv-metric-value {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--as-fg, #0f172a);
  overflow-wrap: anywhere;
}
.as-sv-metric-delta {
  font-size: 11px;
  color: var(--as-fg-muted, #64748b);
  overflow-wrap: anywhere;
}
.as-sv-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--as-radius-md, 10px);
  border: 1px solid var(--as-border, rgba(148, 163, 184, 0.3));
  background: var(--as-surface-card, var(--as-surface, #ffffff));
}
.as-sv-section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--as-fg, #0f172a);
}
.as-sv-section-desc {
  margin: 0;
  font-size: 12px;
  color: var(--as-fg-muted, #64748b);
}
.as-sv-empty {
  margin: 0;
  color: var(--as-fg-muted, #64748b);
  font-style: italic;
}
.as-sv-table-wrap {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
.as-sv-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.as-sv-table th, .as-sv-table td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--as-border-subtle, rgba(148, 163, 184, 0.2));
  text-align: left;
  vertical-align: middle;
}
.as-sv-table th {
  font-weight: 600;
  color: var(--as-fg-muted, #64748b);
  white-space: nowrap;
}
.as-sv-table th[data-align="end"], .as-sv-table td[data-align="end"] {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.as-sv-sort-btn {
  all: unset;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: inherit;
  font: inherit;
}
.as-sv-sort-btn:focus-visible {
  outline: 2px solid var(--as-focus-ring, #2563eb);
  outline-offset: 2px;
  border-radius: 3px;
}
.as-sv-badge, .as-sv-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 7px;
  border-radius: var(--as-radius-pill, 999px);
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--as-border, rgba(148, 163, 184, 0.3));
  background: var(--as-surface-subtle, rgba(148, 163, 184, 0.1));
  color: var(--as-fg, #0f172a);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.as-sv-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 auto;
}
.as-sv-status-mark {
  display: inline-flex;
  flex: 0 0 auto;
}
.as-sv-status-mark .as-active-arc {
  transform-box: view-box;
  transform-origin: center;
  animation: as-sv-turn 1.4s linear infinite;
}
@keyframes as-sv-turn {
  to { transform: rotate(1turn); }
}
@media (prefers-reduced-motion: reduce) {
  .as-sv-status-mark .as-active-arc { animation: none; }
}
.as-sv-icon {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  object-fit: contain;
  flex: 0 0 auto;
}
.as-sv-link {
  color: var(--as-accent, #2563eb);
  text-decoration: none;
  overflow-wrap: anywhere;
}
.as-sv-link:hover {
  text-decoration: underline;
}
.as-sv-action-btn {
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--as-border, rgba(148, 163, 184, 0.35));
  background: transparent;
  color: var(--as-accent, #2563eb);
  font-size: 11px;
  cursor: pointer;
}
.as-sv-progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 110px;
}
.as-sv-progress-track {
  height: 7px;
  width: 100%;
  border-radius: 999px;
  background: var(--as-surface-subtle, rgba(148, 163, 184, 0.2));
  overflow: hidden;
  display: flex;
}
.as-sv-progress-fill {
  height: 100%;
  transition: width 160ms ease;
}
.as-sv-progress-text {
  font-size: 11px;
  color: var(--as-fg-muted, #64748b);
  font-variant-numeric: tabular-nums;
}
.as-sv-progress-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.as-sv-progress-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.as-sv-progress-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}
.as-sv-tree {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.as-sv-tree-children {
  list-style: none;
  margin: 4px 0 0 0;
  padding-left: var(--as-sv-indent, 16px);
  border-left: 1px solid var(--as-border-subtle, rgba(148, 163, 184, 0.25));
  display: flex;
  flex-direction: column;
  gap: 4px;
}
@media (max-width: 480px) {
  .as-sv-tree-children {
    --as-sv-indent: 10px;
  }
}
.as-sv-tree-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 6px;
}
.as-sv-tree-toggle {
  all: unset;
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: var(--as-fg-muted, #64748b);
  border-radius: 4px;
}
.as-sv-tree-toggle:focus-visible {
  outline: 2px solid var(--as-focus-ring, #2563eb);
}
.as-sv-tree-ref {
  font-family: var(--as-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--as-fg-muted, #64748b);
}
.as-sv-tree-label {
  font-weight: 500;
  color: var(--as-fg, #0f172a);
  overflow-wrap: anywhere;
}
.as-sv-tree-meta {
  font-size: 11px;
  color: var(--as-fg-muted, #64748b);
  margin-left: auto;
}
.as-sv-chart {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.as-sv-chart-bars {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.as-sv-chart-bar-row {
  display: grid;
  grid-template-columns: minmax(80px, 140px) 1fr auto;
  align-items: center;
  gap: 8px;
}
.as-sv-chart-bar-track {
  height: 10px;
  border-radius: 999px;
  background: var(--as-surface-subtle, rgba(148, 163, 184, 0.2));
  overflow: hidden;
  display: flex;
}
.as-sv-chart-donut-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
}
.as-sv-chart-legend {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.as-sv-chart-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.as-sv-chart-svg {
  max-width: 100%;
  height: auto;
  display: block;
}
`.trim();
}

function renderProgressDom(doc: Document, progress: StatusViewProgressV1, tone?: StatusViewToneV1): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.className = 'as-sv-progress';

  const track = doc.createElement('div');
  track.className = 'as-sv-progress-track';
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', String(progress.total));
  track.setAttribute('aria-valuenow', String(progress.done));
  track.setAttribute('aria-label', formatProgressCounts(progress));

  if (progress.parts && progress.parts.length > 0) {
    const sum = progress.parts.reduce((acc, p) => acc + p.value, 0);
    const denom = Math.max(progress.total, sum, 1);
    for (const part of progress.parts) {
      if (part.value <= 0) continue;
      const seg = doc.createElement('div');
      seg.className = 'as-sv-progress-fill';
      seg.style.width = `${Math.min(100, (part.value / denom) * 100)}%`;
      seg.style.background = getToneCssVar(safeTone(part.tone));
      seg.title = `${part.label}: ${part.value}`;
      track.appendChild(seg);
    }
  } else {
    const fill = doc.createElement('div');
    fill.className = 'as-sv-progress-fill';
    fill.style.width = `${computeProgressPct(progress)}%`;
    fill.style.background = getToneCssVar(safeTone(tone ?? 'progress'));
    track.appendChild(fill);
  }

  const label = doc.createElement('span');
  label.className = 'as-sv-progress-text';
  label.textContent = formatProgressCounts(progress);

  wrap.appendChild(track);
  wrap.appendChild(label);
  return wrap;
}

function renderStatusPillDom(
  doc: Document,
  value: string,
  label: string | undefined,
  tone: StatusViewToneV1 | undefined,
): HTMLElement {
  const span = doc.createElement('span');
  span.className = 'as-sv-status';
  span.dataset['tone'] = safeTone(tone);
  const shape = shapeOfState(value);
  const dot = doc.createElement('span');
  dot.setAttribute('aria-hidden', 'true');
  if (shape === 'dot') {
    dot.className = 'as-sv-status-dot';
    dot.style.background = getToneCssVar(safeTone(tone));
  } else {
    dot.className = 'as-sv-status-mark';
    dot.dataset['shape'] = shape;
    dot.style.color = getToneCssVar(safeTone(tone));
    dot.appendChild(createStatusMarkSvg(doc, shape));
  }
  const text = doc.createElement('span');
  text.textContent = label && label.trim().length > 0 ? label : value;
  span.appendChild(dot);
  span.appendChild(text);
  return span;
}

function renderBadgeDom(doc: Document, label: string, tone?: StatusViewToneV1): HTMLElement {
  const span = doc.createElement('span');
  span.className = 'as-sv-badge';
  span.dataset['tone'] = safeTone(tone);
  span.textContent = label;
  return span;
}

function compareCellValues(a: StatusViewCellValueV1 | undefined, b: StatusViewCellValueV1 | undefined): number {
  const norm = (v: StatusViewCellValueV1 | undefined): string | number => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return v;
    if (typeof v === 'string') return v.toLowerCase();
    if (typeof v === 'boolean') return v ? 1 : 0;
    switch (v.kind) {
      case 'badge':
        return v.label.toLowerCase();
      case 'status':
        return (v.label ?? v.value).toLowerCase();
      case 'progress':
        return v.progress.total > 0 ? v.progress.done / v.progress.total : 0;
      case 'link':
        return v.label.toLowerCase();
      case 'time':
        return v.at;
    }
  };
  const na = norm(a);
  const nb = norm(b);
  if (typeof na === 'number' && typeof nb === 'number') {
    return na - nb;
  }
  return String(na).localeCompare(String(nb));
}

export function createStatusViewRenderer(
  initialOptions: StatusViewRendererOptions = {},
): StatusViewController {
  let options: StatusViewRendererOptions = { ...initialOptions };
  const doc = options.document ?? document;
  const root = doc.createElement('div');
  root.className = 'as-status-view';
  root.setAttribute('data-as-surface-schema', STATUS_VIEW_SCHEMA_ID);
  if (options.theme) {
    root.setAttribute('data-as-theme', options.theme);
  }
  if (options.scheme && options.scheme !== 'default') {
    root.setAttribute('data-as-scheme', options.scheme);
  }

  let currentSpec: StatusViewSpecV1 | null = null;
  let lastSurfaceId: string | null = null;
  let renderAbort: AbortController | null = null;
  const sortState = new Map<string, { column: string; direction: 'asc' | 'desc' }>();
  const expandedState = new Map<string, boolean>();

  function listen(
    target: EventTarget,
    type: string,
    handler: EventListenerOrEventListenerObject,
  ): void {
    if (renderAbort) {
      target.addEventListener(type, handler, { signal: renderAbort.signal });
    } else {
      target.addEventListener(type, handler);
    }
  }

  function buildContext(sectionId?: string, itemId?: string): { sectionId?: string; itemId?: string } {
    return {
      ...(sectionId !== undefined ? { sectionId } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
    };
  }

  function emitLink(href: string, sectionId?: string, itemId?: string): void {
    if (!isSafeStatusViewHttpUrl(href)) return;
    const ctx = buildContext(sectionId, itemId);
    options.onOpenLink?.(href, ctx);
    options.onAction?.({ kind: 'open_link', href, ...ctx });
  }

  function emitThread(threadLink: string, sectionId?: string, itemId?: string): void {
    const ctx = buildContext(sectionId, itemId);
    options.onOpenThread?.(threadLink, ctx);
    options.onAction?.({ kind: 'open_thread', threadLink, ...ctx });
  }

  function emitActionRef(actionRef: string, sectionId?: string, itemId?: string): void {
    const ctx = buildContext(sectionId, itemId);
    options.onAction?.({ kind: 'action_ref', actionRef, ...ctx });
  }

  function createSafeLink(label: string, href: string, sectionId?: string, itemId?: string): HTMLElement {
    if (!isSafeStatusViewHttpUrl(href)) {
      const span = doc.createElement('span');
      span.textContent = label;
      return span;
    }
    const a = doc.createElement('a');
    a.className = 'as-sv-link';
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    if (options.onOpenLink || options.onAction) {
      listen(a, 'click', (ev) => {
        if (options.onOpenLink) {
          ev.preventDefault();
        }
        emitLink(href, sectionId, itemId);
      });
    }
    return a;
  }

  function createSafeIcon(iconUrl: string | undefined): HTMLImageElement | null {
    if (!iconUrl) return null;
    const safeUrl = resolveSafeImageUrl(iconUrl, options);
    if (!safeUrl) return null;
    const img = doc.createElement('img');
    img.className = 'as-sv-icon';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.src = safeUrl;
    return img;
  }

  function renderTableSection(section: StatusViewTableSectionV1): HTMLElement {
    const el = doc.createElement('section');
    el.className = 'as-sv-section';
    el.dataset['sectionId'] = section.id;
    el.dataset['sectionKind'] = 'table';

    if (section.title) {
      const h = doc.createElement('h3');
      h.className = 'as-sv-section-title';
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement('p');
      p.className = 'as-sv-section-desc';
      p.textContent = section.description;
      el.appendChild(p);
    }
    if (section.rows.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'as-sv-empty';
      empty.textContent = section.empty_label ?? 'No rows match the current filter.';
      el.appendChild(empty);
      return el;
    }

    const activeSort = sortState.get(section.id) ?? section.sort;
    const sortedRows = activeSort
      ? [...section.rows].sort((r1, r2) => {
          const cmp = compareCellValues(r1.cells[activeSort.column], r2.cells[activeSort.column]);
          return activeSort.direction === 'desc' ? -cmp : cmp;
        })
      : section.rows;

    const wrap = doc.createElement('div');
    wrap.className = 'as-sv-table-wrap';
    const table = doc.createElement('table');
    table.className = 'as-sv-table';

    const thead = doc.createElement('thead');
    const headRow = doc.createElement('tr');
    for (const col of section.columns) {
      const th = doc.createElement('th');
      th.scope = 'col';
      if (col.align) th.dataset['align'] = col.align;
      if (col.sortable) {
        const isSorted = activeSort?.column === col.id;
        th.setAttribute(
          'aria-sort',
          isSorted ? (activeSort.direction === 'asc' ? 'ascending' : 'descending') : 'none',
        );
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'as-sv-sort-btn';
        btn.dataset['focusKey'] = `sort:${section.id}:${col.id}`;
        const arrow = isSorted ? (activeSort.direction === 'asc' ? ' ▲' : ' ▼') : '';
        btn.textContent = `${col.label}${arrow}`;
        listen(btn, 'click', () => {
          const nextDir: 'asc' | 'desc' =
            isSorted && activeSort.direction === 'asc' ? 'desc' : 'asc';
          sortState.set(section.id, { column: col.id, direction: nextDir });
          render();
        });
        th.appendChild(btn);
      } else {
        th.textContent = col.label;
      }
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = doc.createElement('tbody');
    for (const row of sortedRows) {
      const tr = doc.createElement('tr');
      tr.dataset['rowId'] = row.id;
      if (row.tone) tr.dataset['tone'] = safeTone(row.tone);

      section.columns.forEach((col, colIdx) => {
        const td = doc.createElement('td');
        if (col.align) td.dataset['align'] = col.align;
        const val = row.cells[col.id];

        if (colIdx === 0) {
          const icon = createSafeIcon(row.icon_url);
          if (icon) {
            td.appendChild(icon);
            td.appendChild(doc.createTextNode(' '));
          }
        }

        if (val === null || val === undefined) {
          td.appendChild(doc.createTextNode('—'));
        } else if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
          if (colIdx === 0 && row.href && isSafeStatusViewHttpUrl(row.href)) {
            td.appendChild(createSafeLink(String(val), row.href, section.id, row.id));
          } else {
            td.appendChild(doc.createTextNode(String(val)));
          }
        } else {
          switch (val.kind) {
            case 'badge':
              td.appendChild(renderBadgeDom(doc, val.label, val.tone));
              break;
            case 'status':
              td.appendChild(renderStatusPillDom(doc, val.value, val.label, val.tone));
              break;
            case 'progress':
              td.appendChild(renderProgressDom(doc, val.progress, row.tone));
              break;
            case 'link':
              td.appendChild(createSafeLink(val.label, val.href, section.id, row.id));
              break;
            case 'time': {
              const formatted = formatTimeCell(val.at, val.label);
              const timeEl = doc.createElement('time');
              timeEl.dateTime = val.at;
              timeEl.title = formatted.title;
              timeEl.textContent = formatted.text;
              td.appendChild(timeEl);
              break;
            }
          }
        }

        if (colIdx === 0 && row.thread_link) {
          td.appendChild(doc.createTextNode(' '));
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'as-sv-action-btn';
          btn.textContent = 'Thread';
          listen(btn, 'click', () => emitThread(row.thread_link!, section.id, row.id));
          td.appendChild(btn);
        } else if (colIdx === 0 && row.action_ref) {
          td.appendChild(doc.createTextNode(' '));
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'as-sv-action-btn';
          btn.textContent = 'Open';
          listen(btn, 'click', () => emitActionRef(row.action_ref!, section.id, row.id));
          td.appendChild(btn);
        }

        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    wrap.appendChild(table);
    el.appendChild(wrap);
    return el;
  }

  function renderTreeNodesDom(
    sectionId: string,
    nodes: readonly StatusViewTreeNodeV1[],
    depth: number,
  ): HTMLUListElement {
    const ul = doc.createElement('ul');
    ul.className = depth === 0 ? 'as-sv-tree' : 'as-sv-tree-children';
    ul.setAttribute('role', depth === 0 ? 'tree' : 'group');

    for (const node of nodes) {
      const li = doc.createElement('li');
      li.setAttribute('role', 'treeitem');
      li.dataset['nodeId'] = node.id;

      const hasChildren = Boolean(node.children && node.children.length > 0);
      const stateKey = `${sectionId}:${node.id}`;
      const isExpanded = expandedState.has(stateKey)
        ? expandedState.get(stateKey)!
        : (node.expanded ?? true);

      if (hasChildren) {
        li.setAttribute('aria-expanded', String(isExpanded));
      }

      const row = doc.createElement('div');
      row.className = 'as-sv-tree-row';

      if (hasChildren) {
        const toggle = doc.createElement('button');
        toggle.type = 'button';
        toggle.className = 'as-sv-tree-toggle';
        toggle.dataset['focusKey'] = `tree-toggle:${sectionId}:${node.id}`;
        toggle.setAttribute('aria-label', isExpanded ? `Collapse ${node.label}` : `Expand ${node.label}`);
        toggle.textContent = isExpanded ? '▾' : '▸';
        listen(toggle, 'click', () => {
          expandedState.set(stateKey, !isExpanded);
          render();
        });
        row.appendChild(toggle);
      }

      const icon = createSafeIcon(node.icon_url);
      if (icon) row.appendChild(icon);

      if (node.ref) {
        const refEl = doc.createElement('span');
        refEl.className = 'as-sv-tree-ref';
        refEl.textContent = node.ref;
        row.appendChild(refEl);
      }

      if (node.href && isSafeStatusViewHttpUrl(node.href)) {
        const link = createSafeLink(node.label, node.href, sectionId, node.id);
        link.classList.add('as-sv-tree-label');
        row.appendChild(link);
      } else {
        const label = doc.createElement('span');
        label.className = 'as-sv-tree-label';
        label.textContent = node.label;
        row.appendChild(label);
      }

      if (node.status) {
        row.appendChild(renderStatusPillDom(doc, node.status.value, node.status.label, node.status.tone));
      }

      if (node.priority !== undefined) {
        row.appendChild(renderBadgeDom(doc, String(node.priority), 'neutral'));
      }

      if (node.badges) {
        for (const badge of node.badges) {
          row.appendChild(renderBadgeDom(doc, badge.label, badge.tone));
        }
      }

      if (node.thread_link) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'as-sv-action-btn';
        btn.textContent = 'Thread';
        listen(btn, 'click', () => emitThread(node.thread_link!, sectionId, node.id));
        row.appendChild(btn);
      } else if (node.action_ref) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'as-sv-action-btn';
        btn.textContent = 'Open';
        listen(btn, 'click', () => emitActionRef(node.action_ref!, sectionId, node.id));
        row.appendChild(btn);
      }

      if (node.progress) {
        row.appendChild(renderProgressDom(doc, node.progress, node.status?.tone));
      }

      if (node.meta) {
        const meta = doc.createElement('span');
        meta.className = 'as-sv-tree-meta';
        meta.textContent = node.meta;
        row.appendChild(meta);
      }

      li.appendChild(row);
      if (hasChildren && isExpanded) {
        li.appendChild(renderTreeNodesDom(sectionId, node.children!, depth + 1));
      }
      ul.appendChild(li);
    }

    return ul;
  }

  function renderTreeSection(section: StatusViewTreeSectionV1): HTMLElement {
    const el = doc.createElement('section');
    el.className = 'as-sv-section';
    el.dataset['sectionId'] = section.id;
    el.dataset['sectionKind'] = 'tree';

    if (section.title) {
      const h = doc.createElement('h3');
      h.className = 'as-sv-section-title';
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement('p');
      p.className = 'as-sv-section-desc';
      p.textContent = section.description;
      el.appendChild(p);
    }
    if (section.nodes.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'as-sv-empty';
      empty.textContent = section.empty_label ?? 'No items to display.';
      el.appendChild(empty);
      return el;
    }

    el.appendChild(renderTreeNodesDom(section.id, section.nodes, 0));
    return el;
  }

  function renderProgressSection(section: StatusViewProgressSectionV1): HTMLElement {
    const el = doc.createElement('section');
    el.className = 'as-sv-section';
    el.dataset['sectionId'] = section.id;
    el.dataset['sectionKind'] = 'progress';

    if (section.title) {
      const h = doc.createElement('h3');
      h.className = 'as-sv-section-title';
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement('p');
      p.className = 'as-sv-section-desc';
      p.textContent = section.description;
      el.appendChild(p);
    }
    if (section.items.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'as-sv-empty';
      empty.textContent = section.empty_label ?? 'No progress items.';
      el.appendChild(empty);
      return el;
    }

    const list = doc.createElement('div');
    list.className = 'as-sv-progress-list';
    for (const item of section.items) {
      const card = doc.createElement('div');
      card.className = 'as-sv-progress-item';
      card.dataset['itemId'] = item.id;

      const row = doc.createElement('div');
      row.className = 'as-sv-progress-row';
      if (item.href && isSafeStatusViewHttpUrl(item.href)) {
        row.appendChild(createSafeLink(item.label, item.href, section.id, item.id));
      } else {
        const lbl = doc.createElement('strong');
        lbl.textContent = item.label;
        row.appendChild(lbl);
      }
      if (item.subtitle) {
        const sub = doc.createElement('span');
        sub.className = 'as-sv-section-desc';
        sub.textContent = item.subtitle;
        row.appendChild(sub);
      }
      if (item.action_ref) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'as-sv-action-btn';
        btn.textContent = 'Open';
        listen(btn, 'click', () => emitActionRef(item.action_ref!, section.id, item.id));
        row.appendChild(btn);
      }
      card.appendChild(row);
      card.appendChild(renderProgressDom(doc, item.progress, item.tone));
      list.appendChild(card);
    }
    el.appendChild(list);
    return el;
  }

  function renderChartSection(section: StatusViewChartSectionV1): HTMLElement {
    const el = doc.createElement('section');
    el.className = 'as-sv-section';
    el.dataset['sectionId'] = section.id;
    el.dataset['sectionKind'] = 'chart';
    el.dataset['chartType'] = section.chart_type;

    if (section.title) {
      const h = doc.createElement('h3');
      h.className = 'as-sv-section-title';
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement('p');
      p.className = 'as-sv-section-desc';
      p.textContent = section.description;
      el.appendChild(p);
    }

    const allPoints = section.series.flatMap((s) => s.points);
    if (allPoints.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'as-sv-empty';
      empty.textContent = section.empty_label ?? 'No chart data.';
      el.appendChild(empty);
      return el;
    }

    const chartWrap = doc.createElement('div');
    chartWrap.className = 'as-sv-chart';
    const unitSuffix = section.unit ? ` ${section.unit}` : '';

    if (section.chart_type === 'donut') {
      const firstSeries = section.series[0];
      const points = firstSeries?.points ?? [];
      const total = points.reduce((acc, p) => acc + p.value, 0);
      const wrap = doc.createElement('div');
      wrap.className = 'as-sv-chart-donut-wrap';

      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(svgNs, 'svg');
      svg.setAttribute('viewBox', '0 0 120 120');
      svg.setAttribute('width', '120');
      svg.setAttribute('height', '120');
      svg.setAttribute('class', 'as-sv-chart-svg');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', section.title ?? 'Status distribution chart');

      const r = 44;
      const circumference = 2 * Math.PI * r;
      let offset = 0;

      if (total > 0) {
        for (const pt of points) {
          if (pt.value <= 0) continue;
          const frac = pt.value / total;
          const dash = frac * circumference;
          const circle = doc.createElementNS(svgNs, 'circle');
          circle.setAttribute('cx', '60');
          circle.setAttribute('cy', '60');
          circle.setAttribute('r', String(r));
          circle.setAttribute('fill', 'none');
          circle.setAttribute('stroke', getToneCssVar(safeTone(pt.tone ?? firstSeries?.tone)));
          circle.setAttribute('stroke-width', '16');
          circle.setAttribute('stroke-dasharray', `${dash} ${circumference - dash}`);
          circle.setAttribute('stroke-dashoffset', String(-offset));
          circle.setAttribute('transform', 'rotate(-90 60 60)');
          svg.appendChild(circle);
          offset += dash;
        }
      }

      const centerText = doc.createElementNS(svgNs, 'text');
      centerText.setAttribute('x', '60');
      centerText.setAttribute('y', '64');
      centerText.setAttribute('text-anchor', 'middle');
      centerText.setAttribute('fill', 'currentColor');
      centerText.setAttribute('font-size', '16');
      centerText.setAttribute('font-weight', '600');
      centerText.textContent = String(total);
      svg.appendChild(centerText);

      const legend = doc.createElement('div');
      legend.className = 'as-sv-chart-legend';
      for (const pt of points) {
        const item = doc.createElement('div');
        item.className = 'as-sv-chart-legend-item';
        const dot = doc.createElement('span');
        dot.className = 'as-sv-status-dot';
        dot.style.background = getToneCssVar(safeTone(pt.tone ?? firstSeries?.tone));
        const txt = doc.createElement('span');
        txt.textContent = `${pt.label}: ${pt.value}${unitSuffix}`;
        item.appendChild(dot);
        item.appendChild(txt);
        legend.appendChild(item);
      }

      wrap.appendChild(svg);
      wrap.appendChild(legend);
      chartWrap.appendChild(wrap);
    } else if (section.chart_type === 'line' || section.chart_type === 'sparkline') {
      const svgNs = 'http://www.w3.org/2000/svg';
      const w = 320;
      const h = section.chart_type === 'sparkline' ? 56 : 120;
      const pad = 10;
      const maxVal = Math.max(...allPoints.map((p) => p.value), 1);

      const svg = doc.createElementNS(svgNs, 'svg');
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.setAttribute('class', 'as-sv-chart-svg');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', section.title ?? 'Trend chart');

      for (const series of section.series) {
        if (series.points.length === 0) continue;
        const stepX =
          series.points.length > 1 ? (w - pad * 2) / (series.points.length - 1) : 0;
        const coords = series.points.map((pt, idx) => {
          const x = pad + idx * stepX;
          const y = h - pad - (pt.value / maxVal) * (h - pad * 2);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        const poly = doc.createElementNS(svgNs, 'polyline');
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', getToneCssVar(safeTone(series.tone ?? 'info')));
        poly.setAttribute('stroke-width', '2');
        poly.setAttribute('points', coords.join(' '));
        svg.appendChild(poly);
      }
      chartWrap.appendChild(svg);
    } else if (section.chart_type === 'stacked_bar') {
      const bars = doc.createElement('div');
      bars.className = 'as-sv-chart-bars';
      for (const series of section.series) {
        const sum = Math.max(
          series.points.reduce((acc, p) => acc + p.value, 0),
          1,
        );
        const row = doc.createElement('div');
        row.className = 'as-sv-chart-bar-row';
        const lbl = doc.createElement('span');
        lbl.textContent = series.label;
        const track = doc.createElement('div');
        track.className = 'as-sv-chart-bar-track';
        for (const pt of series.points) {
          if (pt.value <= 0) continue;
          const seg = doc.createElement('div');
          seg.className = 'as-sv-progress-fill';
          seg.style.width = `${(pt.value / sum) * 100}%`;
          seg.style.background = getToneCssVar(safeTone(pt.tone ?? series.tone));
          seg.title = `${pt.label}: ${pt.value}${unitSuffix}`;
          track.appendChild(seg);
        }
        const totalEl = doc.createElement('span');
        totalEl.className = 'as-sv-progress-text';
        totalEl.textContent = `${series.points.reduce((acc, p) => acc + p.value, 0)}${unitSuffix}`;
        row.appendChild(lbl);
        row.appendChild(track);
        row.appendChild(totalEl);
        bars.appendChild(row);
      }
      chartWrap.appendChild(bars);
    } else {
      // bar chart
      const maxVal = Math.max(...allPoints.map((p) => p.value), 1);
      const bars = doc.createElement('div');
      bars.className = 'as-sv-chart-bars';
      for (const series of section.series) {
        for (const pt of series.points) {
          const row = doc.createElement('div');
          row.className = 'as-sv-chart-bar-row';
          const lbl = doc.createElement('span');
          lbl.textContent = pt.label;
          const track = doc.createElement('div');
          track.className = 'as-sv-chart-bar-track';
          const fill = doc.createElement('div');
          fill.className = 'as-sv-progress-fill';
          fill.style.width = `${(pt.value / maxVal) * 100}%`;
          fill.style.background = getToneCssVar(safeTone(pt.tone ?? series.tone ?? 'info'));
          track.appendChild(fill);
          const val = doc.createElement('span');
          val.className = 'as-sv-progress-text';
          val.textContent = `${pt.value}${unitSuffix}`;
          row.appendChild(lbl);
          row.appendChild(track);
          row.appendChild(val);
          bars.appendChild(row);
        }
      }
      chartWrap.appendChild(bars);
    }

    el.appendChild(chartWrap);
    return el;
  }

  function render(): void {
    const active = doc.activeElement;
    const restoreFocusKey =
      active !== null &&
      typeof active.getAttribute === 'function' &&
      root.contains(active)
        ? active.getAttribute('data-focus-key')
        : null;

    renderAbort?.abort();
    renderAbort = new AbortController();

    while (root.firstChild) {
      root.removeChild(root.firstChild);
    }
    if (!currentSpec) {
      root.removeAttribute('data-as-surface-id');
      return;
    }

    root.setAttribute('data-as-surface-id', currentSpec.surface_id);

    const header = doc.createElement('header');
    header.className = 'as-sv-header';
    const title = doc.createElement('h2');
    title.className = 'as-sv-title';
    title.textContent = currentSpec.title;
    header.appendChild(title);

    if (currentSpec.subtitle) {
      const sub = doc.createElement('p');
      sub.className = 'as-sv-subtitle';
      sub.textContent = currentSpec.subtitle;
      header.appendChild(sub);
    }
    if (currentSpec.summary) {
      const sum = doc.createElement('p');
      sum.className = 'as-sv-summary';
      sum.textContent = currentSpec.summary;
      header.appendChild(sum);
    }
    root.appendChild(header);

    if (currentSpec.query) {
      const qBar = doc.createElement('div');
      qBar.className = 'as-sv-query-bar';
      const addChip = (text: string) => {
        const chip = doc.createElement('span');
        chip.className = 'as-sv-chip';
        chip.textContent = text;
        qBar.appendChild(chip);
      };
      if (currentSpec.query.projects?.length) {
        addChip(`Projects: ${currentSpec.query.projects.join(', ')}`);
      }
      if (currentSpec.query.labels?.length) {
        addChip(`Labels: ${currentSpec.query.labels.join(', ')}`);
      }
      if (currentSpec.query.statuses?.length) {
        addChip(`Status: ${currentSpec.query.statuses.join(', ')}`);
      }
      if (currentSpec.query.text) {
        addChip(`Search: "${currentSpec.query.text}"`);
      }
      if (currentSpec.query.truncated) {
        const totalTxt =
          currentSpec.query.total_matching !== undefined
            ? ` of ${currentSpec.query.total_matching}`
            : '';
        addChip(`Truncated${totalTxt}`);
      }
      if (qBar.childNodes.length > 0) {
        root.appendChild(qBar);
      }
    }

    if (currentSpec.metrics && currentSpec.metrics.length > 0) {
      const grid = doc.createElement('div');
      grid.className = 'as-sv-metrics';
      for (const metric of currentSpec.metrics) {
        const card = doc.createElement('div');
        card.className = 'as-sv-metric';
        card.dataset['metricId'] = metric.id;
        card.dataset['tone'] = safeTone(metric.tone);

        const lbl = doc.createElement('span');
        lbl.className = 'as-sv-metric-label';
        lbl.textContent = metric.label;

        const val = doc.createElement('span');
        val.className = 'as-sv-metric-value';
        val.textContent = metric.unit ? `${metric.value} ${metric.unit}` : String(metric.value);

        card.appendChild(lbl);
        card.appendChild(val);

        if (metric.delta) {
          const d = doc.createElement('span');
          d.className = 'as-sv-metric-delta';
          d.textContent = metric.delta;
          card.appendChild(d);
        }
        grid.appendChild(card);
      }
      root.appendChild(grid);
    }

    for (const section of currentSpec.sections) {
      switch (section.kind) {
        case 'table':
          root.appendChild(renderTableSection(section));
          break;
        case 'tree':
          root.appendChild(renderTreeSection(section));
          break;
        case 'progress':
          root.appendChild(renderProgressSection(section));
          break;
        case 'chart':
          root.appendChild(renderChartSection(section));
          break;
      }
    }

    if (restoreFocusKey) {
      const escapedKey =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(restoreFocusKey)
          : restoreFocusKey.replace(/["\\]/g, '\\$&');
      const target = root.querySelector<HTMLElement>(
        `[data-focus-key="${escapedKey}"]`,
      );
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
    }
  }

  function applyOptions(next: Partial<StatusViewRendererOptions>): void {
    options = {
      document: doc,
      ...next,
    };
    if (options.theme) {
      root.setAttribute('data-as-theme', options.theme);
    } else {
      root.removeAttribute('data-as-theme');
    }
    if (options.scheme && options.scheme !== 'default') {
      root.setAttribute('data-as-scheme', options.scheme);
    } else {
      root.removeAttribute('data-as-scheme');
    }
  }

  return {
    element: root,
    update(spec: StatusViewSpecV1 | null, nextOptions?: Partial<StatusViewRendererOptions>): void {
      if (nextOptions !== undefined) {
        applyOptions(nextOptions);
      }
      if (spec === null) {
        currentSpec = null;
        lastSurfaceId = null;
        sortState.clear();
        expandedState.clear();
        render();
        return;
      }
      const res = validateStatusViewSpecV1(spec);
      if (!res.ok) {
        throw new Error(
          `Invalid StatusViewSpecV1: ${res.errors[0]?.path ?? '$'} ${res.errors[0]?.message ?? 'validation failed'}`,
        );
      }
      if (lastSurfaceId !== res.value.surface_id) {
        sortState.clear();
        expandedState.clear();
        lastSurfaceId = res.value.surface_id;
      }
      currentSpec = res.value;
      render();
    },
    setOptions(next: Partial<StatusViewRendererOptions>): void {
      applyOptions(next);
      render();
    },
    destroy(): void {
      renderAbort?.abort();
      renderAbort = null;
      currentSpec = null;
      lastSurfaceId = null;
      sortState.clear();
      expandedState.clear();
      while (root.firstChild) {
        root.removeChild(root.firstChild);
      }
      root.remove();
    },
  };
}

export interface RenderStatusViewHtmlOptions extends SurfaceImagePolicyOptions {
  readonly omitHeader?: boolean;
}

/**
 * Pure string HTML renderer for OpenUI fallback hosts without a native DOM renderer.
 * Produces strictly escaped, script-free HTML styled with `--as-*` tokens.
 */
export function renderStatusViewHtml(
  spec: StatusViewSpecV1,
  options?: RenderStatusViewHtmlOptions,
): string {
  const res = validateStatusViewSpecV1(spec);
  if (!res.ok) {
    throw new Error(
      `Invalid StatusViewSpecV1: ${res.errors[0]?.path ?? '$'} ${res.errors[0]?.message ?? 'validation failed'}`,
    );
  }

  const renderProgressHtml = (progress: StatusViewProgressV1, tone?: StatusViewToneV1): string => {
    const counts = escapeHtml(formatProgressCounts(progress));
    const bar =
      progress.parts && progress.parts.length > 0
        ? progress.parts
            .filter((p) => p.value > 0)
            .map((p) => {
              const denom = Math.max(
                progress.total,
                progress.parts!.reduce((a, b) => a + b.value, 0),
                1,
              );
              const pct = Math.min(100, (p.value / denom) * 100).toFixed(1);
              return `<div class="as-sv-progress-fill" style="width:${pct}%;background:${getToneCssVar(safeTone(p.tone))}" title="${escapeHtml(`${p.label}: ${p.value}`)}"></div>`;
            })
            .join('')
        : `<div class="as-sv-progress-fill" style="width:${computeProgressPct(progress)}%;background:${getToneCssVar(safeTone(tone ?? 'progress'))}"></div>`;
    return `<div class="as-sv-progress"><div class="as-sv-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="${progress.total}" aria-valuenow="${progress.done}" aria-label="${counts}">${bar}</div><span class="as-sv-progress-text">${counts}</span></div>`;
  };

  const renderStatusHtml = (value: string, label?: string, tone?: StatusViewToneV1): string => {
    const t = safeTone(tone);
    const shape = shapeOfState(value);
    const txt = escapeHtml(label && label.trim().length > 0 ? label : value);
    const markHtml =
      shape === 'dot'
        ? `<span class="as-sv-status-dot" style="background:${getToneCssVar(t)}" aria-hidden="true"></span>`
        : `<span class="as-sv-status-mark" data-shape="${shape}" style="color:${getToneCssVar(t)}" aria-hidden="true">${renderStatusMarkSvgHtml(shape)}</span>`;
    return `<span class="as-sv-status" data-tone="${t}">${markHtml}<span>${txt}</span></span>`;
  };

  const renderLinkHtml = (label: string, href?: string): string => {
    if (href && isSafeStatusViewHttpUrl(href)) {
      return `<a class="as-sv-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
    }
    return escapeHtml(label);
  };

  const renderIconHtml = (iconUrl?: string): string => {
    if (!iconUrl) return '';
    const safeUrl = resolveSafeImageUrl(iconUrl, options);
    if (!safeUrl) return '';
    return `<img class="as-sv-icon" alt="" aria-hidden="true" referrerpolicy="no-referrer" src="${escapeHtml(safeUrl)}" /> `;
  };

  const renderTreeNodesHtml = (nodes: readonly StatusViewTreeNodeV1[], depth: number): string => {
    const cls = depth === 0 ? 'as-sv-tree' : 'as-sv-tree-children';
    const items = nodes
      .map((n) => {
        const icon = renderIconHtml(n.icon_url);
        const ref = n.ref ? `<span class="as-sv-tree-ref">${escapeHtml(n.ref)}</span>` : '';
        const lbl = `<span class="as-sv-tree-label">${renderLinkHtml(n.label, n.href)}</span>`;
        const st = n.status ? renderStatusHtml(n.status.value, n.status.label, n.status.tone) : '';
        const prio =
          n.priority !== undefined
            ? `<span class="as-sv-badge">${escapeHtml(String(n.priority))}</span>`
            : '';
        const badges = (n.badges ?? [])
          .map((b) => `<span class="as-sv-badge" data-tone="${safeTone(b.tone)}">${escapeHtml(b.label)}</span>`)
          .join('');
        const prog = n.progress ? renderProgressHtml(n.progress, n.status?.tone) : '';
        const meta = n.meta ? `<span class="as-sv-tree-meta">${escapeHtml(n.meta)}</span>` : '';
        const kids =
          n.children && n.children.length > 0 && n.expanded !== false
            ? renderTreeNodesHtml(n.children, depth + 1)
            : '';
        return `<li role="treeitem"><div class="as-sv-tree-row">${icon}${ref}${lbl}${st}${prio}${badges}${prog}${meta}</div>${kids}</li>`;
      })
      .join('');
    return `<ul class="${cls}" role="${depth === 0 ? 'tree' : 'group'}">${items}</ul>`;
  };

  const renderSectionHtml = (section: StatusViewSectionV1): string => {
    const titleHtml = section.title ? `<h3 class="as-sv-section-title">${escapeHtml(section.title)}</h3>` : '';
    const descHtml = section.description ? `<p class="as-sv-section-desc">${escapeHtml(section.description)}</p>` : '';
    let body = '';

    if (section.kind === 'table') {
      if (section.rows.length === 0) {
        body = `<p class="as-sv-empty">${escapeHtml(section.empty_label ?? 'No rows match the current filter.')}</p>`;
      } else {
        const ths = section.columns
          .map((c) => `<th scope="col"${c.align ? ` data-align="${c.align}"` : ''}>${escapeHtml(c.label)}</th>`)
          .join('');
        const trs = section.rows
          .map((r) => {
            const tds = section.columns
              .map((c, idx) => {
                const v = r.cells[c.id];
                const icon = idx === 0 ? renderIconHtml(r.icon_url) : '';
                let cellHtml = '—';
                if (v !== null && v !== undefined) {
                  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                    cellHtml = idx === 0 && r.href ? renderLinkHtml(String(v), r.href) : escapeHtml(String(v));
                  } else if (v.kind === 'badge') {
                    cellHtml = `<span class="as-sv-badge" data-tone="${safeTone(v.tone)}">${escapeHtml(v.label)}</span>`;
                  } else if (v.kind === 'status') {
                    cellHtml = renderStatusHtml(v.value, v.label, v.tone);
                  } else if (v.kind === 'progress') {
                    cellHtml = renderProgressHtml(v.progress, r.tone);
                  } else if (v.kind === 'link') {
                    cellHtml = renderLinkHtml(v.label, v.href);
                  } else if (v.kind === 'time') {
                    const fmt = formatTimeCell(v.at, v.label);
                    cellHtml = `<time datetime="${escapeHtml(v.at)}" title="${escapeHtml(fmt.title)}">${escapeHtml(fmt.text)}</time>`;
                  }
                }
                return `<td${c.align ? ` data-align="${c.align}"` : ''}>${icon}${cellHtml}</td>`;
              })
              .join('');
            return `<tr>${tds}</tr>`;
          })
          .join('');
        body = `<div class="as-sv-table-wrap"><table class="as-sv-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
      }
    } else if (section.kind === 'tree') {
      body =
        section.nodes.length === 0
          ? `<p class="as-sv-empty">${escapeHtml(section.empty_label ?? 'No items to display.')}</p>`
          : renderTreeNodesHtml(section.nodes, 0);
    } else if (section.kind === 'progress') {
      body =
        section.items.length === 0
          ? `<p class="as-sv-empty">${escapeHtml(section.empty_label ?? 'No progress items.')}</p>`
          : `<div class="as-sv-progress-list">${section.items
              .map(
                (i) =>
                  `<div class="as-sv-progress-item"><div class="as-sv-progress-row"><strong>${renderLinkHtml(i.label, i.href)}</strong>${i.subtitle ? `<span class="as-sv-section-desc">${escapeHtml(i.subtitle)}</span>` : ''}</div>${renderProgressHtml(i.progress, i.tone)}</div>`,
              )
              .join('')}</div>`;
    } else if (section.kind === 'chart') {
      const pts = section.series.flatMap((s) => s.points);
      if (pts.length === 0) {
        body = `<p class="as-sv-empty">${escapeHtml(section.empty_label ?? 'No chart data.')}</p>`;
      } else {
        const maxVal = Math.max(...pts.map((p) => p.value), 1);
        const unitSuffix = section.unit ? ` ${section.unit}` : '';
        body = `<div class="as-sv-chart-bars">${section.series
          .flatMap((s) =>
            s.points.map((p) => {
              const pct = ((p.value / maxVal) * 100).toFixed(1);
              return `<div class="as-sv-chart-bar-row"><span>${escapeHtml(p.label)}</span><div class="as-sv-chart-bar-track"><div class="as-sv-progress-fill" style="width:${pct}%;background:${getToneCssVar(safeTone(p.tone ?? s.tone ?? 'info'))}"></div></div><span class="as-sv-progress-text">${escapeHtml(`${p.value}${unitSuffix}`)}</span></div>`;
            }),
          )
          .join('')}</div>`;
      }
    }

    return `<section class="as-sv-section" data-section-kind="${section.kind}">${titleHtml}${descHtml}${body}</section>`;
  };

  const metricsHtml =
    spec.metrics && spec.metrics.length > 0
      ? `<div class="as-sv-metrics">${spec.metrics
          .map(
            (m) =>
              `<div class="as-sv-metric" data-tone="${safeTone(m.tone)}"><span class="as-sv-metric-label">${escapeHtml(m.label)}</span><span class="as-sv-metric-value">${escapeHtml(m.unit ? `${m.value} ${m.unit}` : String(m.value))}</span>${m.delta ? `<span class="as-sv-metric-delta">${escapeHtml(m.delta)}</span>` : ''}</div>`,
          )
          .join('')}</div>`
      : '';

  const headerBlock = options?.omitHeader
    ? ''
    : `<header class="as-sv-header"><h2 class="as-sv-title">${escapeHtml(spec.title)}</h2>${spec.subtitle ? `<p class="as-sv-subtitle">${escapeHtml(spec.subtitle)}</p>` : ''}${spec.summary ? `<p class="as-sv-summary">${escapeHtml(spec.summary)}</p>` : ''}</header>`;
  const sectionsHtml = spec.sections.map(renderSectionHtml).join('');
  return `<div class="as-status-view" data-as-surface-schema="${STATUS_VIEW_SCHEMA_ID}" data-as-surface-id="${escapeHtml(spec.surface_id)}">${headerBlock}${metricsHtml}${sectionsHtml}</div>`;
}
