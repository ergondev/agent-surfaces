import {
  isSafeSurfaceUrl,
  resolveSafeImageUrl,
  type SurfaceImagePolicyOptions,
} from '../core/index.js';
import { DEFAULT_TRIAGE_GROUP } from './controller.js';
import {
  isTriageStatus,
  normalizeTriageItem,
  type TriageDiagnosticV1,
  type TriageEvidenceV1,
  type TriageItemV1,
  type TriageListStateV1,
  type TriageSeverityV1,
  type TriageStatusV1,
} from './types.js';

export interface RenderTriageListProps extends SurfaceImagePolicyOptions {
  readonly surfaceId?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly items: readonly TriageItemV1[];
  readonly state?: Partial<TriageListStateV1>;
  readonly defaultGroup?: string;
  readonly includeStyles?: boolean;
  readonly emptyText?: string;
  readonly onDiagnostic?: (diagnostic: TriageDiagnosticV1) => void;
}

const STATUS_LABELS: Readonly<Record<TriageStatusV1, string>> = {
  auto_fixed: 'Auto fixed',
  fixed: 'Fixed',
  needs_decision: 'Needs decision',
  open: 'Open',
  in_progress: 'In progress',
  parked: 'Parked',
  deferred: 'Deferred',
};

const STATUS_MODIFIER: Readonly<Record<TriageStatusV1, string>> = {
  auto_fixed: 'auto-fixed',
  fixed: 'fixed',
  needs_decision: 'needs-decision',
  open: 'open',
  in_progress: 'in-progress',
  parked: 'parked',
  deferred: 'deferred',
};

const SEVERITY_LABELS: Readonly<Record<TriageSeverityV1, string>> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderEvidenceItem(
  evidence: TriageEvidenceV1,
  imagePolicy?: SurfaceImagePolicyOptions,
): string {
  const parts: string[] = [];
  const escapedLabel = escapeHtml(evidence.label);

  if (evidence.href && isSafeSurfaceUrl(evidence.href)) {
    parts.push(
      `<a class="as-triage-link" href="${escapeHtml(evidence.href)}" target="_blank" rel="noopener noreferrer">${escapedLabel}</a>`,
    );
  } else {
    parts.push(`<span class="as-triage-evidence-label">${escapedLabel}</span>`);
  }

  if (evidence.path) {
    const location =
      evidence.line !== undefined
        ? `${evidence.path}:${String(evidence.line)}`
        : evidence.path;
    parts.push(
      `<code class="as-triage-code">${escapeHtml(location)}</code>`,
    );
  }

  if (evidence.image_url) {
    const safeImageUrl = resolveSafeImageUrl(evidence.image_url, imagePolicy);
    if (safeImageUrl) {
      parts.push(
        `<img class="as-triage-evidence-img" src="${escapeHtml(safeImageUrl)}" alt="${escapedLabel}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`,
      );
    } else {
      parts.push(
        `<span class="as-triage-evidence-img-fallback" data-as-image-blocked="true">Image blocked: ${escapedLabel}</span>`,
      );
    }
  }

  return `<li class="as-triage-evidence-item">${parts.join('')}</li>`;
}

