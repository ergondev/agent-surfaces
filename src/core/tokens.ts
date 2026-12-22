export const AS_TOKEN_PREFIX = '--as-' as const;

export const AS_STATUS_KEYS = [
  'auto_fixed',
  'fixed',
  'needs_decision',
  'open',
  'in_progress',
  'parked',
  'deferred',
] as const;

export type SurfaceStatusKey = (typeof AS_STATUS_KEYS)[number];

export const AS_SEVERITY_KEYS = [
  'critical',
  'high',
  'medium',
  'low',
  'info',
] as const;

export type SurfaceSeverityKey = (typeof AS_SEVERITY_KEYS)[number];

export const AS_LAYOUT_CLASSES = {
  surface: 'as-surface',
  row: 'as-row',
  divider: 'as-divider',
  chip: 'as-chip',
} as const;

export const AS_CSS_TOKENS = {
  bg: {
    surface: '--as-bg-surface',
    elevated: '--as-bg-elevated',
    subtle: '--as-bg-subtle',
  },
  border: {
    hairline: '--as-border-hairline',
    strong: '--as-border-strong',
    focus: '--as-border-focus',
  },
  text: {
    primary: '--as-text-primary',
    secondary: '--as-text-secondary',
    muted: '--as-text-muted',
    inverse: '--as-text-inverse',
  },
  accent: {
    default: '--as-accent',
    hover: '--as-accent-hover',
    subtle: '--as-accent-subtle',
    contrast: '--as-accent-contrast',
  },
  status: {
    auto_fixed: '--as-status-auto-fixed',
    auto_fixed_bg: '--as-status-auto-fixed-bg',
    fixed: '--as-status-fixed',
    fixed_bg: '--as-status-fixed-bg',
    needs_decision: '--as-status-needs-decision',
    needs_decision_bg: '--as-status-needs-decision-bg',
    open: '--as-status-open',
    open_bg: '--as-status-open-bg',
    in_progress: '--as-status-in-progress',
    in_progress_bg: '--as-status-in-progress-bg',
    parked: '--as-status-parked',
    parked_bg: '--as-status-parked-bg',
    deferred: '--as-status-deferred',
    deferred_bg: '--as-status-deferred-bg',
  },
  severity: {
    critical: '--as-severity-critical',
    critical_bg: '--as-severity-critical-bg',
    high: '--as-severity-high',
    high_bg: '--as-severity-high-bg',
    medium: '--as-severity-medium',
    medium_bg: '--as-severity-medium-bg',
    low: '--as-severity-low',
    low_bg: '--as-severity-low-bg',
    info: '--as-severity-info',
    info_bg: '--as-severity-info-bg',
  },
  radius: {
    xs: '--as-radius-xs',
    sm: '--as-radius-sm',
    md: '--as-radius-md',
    lg: '--as-radius-lg',
    pill: '--as-radius-pill',
  },
  space: {
    1: '--as-space-1',
    2: '--as-space-2',
    3: '--as-space-3',
    4: '--as-space-4',
    5: '--as-space-5',
    6: '--as-space-6',
  },
  typography: {
    fontSans: '--as-font-sans',
    fontMono: '--as-font-mono',
    sizeXs: '--as-font-size-xs',
    sizeSm: '--as-font-size-sm',
    sizeMd: '--as-font-size-md',
    sizeLg: '--as-font-size-lg',
    lineHeightTight: '--as-line-height-tight',
    lineHeightNormal: '--as-line-height-normal',
    weightRegular: '--as-font-weight-regular',
    weightMedium: '--as-font-weight-medium',
    weightSemibold: '--as-font-weight-semibold',
  },
} as const;

type NestedStringValues<T> = T extends string
  ? T
  : T extends Record<string, unknown>
    ? NestedStringValues<T[keyof T]>
    : never;

export type AsCssTokenName = NestedStringValues<typeof AS_CSS_TOKENS>;

