import {
  isSafeSurfaceUrl,
  resolveSafeImageUrl,
  type SurfaceImagePolicyOptions,
} from '../core/index.js';
import {
  readChoiceOptionNotes,
  type ChoiceAgentInfoV1,
  type ChoiceArtifactV1,
  type ChoiceMetricV1,
  type ChoiceOptionV1,
  type ChoiceSelectionMode,
  type ChoiceStateV1,
  type ChoiceSurfaceSpecV1,
} from './types.js';

export type RenderChoiceSurfaceOptions = SurfaceImagePolicyOptions;

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeChoiceHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

function getSafeUrl(url: string | undefined): string | null {
  if (typeof url !== 'string') {
    return null;
  }
  const trimmed = url.trim();
  if (!isSafeSurfaceUrl(trimmed)) {
    return null;
  }
  return trimmed;
}

function renderAgentHeader(
  agent: ChoiceAgentInfoV1,
  imagePolicy?: SurfaceImagePolicyOptions,
): string {
  const safeAvatar = resolveSafeImageUrl(agent.avatar_url, imagePolicy);
  const escapedName = escapeChoiceHtml(agent.name);
  const initial = escapeChoiceHtml(agent.name.trim().charAt(0).toUpperCase() || '?');

  const avatarHtml = safeAvatar
    ? `<img class="as-choice-avatar" src="${escapeChoiceHtml(safeAvatar)}" alt="${escapedName}" loading="lazy" referrerpolicy="no-referrer" />`
    : `<span class="as-choice-avatar-fallback" aria-hidden="true">${initial}</span>`;

  const badges: string[] = [];
  if (agent.model) {
    badges.push(`<span class="as-chip as-choice-chip">${escapeChoiceHtml(agent.model)}</span>`);
  }
  if (agent.role) {
    badges.push(`<span class="as-chip as-choice-chip">${escapeChoiceHtml(agent.role)}</span>`);
  }

  return `<div class="as-choice-agent">
  ${avatarHtml}
  <div class="as-choice-agent-meta">
    <span class="as-choice-agent-name">${escapedName}</span>
    ${badges.length > 0 ? `<div class="as-row as-choice-agent-badges">${badges.join('')}</div>` : ''}
  </div>
</div>`;
}

function renderMetrics(metrics: readonly ChoiceMetricV1[]): string {
  if (metrics.length === 0) {
    return '';
  }

  const items = metrics
    .map(
      (metric) => `<div class="as-choice-metric">
  <dt class="as-choice-metric-label">${escapeChoiceHtml(metric.label)}</dt>
  <dd class="as-choice-metric-value">${escapeChoiceHtml(metric.value)}</dd>
</div>`,
    )
    .join('');

  return `<dl class="as-choice-metrics">${items}</dl>`;
}

function renderBulletList(
  title: string,
  items: readonly string[],
  variant: 'pros' | 'cons',
): string {
  if (items.length === 0) {
    return '';
  }

  const listItems = items
    .map((item) => `<li class="as-choice-list-item">${escapeChoiceHtml(item)}</li>`)
    .join('');

  return `<div class="as-choice-list-group as-choice-list-group--${variant}">
  <h4 class="as-choice-section-label">${escapeChoiceHtml(title)}</h4>
  <ul class="as-choice-list">${listItems}</ul>
</div>`;
}

function renderArtifacts(artifacts: readonly ChoiceArtifactV1[]): string {
  if (artifacts.length === 0) {
    return '';
  }

  const items = artifacts
    .map((artifact) => {
      const safeHref = getSafeUrl(artifact.href);
      const escapedLabel = escapeChoiceHtml(artifact.label);
      const labelHtml = safeHref
        ? `<a class="as-choice-artifact-link" href="${escapeChoiceHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapedLabel}</a>`
        : `<span class="as-choice-artifact-label">${escapedLabel}</span>`;
      const previewHtml =
        artifact.preview_text !== undefined
          ? `<pre class="as-choice-artifact-preview"><code>${escapeChoiceHtml(artifact.preview_text)}</code></pre>`
          : '';
      return `<li class="as-choice-artifact">${labelHtml}${previewHtml}</li>`;
    })
    .join('');

  return `<div class="as-choice-artifacts">
  <h4 class="as-choice-section-label">Artifacts</h4>
  <ul class="as-choice-artifact-list">${items}</ul>
</div>`;
}