function renderTriageRow(
  rawItem: TriageItemV1,
  selected: boolean,
  effectiveStatus: TriageStatusV1,
  imagePolicy?: SurfaceImagePolicyOptions,
): string {
  const item = normalizeTriageItem(rawItem);
  const escapedId = escapeHtml(item.id);
  const isKnownStatus = isTriageStatus(effectiveStatus);
  const rawStatus =
    typeof effectiveStatus === 'string' && effectiveStatus.trim().length > 0
      ? effectiveStatus
      : 'open';
  const escapedStatus = escapeHtml(rawStatus);
  const statusMod = isKnownStatus
    ? escapeHtml(STATUS_MODIFIER[effectiveStatus])
    : 'unknown';
  const statusLabel = isKnownStatus
    ? escapeHtml(STATUS_LABELS[effectiveStatus])
    : escapeHtml(rawStatus);

  const metaBadges: string[] = [];

  if (item.severity) {
    const escapedSeverity = escapeHtml(item.severity);
    const severityLabel = escapeHtml(
      SEVERITY_LABELS[item.severity] ?? item.severity,
    );
    metaBadges.push(
      `<span class="as-chip as-triage-severity as-triage-severity--${escapedSeverity}" data-as-severity="${escapedSeverity}">${severityLabel}</span>`,
    );
  }

  if (item.category) {
    metaBadges.push(
      `<span class="as-chip as-triage-category">${escapeHtml(item.category)}</span>`,
    );
  }

  if (item.external_ref) {
    const refText = item.external_ref.project
      ? `${item.external_ref.project}/${item.external_ref.id}`
      : item.external_ref.id;
    const escapedRef = escapeHtml(refText);
    if (item.external_ref.url && isSafeSurfaceUrl(item.external_ref.url)) {
      metaBadges.push(
        `<a class="as-chip as-triage-ref-link" href="${escapeHtml(item.external_ref.url)}" target="_blank" rel="noopener noreferrer">${escapedRef}</a>`,
      );
    } else {
      metaBadges.push(`<span class="as-chip as-triage-ref">${escapedRef}</span>`);
    }
  }

  const summaryHtml = item.summary
    ? `<p class="as-triage-summary">${escapeHtml(item.summary)}</p>`
    : '';

  const evidenceHtml =
    item.evidence && item.evidence.length > 0
      ? `<ul class="as-triage-evidence">${item.evidence.map((entry) => renderEvidenceItem(entry, imagePolicy)).join('')}</ul>`
      : '';

  const threadHtml =
    item.thread_link && isSafeSurfaceUrl(item.thread_link)
      ? `<a class="as-triage-link as-triage-thread-link" href="${escapeHtml(item.thread_link)}" target="_blank" rel="noopener noreferrer">Thread</a>`
      : '';

  const footerActions = [
    `<button type="button" class="as-triage-btn as-triage-btn--ghost" data-as-action="discuss" data-as-item-id="${escapedId}" data-as-mode="draft">Discuss</button>`,
    threadHtml,
  ]
    .filter(Boolean)
    .join('');

  return [
    `<li class="as-triage-row${selected ? ' as-triage-row--selected' : ''}" data-as-item-id="${escapedId}" data-as-status="${escapedStatus}">`,
    `<div class="as-triage-row-main">`,
    `<label class="as-triage-check-wrap">`,
    `<input type="checkbox" class="as-triage-checkbox" data-as-action="toggle-select" data-as-item-id="${escapedId}"${selected ? ' checked' : ''} aria-label="Select ${escapeHtml(item.title)}" />`,
    `</label>`,
    `<div class="as-triage-body">`,
    `<div class="as-triage-row-header">`,
    `<span class="as-triage-title">${escapeHtml(item.title)}</span>`,
    `<span class="as-chip as-triage-status as-triage-status--${statusMod}" data-as-status="${escapedStatus}">${statusLabel}</span>`,
    `</div>`,
    metaBadges.length > 0
      ? `<div class="as-triage-meta">${metaBadges.join('')}</div>`
      : '',
    summaryHtml,
    evidenceHtml,
    `<div class="as-triage-row-actions">${footerActions}</div>`,
    `</div>`,
    `</div>`,
    `</li>`,
  ]
    .filter(Boolean)
    .join('');
}

