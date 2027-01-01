export const SIDEBAR_INDICATOR_POSITIONS = ['left', 'right'] as const;

export type SidebarIndicatorPosition = (typeof SIDEBAR_INDICATOR_POSITIONS)[number];

export const SIDEBAR_INDICATOR_STYLES = ['icons', 'dots'] as const;

export type SidebarIndicatorStyle = (typeof SIDEBAR_INDICATOR_STYLES)[number];

export const SIDEBAR_INDICATOR_STACKS = ['stagger', 'single'] as const;

export type SidebarIndicatorStack = (typeof SIDEBAR_INDICATOR_STACKS)[number];

export const SIDEBAR_INDICATOR_ATTR = 'data-as-sidebar-indicator';
export const SIDEBAR_COUNTS_ATTR = 'data-as-sidebar-counts';
export const SIDEBAR_INDICATOR_STYLE_ATTR = 'data-as-sidebar-indicator-style';
export const SIDEBAR_INDICATOR_STACK_ATTR = 'data-as-sidebar-indicator-stack';

export function normalizeSidebarIndicatorPosition(value: unknown): SidebarIndicatorPosition {
  if (value === 'right' || value === 'left') {
    return value;
  }
  return 'right';
}

export function normalizeSidebarIndicatorStyle(value: unknown): SidebarIndicatorStyle {
  if (value === 'dots' || value === 'icons') {
    return value;
  }
  return 'icons';
}

export function normalizeSidebarIndicatorStack(value: unknown): SidebarIndicatorStack {
  if (value === 'single' || value === 'stagger') {
    return value;
  }
  return 'stagger';
}

export function applySidebarIndicatorPosition(
  root: Element,
  position: SidebarIndicatorPosition,
): SidebarIndicatorPosition {
  const normalized = normalizeSidebarIndicatorPosition(position);
  root.setAttribute(SIDEBAR_INDICATOR_ATTR, normalized);
  return normalized;
}

export function applySidebarIndicatorStyle(
  root: Element,
  style: SidebarIndicatorStyle,
): SidebarIndicatorStyle {
  const normalized = normalizeSidebarIndicatorStyle(style);
  root.setAttribute(SIDEBAR_INDICATOR_STYLE_ATTR, normalized);
  return normalized;
}

export function applySidebarIndicatorStack(
  root: Element,
  stack: SidebarIndicatorStack,
): SidebarIndicatorStack {
  const normalized = normalizeSidebarIndicatorStack(stack);
  root.setAttribute(SIDEBAR_INDICATOR_STACK_ATTR, normalized);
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