export const AS_BASE_TOKEN_VALUES = {
  [AS_CSS_TOKENS.radius.xs]: '4px',
  [AS_CSS_TOKENS.radius.sm]: '6px',
  [AS_CSS_TOKENS.radius.md]: '10px',
  [AS_CSS_TOKENS.radius.lg]: '14px',
  [AS_CSS_TOKENS.radius.pill]: '9999px',
  [AS_CSS_TOKENS.space[1]]: '4px',
  [AS_CSS_TOKENS.space[2]]: '8px',
  [AS_CSS_TOKENS.space[3]]: '12px',
  [AS_CSS_TOKENS.space[4]]: '16px',
  [AS_CSS_TOKENS.space[5]]: '20px',
  [AS_CSS_TOKENS.space[6]]: '24px',
  [AS_CSS_TOKENS.typography.fontSans]:
    'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  [AS_CSS_TOKENS.typography.fontMono]:
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  [AS_CSS_TOKENS.typography.sizeXs]: '0.75rem',
  [AS_CSS_TOKENS.typography.sizeSm]: '0.875rem',
  [AS_CSS_TOKENS.typography.sizeMd]: '1rem',
  [AS_CSS_TOKENS.typography.sizeLg]: '1.125rem',
  [AS_CSS_TOKENS.typography.lineHeightTight]: '1.3',
  [AS_CSS_TOKENS.typography.lineHeightNormal]: '1.5',
  [AS_CSS_TOKENS.typography.weightRegular]: '400',
  [AS_CSS_TOKENS.typography.weightMedium]: '500',
  [AS_CSS_TOKENS.typography.weightSemibold]: '600',
} as const;

export const AS_LIGHT_TOKEN_VALUES = {
  [AS_CSS_TOKENS.bg.surface]: '#ffffff',
  [AS_CSS_TOKENS.bg.elevated]: '#f8fafc',
  [AS_CSS_TOKENS.bg.subtle]: '#f1f5f9',
  [AS_CSS_TOKENS.border.hairline]: '#e2e8f0',
  [AS_CSS_TOKENS.border.strong]: '#cbd5e1',
  [AS_CSS_TOKENS.border.focus]: '#2563eb',
  [AS_CSS_TOKENS.text.primary]: '#0f172a',
  [AS_CSS_TOKENS.text.secondary]: '#334155',
  [AS_CSS_TOKENS.text.muted]: '#64748b',
  [AS_CSS_TOKENS.text.inverse]: '#ffffff',
  [AS_CSS_TOKENS.accent.default]: '#2563eb',
  [AS_CSS_TOKENS.accent.hover]: '#1d4ed8',
  [AS_CSS_TOKENS.accent.subtle]: '#dbeafe',
  [AS_CSS_TOKENS.accent.contrast]: '#ffffff',
  [AS_CSS_TOKENS.status.auto_fixed]: '#0f766e',
  [AS_CSS_TOKENS.status.auto_fixed_bg]: '#ccfbf1',
  [AS_CSS_TOKENS.status.fixed]: '#15803d',
  [AS_CSS_TOKENS.status.fixed_bg]: '#dcfce7',
  [AS_CSS_TOKENS.status.needs_decision]: '#b45309',
  [AS_CSS_TOKENS.status.needs_decision_bg]: '#fef3c7',
  [AS_CSS_TOKENS.status.open]: '#1d4ed8',
  [AS_CSS_TOKENS.status.open_bg]: '#dbeafe',
  [AS_CSS_TOKENS.status.in_progress]: '#6d28d9',
  [AS_CSS_TOKENS.status.in_progress_bg]: '#ede9fe',
  [AS_CSS_TOKENS.status.parked]: '#475569',
  [AS_CSS_TOKENS.status.parked_bg]: '#e2e8f0',
  [AS_CSS_TOKENS.status.deferred]: '#64748b',
  [AS_CSS_TOKENS.status.deferred_bg]: '#f1f5f9',
  [AS_CSS_TOKENS.severity.critical]: '#b91c1c',
  [AS_CSS_TOKENS.severity.critical_bg]: '#fee2e2',
  [AS_CSS_TOKENS.severity.high]: '#c2410c',
  [AS_CSS_TOKENS.severity.high_bg]: '#ffedd5',
  [AS_CSS_TOKENS.severity.medium]: '#a16207',
  [AS_CSS_TOKENS.severity.medium_bg]: '#fef9c3',
  [AS_CSS_TOKENS.severity.low]: '#1d4ed8',
  [AS_CSS_TOKENS.severity.low_bg]: '#dbeafe',
  [AS_CSS_TOKENS.severity.info]: '#475569',
  [AS_CSS_TOKENS.severity.info_bg]: '#f1f5f9',
} as const;