const NOTE_ICON =
  '<svg class="as-choice-option-note-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3.5h10v7H6.5L3 13z"/></svg>';

/** The note of a selected option. A `details` element opens with no script, on a mouse, a finger and a keyboard. */
function renderOptionNote(option: ChoiceOptionV1, note: string): string {
  const escapedId = escapeChoiceHtml(option.id);
  const label = escapeChoiceHtml(option.label);
  const has = note.trim().length > 0;
  return `<details class="as-choice-option-note" data-option-id="${escapedId}" data-has-note="${String(has)}"${has ? ' open' : ''}>
  <summary class="as-choice-option-note-toggle" aria-label="${has ? 'Note' : 'Add a note'} for ${label}">${NOTE_ICON}<span>${has ? 'Note' : 'Add note'}</span></summary>
  <textarea class="as-choice-note-input" data-choice-field="option_note" data-option-id="${escapedId}" rows="2" aria-label="Note for ${label}" placeholder="Optional note on this answer...">${escapeChoiceHtml(note)}</textarea>
</details>`;
}

function renderOptionCard(
  option: ChoiceOptionV1,
  mode: ChoiceSelectionMode,
  isSelected: boolean,
  isCompared: boolean,
  isConfirmed: boolean,
  note: string,
  imagePolicy?: SurfaceImagePolicyOptions,
): string {
  const escapedId = escapeChoiceHtml(option.id);
  const escapedLabel = escapeChoiceHtml(option.label);

  const cardClasses = [
    'as-choice-card',
    isSelected ? 'as-choice-card--selected' : '',
    isCompared ? 'as-choice-card--compared' : '',
    isConfirmed ? 'as-choice-card--confirmed' : '',
    option.recommended ? 'as-choice-card--recommended' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const recommendedBadge = option.recommended
    ? '<span class="as-chip as-choice-badge-recommended">Recommended</span>'
    : '';
  const confirmedBadge = isConfirmed
    ? '<span class="as-chip as-choice-badge-confirmed">Confirmed</span>'
    : '';

  const agentHtml = option.agent ? renderAgentHeader(option.agent, imagePolicy) : '';
  const summaryHtml = option.summary
    ? `<p class="as-choice-summary">${escapeChoiceHtml(option.summary)}</p>`
    : '';
  const metricsHtml = option.metrics ? renderMetrics(option.metrics) : '';
  const prosHtml = option.pros ? renderBulletList('Pros', option.pros, 'pros') : '';
  const consHtml = option.cons ? renderBulletList('Cons', option.cons, 'cons') : '';
  const prosConsHtml =
    prosHtml || consHtml ? `<div class="as-choice-pros-cons">${prosHtml}${consHtml}</div>` : '';
  const artifactsHtml = option.artifacts ? renderArtifacts(option.artifacts) : '';

  const selectText = isSelected ? 'Selected' : mode === 'multiple' ? 'Toggle option' : 'Select';
  const compareText = isCompared ? 'Comparing' : 'Compare';

  return `<article class="${cardClasses}" data-option-id="${escapedId}" data-selected="${String(isSelected)}" data-compared="${String(isCompared)}" data-confirmed="${String(isConfirmed)}" data-recommended="${String(Boolean(option.recommended))}">
  <header class="as-choice-card-header">
    <div class="as-choice-card-title-row">
      <h3 class="as-choice-card-title">${escapedLabel}</h3>
      ${confirmedBadge}${recommendedBadge}
    </div>
    ${agentHtml}
  </header>
  <div class="as-choice-card-body">
    ${summaryHtml}
    ${metricsHtml}
    ${prosConsHtml}
    ${artifactsHtml}
  </div>
  ${isSelected ? renderOptionNote(option, note) : ''}
  <footer class="as-row as-choice-card-actions">
    <button type="button" class="as-choice-btn as-choice-btn--primary" data-choice-action="select_option" data-option-id="${escapedId}" aria-pressed="${String(isSelected)}">${selectText}</button>
    <button type="button" class="as-choice-btn as-choice-btn--secondary" data-choice-action="compare_toggle" data-option-id="${escapedId}" aria-pressed="${String(isCompared)}">${compareText}</button>
    <button type="button" class="as-choice-btn as-choice-btn--ghost" data-choice-action="request_revision" data-option-id="${escapedId}">Request revision</button>
  </footer>
</article>`;
}

function renderComparisonPanel(options: readonly ChoiceOptionV1[]): string {
  if (options.length < 2) {
    return '';
  }

  const columns = options
    .map((option) => {
      const metricsHtml = option.metrics ? renderMetrics(option.metrics) : '';
      const summaryHtml = option.summary
        ? `<p class="as-choice-summary">${escapeChoiceHtml(option.summary)}</p>`
        : '';
      return `<div class="as-choice-compare-col" data-compare-option-id="${escapeChoiceHtml(option.id)}">
  <h4 class="as-choice-compare-title">${escapeChoiceHtml(option.label)}</h4>
  ${option.agent ? `<p class="as-choice-compare-agent">${escapeChoiceHtml(option.agent.name)}</p>` : ''}
  ${summaryHtml}
  ${metricsHtml}
</div>`;
    })
    .join('');

  return `<section class="as-choice-compare-panel" aria-label="Side-by-side comparison">
  <h3 class="as-choice-section-label">Comparing ${options.length} options</h3>
  <div class="as-choice-compare-grid">${columns}</div>
</section>`;
}

export function renderChoiceSurfaceHtml(
  spec: ChoiceSurfaceSpecV1,
  state?: Partial<ChoiceStateV1>,
  options?: RenderChoiceSurfaceOptions,
): string {
  const mode: ChoiceSelectionMode = spec.selection_mode === 'multiple' ? 'multiple' : 'single';
  const selectedSet = new Set(state?.selectedOptionIds ?? []);
  const comparedSet = new Set(state?.comparedOptionIds ?? []);
  const committed = Boolean(state?.committed);
  const committedSet = new Set(
    state?.committedOptionIds ?? (committed ? (state?.selectedOptionIds ?? []) : []),
  );

  const optionNotes = new Map(
    (readChoiceOptionNotes(state?.optionNotes) ?? []).map(({ option_id, note }) => [option_id, note]),
  );

  const cardsHtml = spec.options
    .map((option) =>
      renderOptionCard(
        option,
        mode,
        selectedSet.has(option.id),
        comparedSet.has(option.id),
        committedSet.has(option.id),
        optionNotes.get(option.id) ?? '',
        options,
      ),
    )
    .join('\n');

  const comparedOptions = spec.options.filter((option) => comparedSet.has(option.id));
  const comparisonHtml = renderComparisonPanel(comparedOptions);
  const confirmedOptions = spec.options.filter((option) => committedSet.has(option.id));
  const confirmedSummaryHtml =
    confirmedOptions.length > 0 && !committed
      ? `<p class="as-choice-confirmed-summary">Confirmed: ${confirmedOptions
          .map((option) => escapeChoiceHtml(option.label))
          .join(', ')}</p>`
      : '';

  const descriptionHtml = spec.description
    ? `<p class="as-choice-description">${escapeChoiceHtml(spec.description)}</p>`
    : '';

  const noteHtml = spec.allow_custom_note
    ? `<div class="as-choice-note">
  <label class="as-choice-note-label" for="as-choice-note-${escapeChoiceHtml(spec.surface_id)}">Optional note</label>
  <textarea class="as-choice-note-input" id="as-choice-note-${escapeChoiceHtml(spec.surface_id)}" data-choice-field="note" rows="3" placeholder="Add context or feedback...">${escapeChoiceHtml(state?.note ?? '')}</textarea>
</div>`
    : '';

  const modeLabel = mode === 'multiple' ? 'Multiple selection' : 'Single selection';
  const commitDisabledAttr = selectedSet.size === 0 ? ' disabled' : '';
  const commitText = committed ? 'Selection confirmed' : 'Confirm selection';

  return `<section class="as-surface as-choice-surface" data-as-surface="choice" data-surface-id="${escapeChoiceHtml(spec.surface_id)}" data-selection-mode="${escapeChoiceHtml(mode)}" data-committed="${String(committed)}">
  <header class="as-choice-header">
    <div class="as-row as-choice-header-row">
      <h2 class="as-choice-prompt">${escapeChoiceHtml(spec.prompt)}</h2>
      <span class="as-chip as-choice-mode-chip">${modeLabel}</span>
    </div>
    ${descriptionHtml}
  </header>
  ${comparisonHtml}
  <div class="as-choice-grid">
    ${cardsHtml}
  </div>
  ${noteHtml}
  ${confirmedSummaryHtml}
  <footer class="as-row as-choice-footer">
    <button type="button" class="as-choice-btn as-choice-btn--primary" data-choice-action="commit_selection"${commitDisabledAttr}>${commitText}</button>
    <button type="button" class="as-choice-btn as-choice-btn--ghost" data-choice-action="dismiss">Dismiss</button>
  </footer>
</section>`;
}

const CHOICE_SURFACE_CSS = `/* @ergondev/agent-surfaces Choice UI responsive styles */

.as-choice-surface {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-4);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.as-choice-header {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-2);
  min-width: 0;
  max-width: 100%;
}

.as-choice-header-row {
  justify-content: space-between;
  align-items: flex-start;
}

.as-choice-prompt {
  margin: 0;
  font-size: var(--as-font-size-lg);
  font-weight: var(--as-font-weight-semibold);
  line-height: var(--as-line-height-tight);
  color: var(--as-text-primary);
  min-width: 0;
  overflow-wrap: anywhere;
}

.as-choice-description {
  margin: 0;
  color: var(--as-text-secondary);
  font-size: var(--as-font-size-sm);
  line-height: var(--as-line-height-normal);
  min-width: 0;
  overflow-wrap: anywhere;
}

.as-choice-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--as-space-3);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
}

.as-choice-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--as-space-3);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
  word-break: break-word;
  padding: var(--as-space-4);
  border-radius: var(--as-radius-md);
  border: 1px solid var(--as-border-hairline);
  background-color: var(--as-bg-elevated);
}

.as-choice-card--selected {
  border-color: var(--as-accent);
  box-shadow: 0 0 0 1px var(--as-accent);
  background-color: var(--as-accent-subtle);
}

.as-choice-card--compared {
  border-color: var(--as-border-strong);
}

.as-choice-card--recommended {
  border-top: 3px solid var(--as-status-fixed);
}

.as-choice-card-header {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-2);
  min-width: 0;
}

.as-choice-card-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--as-space-2);
  min-width: 0;
}

.as-choice-card-title {
  margin: 0;
  font-size: var(--as-font-size-md);
  font-weight: var(--as-font-weight-semibold);
  color: var(--as-text-primary);
  min-width: 0;
  overflow-wrap: anywhere;
}

.as-choice-badge-recommended {
  background-color: var(--as-status-fixed-bg);
  color: var(--as-status-fixed);
  border-color: var(--as-status-fixed);
}

.as-choice-agent {
  display: flex;
  align-items: center;
  gap: var(--as-space-2);
  min-width: 0;
  max-width: 100%;
}

.as-choice-avatar,
.as-choice-avatar-fallback {
  width: 28px;
  height: 28px;
  border-radius: var(--as-radius-pill);
  flex-shrink: 0;
}

.as-choice-avatar {
  object-fit: cover;
  border: 1px solid var(--as-border-hairline);
}

.as-choice-avatar-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background-color: var(--as-bg-subtle);
  color: var(--as-text-secondary);
  border: 1px solid var(--as-border-hairline);
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-semibold);
}

.as-choice-agent-meta {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-1);
  min-width: 0;
  flex: 1 1 auto;
}

.as-choice-agent-name {
  font-size: var(--as-font-size-sm);
  font-weight: var(--as-font-weight-medium);
  color: var(--as-text-primary);
  overflow-wrap: anywhere;
}

.as-choice-card-body {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-3);
  min-width: 0;
  flex: 1 1 auto;
}

.as-choice-summary {
  margin: 0;
  color: var(--as-text-secondary);
  font-size: var(--as-font-size-sm);
  overflow-wrap: anywhere;
}

.as-choice-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 110px), 1fr));
  gap: var(--as-space-2);
  margin: 0;
  padding: var(--as-space-2);
  border-radius: var(--as-radius-sm);
  background-color: var(--as-bg-subtle);
  border: 1px solid var(--as-border-hairline);
  min-width: 0;
  max-width: 100%;
}

.as-choice-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.as-choice-metric-label {
  font-size: var(--as-font-size-xs);
  color: var(--as-text-muted);
  overflow-wrap: anywhere;
}

.as-choice-metric-value {
  margin: 0;
  font-size: var(--as-font-size-sm);
  font-weight: var(--as-font-weight-semibold);
  font-family: var(--as-font-mono);
  color: var(--as-text-primary);
  overflow-wrap: anywhere;
}

.as-choice-pros-cons {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-2);
  min-width: 0;
}

.as-choice-section-label {
  margin: 0 0 var(--as-space-1) 0;
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-semibold);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--as-text-muted);
}

.as-choice-list {
  margin: 0;
  padding-left: var(--as-space-4);
  display: flex;
  flex-direction: column;
  gap: var(--as-space-1);
  min-width: 0;
}

.as-choice-list-item {
  font-size: var(--as-font-size-sm);
  color: var(--as-text-secondary);
  overflow-wrap: anywhere;
}

.as-choice-list-group--pros .as-choice-section-label {
  color: var(--as-status-fixed);
}

.as-choice-list-group--cons .as-choice-section-label {
  color: var(--as-severity-high);
}

.as-choice-artifacts {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-1);
  min-width: 0;
}

.as-choice-artifact-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--as-space-2);
  min-width: 0;
}

.as-choice-artifact {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-1);
  padding: var(--as-space-2);
  border-radius: var(--as-radius-sm);
  border: 1px solid var(--as-border-hairline);
  background-color: var(--as-bg-surface);
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
}

.as-choice-artifact-link {
  color: var(--as-accent);
  text-decoration: underline;
  font-weight: var(--as-font-weight-medium);
  overflow-wrap: anywhere;
}

.as-choice-artifact-link:hover {
  color: var(--as-accent-hover);
}

.as-choice-artifact-label {
  color: var(--as-text-primary);
  font-weight: var(--as-font-weight-medium);
  overflow-wrap: anywhere;
}

.as-choice-artifact-preview {
  margin: 0;
  padding: var(--as-space-2);
  border-radius: var(--as-radius-xs);
  background-color: var(--as-bg-subtle);
  color: var(--as-text-secondary);
  font-family: var(--as-font-mono);
  font-size: var(--as-font-size-xs);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  max-width: 100%;
  overflow-x: clip;
}

.as-choice-compare-panel {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-2);
  padding: var(--as-space-3);
  border-radius: var(--as-radius-md);
  border: 1px solid var(--as-border-strong);
  background-color: var(--as-bg-subtle);
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
}

.as-choice-compare-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--as-space-3);
  width: 100%;
  max-width: 100%;
  min-width: 0;
}

.as-choice-compare-col {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-2);
  padding: var(--as-space-3);
  border-radius: var(--as-radius-sm);
  border: 1px solid var(--as-border-hairline);
  background-color: var(--as-bg-surface);
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
}

.as-choice-compare-title {
  margin: 0;
  font-size: var(--as-font-size-sm);
  font-weight: var(--as-font-weight-semibold);
  color: var(--as-text-primary);
  overflow-wrap: anywhere;
}

.as-choice-compare-agent {
  margin: 0;
  font-size: var(--as-font-size-xs);
  color: var(--as-text-muted);
  overflow-wrap: anywhere;
}

.as-choice-note {
  display: flex;
  flex-direction: column;
  gap: var(--as-space-1);
  min-width: 0;
  max-width: 100%;
}

.as-choice-option-note {
  display: grid;
  gap: var(--as-space-1);
  min-width: 0;
  max-width: 100%;
}

.as-choice-option-note-toggle {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: var(--as-space-1);
  width: fit-content;
  min-height: var(--as-size-target, 2rem);
  color: var(--as-text-secondary);
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-medium);
  list-style: none;
  cursor: pointer;
}

.as-choice-option-note-toggle::-webkit-details-marker {
  display: none;
}

.as-choice-option-note[data-has-note="true"] > .as-choice-option-note-toggle {
  color: var(--as-text-primary);
}

.as-choice-note-label {
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-medium);
  color: var(--as-text-secondary);
}

.as-choice-note-input {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  padding: var(--as-space-2);
  border-radius: var(--as-radius-sm);
  border: 1px solid var(--as-border-strong);
  background-color: var(--as-bg-surface);
  color: var(--as-text-primary);
  font-family: var(--as-font-sans);
  font-size: var(--as-font-size-sm);
  resize: vertical;
}

.as-choice-note-input:focus-visible,
.as-choice-option-note-toggle:focus-visible,
.as-choice-btn:focus-visible,
.as-choice-artifact-link:focus-visible {
  outline: 2px solid var(--as-border-focus);
  outline-offset: 2px;
}

.as-choice-card-actions,
.as-choice-footer {
  justify-content: flex-start;
  padding-top: var(--as-space-2);
  border-top: 1px solid var(--as-border-hairline);
}

.as-choice-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  min-width: 0;
  padding: var(--as-space-2) var(--as-space-3);
  border-radius: var(--as-radius-sm);
  border: 1px solid var(--as-border-strong);
  background-color: var(--as-bg-surface);
  color: var(--as-text-primary);
  font-family: var(--as-font-sans);
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-medium);
  line-height: var(--as-line-height-tight);
  cursor: pointer;
  overflow-wrap: anywhere;
}

.as-choice-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.as-choice-btn--primary {
  background-color: var(--as-accent);
  border-color: var(--as-accent);
  color: var(--as-accent-contrast);
}

.as-choice-btn--primary:hover:not(:disabled) {
  background-color: var(--as-accent-hover);
  border-color: var(--as-accent-hover);
}

.as-choice-btn--secondary {
  background-color: var(--as-bg-subtle);
  border-color: var(--as-border-strong);
  color: var(--as-text-primary);
}

.as-choice-btn--ghost {
  background-color: transparent;
  border-color: transparent;
  color: var(--as-text-secondary);
}

@media (min-width: 720px) {
  .as-choice-grid {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
    gap: var(--as-space-4);
  }

  .as-choice-compare-grid {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  }
}

@media (max-width: 480px) {
  .as-choice-card {
    padding: var(--as-space-3);
  }
}
`;

export function getChoiceSurfaceCss(): string {
  return CHOICE_SURFACE_CSS;
}
