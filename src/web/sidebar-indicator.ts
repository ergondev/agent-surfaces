export const SIDEBAR_INDICATOR_MODES = ['left', 'right', 'right-clean'] as const;

export type SidebarIndicatorMode = (typeof SIDEBAR_INDICATOR_MODES)[number];

export const SIDEBAR_INDICATOR_ATTR = 'data-as-sidebar-indicator';

export function normalizeSidebarIndicatorMode(value: unknown): SidebarIndicatorMode {
  if (value === 'right' || value === 'right-clean' || value === 'left') {
    return value;
  }
  return 'left';
}

export function applySidebarIndicatorMode(
  root: Element,
  mode: SidebarIndicatorMode,
): SidebarIndicatorMode {
  const normalized = normalizeSidebarIndicatorMode(mode);
  root.setAttribute(SIDEBAR_INDICATOR_ATTR, normalized);
  return normalized;
}