export const AS_DARK_TOKEN_VALUES = {
  [AS_CSS_TOKENS.bg.surface]: '#0f172a',
  [AS_CSS_TOKENS.bg.elevated]: '#1e293b',
  [AS_CSS_TOKENS.bg.subtle]: '#162033',
  [AS_CSS_TOKENS.border.hairline]: '#334155',
  [AS_CSS_TOKENS.border.strong]: '#475569',
  [AS_CSS_TOKENS.border.focus]: '#60a5fa',
  [AS_CSS_TOKENS.text.primary]: '#f8fafc',
  [AS_CSS_TOKENS.text.secondary]: '#cbd5e1',
  [AS_CSS_TOKENS.text.muted]: '#94a3b8',
  [AS_CSS_TOKENS.text.inverse]: '#0f172a',
  [AS_CSS_TOKENS.accent.default]: '#60a5fa',
  [AS_CSS_TOKENS.accent.hover]: '#93c5fd',
  [AS_CSS_TOKENS.accent.subtle]: '#1e3a5f',
  [AS_CSS_TOKENS.accent.contrast]: '#0f172a',
  [AS_CSS_TOKENS.status.auto_fixed]: '#2dd4bf',
  [AS_CSS_TOKENS.status.auto_fixed_bg]: '#134e4a',
  [AS_CSS_TOKENS.status.fixed]: '#4ade80',
  [AS_CSS_TOKENS.status.fixed_bg]: '#14532d',
  [AS_CSS_TOKENS.status.needs_decision]: '#fbbf24',
  [AS_CSS_TOKENS.status.needs_decision_bg]: '#451a03',
  [AS_CSS_TOKENS.status.open]: '#60a5fa',
  [AS_CSS_TOKENS.status.open_bg]: '#1e3a8a',
  [AS_CSS_TOKENS.status.in_progress]: '#c084fc',
  [AS_CSS_TOKENS.status.in_progress_bg]: '#3b0764',
  [AS_CSS_TOKENS.status.parked]: '#cbd5e1',
  [AS_CSS_TOKENS.status.parked_bg]: '#334155',
  [AS_CSS_TOKENS.status.deferred]: '#94a3b8',
  [AS_CSS_TOKENS.status.deferred_bg]: '#1e293b',
  [AS_CSS_TOKENS.severity.critical]: '#f87171',
  [AS_CSS_TOKENS.severity.critical_bg]: '#450a0a',
  [AS_CSS_TOKENS.severity.high]: '#fb923c',
  [AS_CSS_TOKENS.severity.high_bg]: '#431407',
  [AS_CSS_TOKENS.severity.medium]: '#facc15',
  [AS_CSS_TOKENS.severity.medium_bg]: '#422006',
  [AS_CSS_TOKENS.severity.low]: '#60a5fa',
  [AS_CSS_TOKENS.severity.low_bg]: '#172554',
  [AS_CSS_TOKENS.severity.info]: '#94a3b8',
  [AS_CSS_TOKENS.severity.info_bg]: '#1e293b',
} as const;

export const AS_CSS_TOKEN_NAMES: readonly AsCssTokenName[] = [
  ...(Object.keys(AS_BASE_TOKEN_VALUES) as AsCssTokenName[]),
  ...(Object.keys(AS_LIGHT_TOKEN_VALUES) as AsCssTokenName[]),
];

function formatDeclarations(
  entries: Readonly<Record<string, string>>,
  indent: string,
): string {
  return Object.entries(entries)
    .map(([key, value]) => `${indent}${key}: ${value};`)
    .join('\n');
}

const BASE_TOKENS_CSS = `/* @ergondev/agent-surfaces semantic theme tokens and responsive layout primitives */

:root,
[data-as-theme="light"] {
  color-scheme: light;
${formatDeclarations(AS_BASE_TOKEN_VALUES, '  ')}
${formatDeclarations(AS_LIGHT_TOKEN_VALUES, '  ')}
}

[data-as-theme="dark"] {
  color-scheme: dark;
${formatDeclarations(AS_DARK_TOKEN_VALUES, '  ')}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-as-theme="light"]),
  [data-as-theme="auto"] {
    color-scheme: dark;
${formatDeclarations(AS_DARK_TOKEN_VALUES, '    ')}
  }
}

.as-surface {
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

.as-surface *,
.as-surface *::before,
.as-surface *::after {
  box-sizing: border-box;
  min-width: 0;
}

.as-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--as-space-2);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
}

.as-divider {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  height: 1px;
  border: 0;
  margin: var(--as-space-3) 0;
  background-color: var(--as-border-hairline);
  flex-shrink: 0;
}

.as-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--as-space-1);
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
  white-space: normal;
  padding: calc(var(--as-space-1) * 0.5) var(--as-space-2);
  border-radius: var(--as-radius-pill);
  border: 1px solid var(--as-border-hairline);
  background-color: var(--as-bg-elevated);
  color: var(--as-text-secondary);
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-medium);
  line-height: var(--as-line-height-tight);
}

@media (max-width: 480px) {
  .as-surface {
    padding: var(--as-space-3);
  }

  .as-row {
    gap: var(--as-space-2);
  }
}
`;

export function getBaseTokensCss(): string {
  return BASE_TOKENS_CSS;
}