export function renderTriageListHtml(props: RenderTriageListProps): string {
  const defaultGroup = props.defaultGroup?.trim() || DEFAULT_TRIAGE_GROUP;
  const selectedSet = new Set(props.state?.selectedIds ?? []);
  const collapsedSet = new Set(props.state?.collapsedGroups ?? []);
  const statusOverrides = props.state?.statusOverrides ?? {};
  const imagePolicy: SurfaceImagePolicyOptions | undefined =
    props.allowedImageOrigins !== undefined || props.resolveImageUrl !== undefined
      ? {
          ...(props.allowedImageOrigins !== undefined
            ? { allowedImageOrigins: props.allowedImageOrigins }
            : {}),
          ...(props.resolveImageUrl !== undefined
            ? { resolveImageUrl: props.resolveImageUrl }
            : {}),
        }
      : undefined;

  const normalizedItems = props.items.map((item) =>
    normalizeTriageItem(
      item,
      props.onDiagnostic ? { onDiagnostic: props.onDiagnostic } : undefined,
    ),
  );
  const groupMap = new Map<string, TriageItemV1[]>();

  for (const item of normalizedItems) {
    const groupName = item.group?.trim() || defaultGroup;
    let bucket = groupMap.get(groupName);
    if (!bucket) {
      bucket = [];
      groupMap.set(groupName, bucket);
    }
    bucket.push(item);
  }

  const selectedCount = normalizedItems.filter((item) =>
    selectedSet.has(item.id),
  ).length;

  const headerParts: string[] = [];
  if (props.title) {
    headerParts.push(
      `<h2 class="as-triage-heading">${escapeHtml(props.title)}</h2>`,
    );
  }
  if (props.summary) {
    headerParts.push(
      `<p class="as-triage-description">${escapeHtml(props.summary)}</p>`,
    );
  }

  const toolbarHtml = [
    `<div class="as-triage-toolbar">`,
    `<div class="as-triage-heading-block">${headerParts.join('')}</div>`,
    `<div class="as-triage-toolbar-actions">`,
    `<button type="button" class="as-triage-btn as-triage-btn--primary" data-as-action="action-now"${selectedCount === 0 ? ' disabled' : ''}>Action now${selectedCount > 0 ? ` (${String(selectedCount)})` : ''}</button>`,
    `</div>`,
    `</div>`,
  ].join('');

  const groupsHtml: string[] = [];
  let groupIndex = 0;

  for (const [groupName, items] of groupMap.entries()) {
    const collapsed = collapsedSet.has(groupName);
    const escapedGroup = escapeHtml(groupName);

    if (groupIndex > 0) {
      groupsHtml.push('<hr class="as-divider as-triage-divider" />');
    }

    const rowsHtml = collapsed
      ? ''
      : `<ul class="as-triage-list">${items
          .map((item) => {
            const override = Object.hasOwn(statusOverrides, item.id)
              ? statusOverrides[item.id]
              : undefined;
            const effectiveStatus = isTriageStatus(override)
              ? override
              : item.status;
            return renderTriageRow(
              item,
              selectedSet.has(item.id),
              effectiveStatus,
              imagePolicy,
            );
          })
          .join('')}</ul>`;

    groupsHtml.push(
      [
        `<section class="as-triage-group${collapsed ? ' as-triage-group--collapsed' : ''}" data-as-group="${escapedGroup}">`,
        `<div class="as-triage-group-header">`,
        `<button type="button" class="as-triage-group-toggle" data-as-action="toggle-group" data-as-group="${escapedGroup}" aria-expanded="${collapsed ? 'false' : 'true'}">`,
        `<span class="as-triage-group-name">${escapedGroup}</span>`,
        `<span class="as-chip as-triage-group-count">${String(items.length)}</span>`,
        `</button>`,
        `</div>`,
        rowsHtml,
        `</section>`,
      ].join(''),
    );

    groupIndex += 1;
  }

  const bodyHtml =
    groupsHtml.length > 0
      ? `<div class="as-triage-groups">${groupsHtml.join('')}</div>`
      : `<p class="as-triage-empty">${escapeHtml(props.emptyText ?? 'No triage items.')}</p>`;

  const surfaceAttr = props.surfaceId
    ? ` data-as-surface-id="${escapeHtml(props.surfaceId)}"`
    : '';

  const stylePrefix = props.includeStyles
    ? `<style>${getTriageListCss()}</style>`
    : '';

  return `${stylePrefix}<div class="as-surface as-triage"${surfaceAttr}>${toolbarHtml}${bodyHtml}</div>`;
}

