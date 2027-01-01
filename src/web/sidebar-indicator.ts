export const SIDEBAR_INDICATOR_POSITIONS = ['left', 'right'] as const;

export type SidebarIndicatorPosition = (typeof SIDEBAR_INDICATOR_POSITIONS)[number];

export const SIDEBAR_INDICATOR_ATTR = 'data-as-sidebar-indicator';
export const SIDEBAR_COUNTS_ATTR = 'data-as-sidebar-counts';

export function normalizeSidebarIndicatorPosition(value: unknown): SidebarIndicatorPosition {
  if (value === 'right' || value === 'left') {
    return value;
  }
  return 'left';
}

export function applySidebarIndicatorPosition(
  root: Element,
  position: SidebarIndicatorPosition,
): SidebarIndicatorPosition {
  const normalized = normalizeSidebarIndicatorPosition(position);
  root.setAttribute(SIDEBAR_INDICATOR_ATTR, normalized);
  return normalized;
}

export function applySidebarCountsVisibility(
  root: Element,
  showCounts: boolean,
): 'show' | 'hide' {
  const value = showCounts ? 'show' : 'hide';
  root.setAttribute(SIDEBAR_COUNTS_ATTR, value);
  return value;
}