const TRIAGE_LIST_CSS = `/* @ergondev/agent-surfaces TriageList styles */

.as-triage {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
  word-break: break-word;
  background-color: var(--as-bg-surface);
  color: var(--as-text-primary);
  border: 1px solid var(--as-border-hairline);
  border-radius: var(--as-radius-md);
  padding: var(--as-space-4);
  font-family: var(--as-font-sans);
  font-size: var(--as-font-size-sm);
  line-height: var(--as-line-height-normal);
}

.as-triage *,
.as-triage *::before,
.as-triage *::after {
  box-sizing: border-box;
  min-width: 0;
}

.as-triage-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--as-space-3);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  margin-bottom: var(--as-space-3);
}

.as-triage-heading-block {
  flex: 1 1 180px;
  min-width: 0;
  max-width: 100%;
}

.as-triage-heading {
  margin: 0;
  font-size: var(--as-font-size-md);
  font-weight: var(--as-font-weight-semibold);
  line-height: var(--as-line-height-tight);
  color: var(--as-text-primary);
  overflow-wrap: anywhere;
}

.as-triage-description {
  margin: var(--as-space-1) 0 0;
  font-size: var(--as-font-size-xs);
  color: var(--as-text-muted);
  overflow-wrap: anywhere;
}

.as-triage-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--as-space-2);
  max-width: 100%;
  min-width: 0;
}

.as-triage-groups {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
}

.as-triage-divider {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  height: 1px;
  border: 0;
  margin: var(--as-space-3) 0;
  background-color: var(--as-border-hairline);
}

.as-triage-group {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
}

.as-triage-group-header {
  display: flex;
  align-items: center;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin-bottom: var(--as-space-2);
}

.as-triage-group-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--as-space-2);
  max-width: 100%;
  min-width: 0;
  padding: var(--as-space-1) 0;
  border: 0;
  background: transparent;
  color: var(--as-text-secondary);
  font-family: inherit;
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-semibold);
  letter-spacing: 0.02em;
  text-transform: uppercase;
  cursor: pointer;
  text-align: left;
  overflow-wrap: anywhere;
}

.as-triage-group-toggle:focus-visible,
.as-triage-btn:focus-visible,
.as-triage-link:focus-visible,
.as-triage-ref-link:focus-visible,
.as-triage-checkbox:focus-visible {
  outline: 2px solid var(--as-border-focus);
  outline-offset: 2px;
}

.as-triage-list {
  list-style: none;
  margin: 0 0 0 var(--as-space-2);
  padding: 0 0 0 var(--as-space-3);
  border-left: 1px solid var(--as-border-hairline);
  display: flex;
  flex-direction: column;
  gap: var(--as-space-2);
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
}

.as-triage-row {
  position: relative;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  padding: var(--as-space-2) var(--as-space-3);
  border: 1px solid var(--as-border-hairline);
  border-radius: var(--as-radius-sm);
  background-color: var(--as-bg-elevated);
}

.as-triage-row::before {
  content: "";
  position: absolute;
  left: calc(var(--as-space-3) * -1 - 1px);
  top: var(--as-space-4);
  width: var(--as-space-3);
  height: 1px;
  background-color: var(--as-border-hairline);
}

.as-triage-row--selected {
  border-color: var(--as-accent);
  background-color: var(--as-bg-subtle);
}

.as-triage-row-main {
  display: flex;
  align-items: flex-start;
  gap: var(--as-space-2);
  width: 100%;
  max-width: 100%;
  min-width: 0;
}

.as-triage-check-wrap {
  display: inline-flex;
  align-items: center;
  padding-top: 2px;
  flex-shrink: 0;
}

.as-triage-checkbox {
  margin: 0;
  accent-color: var(--as-accent);
  cursor: pointer;
}

.as-triage-body {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-1);
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
}

.as-triage-row-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--as-space-2);
  width: 100%;
  max-width: 100%;
  min-width: 0;
}

.as-triage-title {
  flex: 1 1 160px;
  min-width: 0;
  font-weight: var(--as-font-weight-medium);
  color: var(--as-text-primary);
  overflow-wrap: anywhere;
}

.as-triage-status {
  margin-inline-start: auto;
  flex-shrink: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}

.as-triage-status--auto-fixed {
  color: var(--as-status-auto-fixed);
  background-color: var(--as-status-auto-fixed-bg);
  border-color: var(--as-status-auto-fixed);
}

.as-triage-status--fixed {
  color: var(--as-status-fixed);
  background-color: var(--as-status-fixed-bg);
  border-color: var(--as-status-fixed);
}

.as-triage-status--needs-decision {
  color: var(--as-status-needs-decision);
  background-color: var(--as-status-needs-decision-bg);
  border-color: var(--as-status-needs-decision);
}

.as-triage-status--open {
  color: var(--as-status-open);
  background-color: var(--as-status-open-bg);
  border-color: var(--as-status-open);
}

.as-triage-status--in-progress {
  color: var(--as-status-in-progress);
  background-color: var(--as-status-in-progress-bg);
  border-color: var(--as-status-in-progress);
}

.as-triage-status--parked {
  color: var(--as-status-parked);
  background-color: var(--as-status-parked-bg);
  border-color: var(--as-status-parked);
}

.as-triage-status--deferred {
  color: var(--as-status-deferred);
  background-color: var(--as-status-deferred-bg);
  border-color: var(--as-status-deferred);
}

.as-triage-severity--critical {
  color: var(--as-severity-critical);
  background-color: var(--as-severity-critical-bg);
  border-color: var(--as-severity-critical);
}

.as-triage-severity--high {
  color: var(--as-severity-high);
  background-color: var(--as-severity-high-bg);
  border-color: var(--as-severity-high);
}

.as-triage-severity--medium {
  color: var(--as-severity-medium);
  background-color: var(--as-severity-medium-bg);
  border-color: var(--as-severity-medium);
}

.as-triage-severity--low {
  color: var(--as-severity-low);
  background-color: var(--as-severity-low-bg);
  border-color: var(--as-severity-low);
}

.as-triage-severity--info {
  color: var(--as-severity-info);
  background-color: var(--as-severity-info-bg);
  border-color: var(--as-severity-info);
}

.as-triage-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--as-space-1);
  max-width: 100%;
  min-width: 0;
}

.as-triage-summary {
  margin: 0;
  color: var(--as-text-secondary);
  font-size: var(--as-font-size-xs);
  overflow-wrap: anywhere;
}

.as-triage-evidence {
  list-style: none;
  margin: var(--as-space-1) 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--as-space-1);
  max-width: 100%;
  min-width: 0;
}

.as-triage-evidence-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--as-space-2);
  font-size: var(--as-font-size-xs);
  color: var(--as-text-secondary);
  max-width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}

.as-triage-code {
  font-family: var(--as-font-mono);
  font-size: var(--as-font-size-xs);
  padding: 1px var(--as-space-1);
  border-radius: var(--as-radius-xs);
  background-color: var(--as-bg-subtle);
  color: var(--as-text-secondary);
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.as-triage-evidence-img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: var(--as-radius-xs);
  border: 1px solid var(--as-border-hairline);
}

.as-triage-link,
.as-triage-ref-link {
  color: var(--as-accent);
  text-decoration: none;
  overflow-wrap: anywhere;
}

.as-triage-link:hover,
.as-triage-ref-link:hover {
  color: var(--as-accent-hover);
  text-decoration: underline;
}

.as-triage-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--as-space-2);
  margin-top: var(--as-space-1);
  max-width: 100%;
  min-width: 0;
}

.as-triage-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--as-space-1);
  max-width: 100%;
  min-width: 0;
  padding: var(--as-space-1) var(--as-space-3);
  border-radius: var(--as-radius-sm);
  border: 1px solid var(--as-border-strong);
  background-color: var(--as-bg-surface);
  color: var(--as-text-primary);
  font-family: inherit;
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-medium);
  cursor: pointer;
  overflow-wrap: anywhere;
}

.as-triage-btn--primary {
  border-color: var(--as-accent);
  background-color: var(--as-accent);
  color: var(--as-accent-contrast);
}

.as-triage-btn--primary:hover:not(:disabled) {
  background-color: var(--as-accent-hover);
  border-color: var(--as-accent-hover);
}

.as-triage-btn--ghost {
  border-color: var(--as-border-hairline);
  background-color: transparent;
  color: var(--as-text-secondary);
}

.as-triage-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.as-triage-empty {
  margin: 0;
  color: var(--as-text-muted);
  font-size: var(--as-font-size-sm);
}

@media (max-width: 480px) {
  .as-triage {
    padding: var(--as-space-3);
  }

  .as-triage-list {
    margin-left: var(--as-space-1);
    padding-left: var(--as-space-2);
  }

  .as-triage-row {
    padding: var(--as-space-2);
  }

  .as-triage-row::before {
    left: calc(var(--as-space-2) * -1 - 1px);
    width: var(--as-space-2);
  }
}
`;

export function getTriageListCss(): string {
  return TRIAGE_LIST_CSS;
}
