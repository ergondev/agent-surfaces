import { isSafeSurfaceUrl } from '../core/contracts.js';

export const STATUS_VIEW_SCHEMA_ID = 'agent-surfaces.status-view.v1' as const;

export const STATUS_VIEW_TONES = [
  'neutral',
  'info',
  'progress',
  'success',
  'warning',
  'danger',
] as const;

export type StatusViewToneV1 = (typeof STATUS_VIEW_TONES)[number];

export const STATUS_VIEW_CHART_TYPES = [
  'bar',
  'stacked_bar',
  'donut',
  'line',
  'sparkline',
] as const;

export type StatusViewChartTypeV1 = (typeof STATUS_VIEW_CHART_TYPES)[number];

export const STATUS_VIEW_LIMITS = {
  maxSections: 32,
  maxMetrics: 16,
  maxTableColumns: 32,
  maxTableRows: 2000,
  maxTreeDepth: 16,
  maxTreeNodes: 2000,
  maxProgressItems: 500,
  maxProgressParts: 16,
  maxChartSeries: 16,
  maxChartPoints: 256,
  maxBadgesPerNode: 16,
  maxQueryListItems: 256,
} as const;

export interface StatusViewQueryV1 {
  readonly projects?: readonly string[];
  readonly issue_ids?: readonly string[];
  readonly labels?: readonly string[];
  readonly statuses?: readonly string[];
  readonly text?: string;
  readonly include_children?: boolean;
  readonly generated_at?: string;
  readonly truncated?: boolean;
  readonly total_matching?: number;
}

export interface StatusViewMetricV1 {
  readonly id: string;
  readonly label: string;
  readonly value: string | number;
  readonly unit?: string;
  readonly tone?: StatusViewToneV1;
  readonly delta?: string;
}

export interface StatusViewBadgeV1 {
  readonly label: string;
  readonly tone?: StatusViewToneV1;
}

export interface StatusViewStatusV1 {
  readonly value: string;
  readonly label?: string;
  readonly tone?: StatusViewToneV1;
}

export interface StatusViewProgressPartV1 {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly tone?: StatusViewToneV1;
}

export interface StatusViewProgressV1 {
  readonly done: number;
  readonly total: number;
  readonly failed?: number;
  readonly unit?: string;
  readonly parts?: readonly StatusViewProgressPartV1[];
}

export type StatusViewCellValueV1 =
  | string
  | number
  | boolean
  | null
  | { readonly kind: 'badge'; readonly label: string; readonly tone?: StatusViewToneV1 }
  | { readonly kind: 'status'; readonly value: string; readonly label?: string; readonly tone?: StatusViewToneV1 }
  | { readonly kind: 'progress'; readonly progress: StatusViewProgressV1 }
  | { readonly kind: 'link'; readonly label: string; readonly href: string }
  | { readonly kind: 'time'; readonly at: string; readonly label?: string };

export interface StatusViewTableColumnV1 {
  readonly id: string;
  readonly label: string;
  readonly align?: 'start' | 'end';
  readonly sortable?: boolean;
}

export interface StatusViewTableRowV1 {
  readonly id: string;
  readonly href?: string;
  readonly thread_link?: string;
  readonly action_ref?: string;
  readonly icon_url?: string;
  readonly tone?: StatusViewToneV1;
  readonly cells: Readonly<Record<string, StatusViewCellValueV1>>;
}

export interface StatusViewTableSectionV1 {
  readonly kind: 'table';
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly columns: readonly StatusViewTableColumnV1[];
  readonly rows: readonly StatusViewTableRowV1[];
  readonly sort?: { readonly column: string; readonly direction: 'asc' | 'desc' };
  readonly empty_label?: string;
}

export interface StatusViewTreeNodeV1 {
  readonly id: string;
  readonly label: string;
  readonly ref?: string;
  readonly subtitle?: string;
  readonly href?: string;
  readonly thread_link?: string;
  readonly action_ref?: string;
  readonly icon_url?: string;
  readonly status?: StatusViewStatusV1;
  readonly priority?: string | number;
  readonly badges?: readonly StatusViewBadgeV1[];
  readonly progress?: StatusViewProgressV1;
  readonly meta?: string;
  readonly expanded?: boolean;
  readonly children?: readonly StatusViewTreeNodeV1[];
}

export interface StatusViewTreeSectionV1 {
  readonly kind: 'tree';
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly nodes: readonly StatusViewTreeNodeV1[];
  readonly empty_label?: string;
}

export interface StatusViewProgressItemV1 {
  readonly id: string;
  readonly label: string;
  readonly subtitle?: string;
  readonly href?: string;
  readonly action_ref?: string;
  readonly tone?: StatusViewToneV1;
  readonly progress: StatusViewProgressV1;
}

export interface StatusViewProgressSectionV1 {
  readonly kind: 'progress';
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly items: readonly StatusViewProgressItemV1[];
  readonly empty_label?: string;
}

export interface StatusViewChartPointV1 {
  readonly id?: string;
  readonly label: string;
  readonly value: number;
  readonly tone?: StatusViewToneV1;
  readonly href?: string;
}

export interface StatusViewChartSeriesV1 {
  readonly id: string;
  readonly label: string;
  readonly tone?: StatusViewToneV1;
  readonly points: readonly StatusViewChartPointV1[];
}

export interface StatusViewChartSectionV1 {
  readonly kind: 'chart';
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly chart_type: StatusViewChartTypeV1;
  readonly unit?: string;
  readonly series: readonly StatusViewChartSeriesV1[];
  readonly empty_label?: string;
}

export type StatusViewSectionV1 =
  | StatusViewTableSectionV1
  | StatusViewTreeSectionV1
  | StatusViewProgressSectionV1
  | StatusViewChartSectionV1;

export interface StatusViewSpecV1 {
  readonly schema: typeof STATUS_VIEW_SCHEMA_ID;
  readonly surface_id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly summary?: string;
  readonly query?: StatusViewQueryV1;
  readonly metrics?: readonly StatusViewMetricV1[];
  readonly sections: readonly StatusViewSectionV1[];
}

export interface StatusViewValidationErrorV1 {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type StatusViewValidationResultV1 =
  | { readonly ok: true; readonly value: StatusViewSpecV1 }
  | { readonly ok: false; readonly errors: readonly StatusViewValidationErrorV1[] };

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TONE_SET = new Set<string>(STATUS_VIEW_TONES);
const CHART_TYPE_SET = new Set<string>(STATUS_VIEW_CHART_TYPES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TRIM_WS_RE = /^[\s\u0085\uFEFF]+|[\s\u0085\uFEFF]+$/g;

function trimParityWhitespace(value: string): string {
  return value.replace(TRIM_WS_RE, '');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && trimParityWhitespace(value).length > 0;
}

function isSafeKey(value: string): boolean {
  return !UNSAFE_KEYS.has(value);
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isFiniteNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Validates that a URL is strictly `http:` or `https:` using the shared TS/Rust
 * parity URL rules (no control chars, backslashes, non-ASCII edge/authority whitespace).
 */
export function isSafeStatusViewHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string') {
    return false;
  }
  if (!isSafeSurfaceUrl(url)) {
    return false;
  }
  const lower = url.trimStart().toLowerCase();
  return lower.startsWith('http://') || lower.startsWith('https://');
}

function pushError(
  errors: StatusViewValidationErrorV1[],
  path: string,
  code: string,
  message: string,
): void {
  errors.push({ path, code, message });
}

function validateTone(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (value !== undefined && (typeof value !== 'string' || !TONE_SET.has(value))) {
    pushError(errors, path, 'invalid_tone', `Invalid tone "${String(value)}"`);
  }
}

function validateOptionalHttpUrl(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (value !== undefined && !isSafeStatusViewHttpUrl(value)) {
    pushError(errors, path, 'invalid_url', 'URL must be a valid http: or https: URL');
  }
}

function validateOptionalString(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (value !== undefined && typeof value !== 'string') {
    pushError(errors, path, 'invalid_type', 'Expected a string');
  }
}

function validateId(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (!isNonEmptyString(value)) {
    pushError(errors, path, 'invalid_id', 'Expected a non-empty string id');
    return;
  }
  if (!isSafeKey(trimParityWhitespace(value))) {
    pushError(errors, path, 'unsafe_key', `Unsafe key "${value}" is not allowed`);
  }
}

function validateProgress(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (!isRecord(value)) {
    pushError(errors, path, 'invalid_type', 'Expected a progress object');
    return;
  }
  if (!isFiniteNonNegativeNumber(value['done'])) {
    pushError(errors, `${path}.done`, 'invalid_number', 'Expected a finite non-negative number');
  }
  if (!isFiniteNonNegativeNumber(value['total'])) {
    pushError(errors, `${path}.total`, 'invalid_number', 'Expected a finite non-negative number');
  }
  if (value['failed'] !== undefined && !isFiniteNonNegativeNumber(value['failed'])) {
    pushError(errors, `${path}.failed`, 'invalid_number', 'Expected a finite non-negative number');
  }
  validateOptionalString(value['unit'], `${path}.unit`, errors);
  if (value['parts'] !== undefined) {
    if (!Array.isArray(value['parts'])) {
      pushError(errors, `${path}.parts`, 'invalid_type', 'Expected an array of progress parts');
    } else {
      if (value['parts'].length > STATUS_VIEW_LIMITS.maxProgressParts) {
        pushError(
          errors,
          `${path}.parts`,
          'limit_exceeded',
          `Progress parts exceed limit of ${STATUS_VIEW_LIMITS.maxProgressParts}`,
        );
      }
      value['parts'].forEach((part, idx) => {
        const pPath = `${path}.parts[${idx}]`;
        if (!isRecord(part)) {
          pushError(errors, pPath, 'invalid_type', 'Expected a progress part object');
          return;
        }
        validateId(part['id'], `${pPath}.id`, errors);
        if (!isNonEmptyString(part['label'])) {
          pushError(errors, `${pPath}.label`, 'invalid_string', 'Expected a non-empty label');
        }
        if (!isFiniteNonNegativeNumber(part['value'])) {
          pushError(errors, `${pPath}.value`, 'invalid_number', 'Expected a finite non-negative number');
        }
        validateTone(part['tone'], `${pPath}.tone`, errors);
      });
    }
  }
}

function validateBadge(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (!isRecord(value)) {
    pushError(errors, path, 'invalid_type', 'Expected a badge object');
    return;
  }
  if (!isNonEmptyString(value['label'])) {
    pushError(errors, `${path}.label`, 'invalid_string', 'Expected a non-empty badge label');
  }
  validateTone(value['tone'], `${path}.tone`, errors);
}

function validateStatus(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (!isRecord(value)) {
    pushError(errors, path, 'invalid_type', 'Expected a status object');
    return;
  }
  if (!isNonEmptyString(value['value'])) {
    pushError(errors, `${path}.value`, 'invalid_string', 'Expected a non-empty status value');
  }
  validateOptionalString(value['label'], `${path}.label`, errors);
  validateTone(value['tone'], `${path}.tone`, errors);
}

function validateCellValue(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      pushError(errors, path, 'invalid_number', 'Expected a finite number');
    }
    return;
  }
  if (!isRecord(value)) {
    pushError(errors, path, 'invalid_cell', 'Unsupported cell value type');
    return;
  }
  const kind = value['kind'];
  switch (kind) {
    case 'badge':
      if (!isNonEmptyString(value['label'])) {
        pushError(errors, `${path}.label`, 'invalid_string', 'Expected a non-empty badge label');
      }
      validateTone(value['tone'], `${path}.tone`, errors);
      return;
    case 'status':
      if (!isNonEmptyString(value['value'])) {
        pushError(errors, `${path}.value`, 'invalid_string', 'Expected a non-empty status value');
      }
      validateOptionalString(value['label'], `${path}.label`, errors);
      validateTone(value['tone'], `${path}.tone`, errors);
      return;
    case 'progress':
      validateProgress(value['progress'], `${path}.progress`, errors);
      return;
    case 'link':
      if (!isNonEmptyString(value['label'])) {
        pushError(errors, `${path}.label`, 'invalid_string', 'Expected a non-empty link label');
      }
      if (!isSafeStatusViewHttpUrl(value['href'])) {
        pushError(errors, `${path}.href`, 'invalid_url', 'Link href must be a valid http: or https: URL');
      }
      return;
    case 'time':
      if (!isNonEmptyString(value['at'])) {
        pushError(errors, `${path}.at`, 'invalid_string', 'Expected a non-empty ISO timestamp');
      }
      validateOptionalString(value['label'], `${path}.label`, errors);
      return;
    default:
      pushError(errors, `${path}.kind`, 'invalid_cell_kind', `Unsupported cell kind "${String(kind)}"`);
  }
}

function validateQuery(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (!isRecord(value)) {
    pushError(errors, path, 'invalid_type', 'Expected a query object');
    return;
  }
  for (const field of ['projects', 'issue_ids', 'labels', 'statuses'] as const) {
    const list = value[field];
    if (list !== undefined) {
      if (!Array.isArray(list)) {
        pushError(errors, `${path}.${field}`, 'invalid_type', `Expected an array for ${field}`);
      } else {
        if (list.length > STATUS_VIEW_LIMITS.maxQueryListItems) {
          pushError(
            errors,
            `${path}.${field}`,
            'limit_exceeded',
            `${field} exceeds limit of ${STATUS_VIEW_LIMITS.maxQueryListItems}`,
          );
        }
        list.forEach((entry, idx) => {
          if (!isNonEmptyString(entry)) {
            pushError(errors, `${path}.${field}[${idx}]`, 'invalid_string', 'Expected a non-empty string');
          }
        });
      }
    }
  }
  validateOptionalString(value['text'], `${path}.text`, errors);
  validateOptionalString(value['generated_at'], `${path}.generated_at`, errors);
  if (value['include_children'] !== undefined && typeof value['include_children'] !== 'boolean') {
    pushError(errors, `${path}.include_children`, 'invalid_type', 'Expected a boolean');
  }
  if (value['truncated'] !== undefined && typeof value['truncated'] !== 'boolean') {
    pushError(errors, `${path}.truncated`, 'invalid_type', 'Expected a boolean');
  }
  if (value['total_matching'] !== undefined && !isFiniteNonNegativeInt(value['total_matching'])) {
    pushError(
      errors,
      `${path}.total_matching`,
      'invalid_number',
      'Expected a finite non-negative integer',
    );
  }
}

function validateMetric(
  value: unknown,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  if (!isRecord(value)) {
    pushError(errors, path, 'invalid_type', 'Expected a metric object');
    return;
  }
  validateId(value['id'], `${path}.id`, errors);
  if (!isNonEmptyString(value['label'])) {
    pushError(errors, `${path}.label`, 'invalid_string', 'Expected a non-empty metric label');
  }
  const metricValue = value['value'];
  if (typeof metricValue === 'number') {
    if (!Number.isFinite(metricValue)) {
      pushError(errors, `${path}.value`, 'invalid_number', 'Expected a finite number');
    }
  } else if (typeof metricValue !== 'string') {
    pushError(errors, `${path}.value`, 'invalid_type', 'Expected a string or finite number');
  }
  validateOptionalString(value['unit'], `${path}.unit`, errors);
  validateTone(value['tone'], `${path}.tone`, errors);
  validateOptionalString(value['delta'], `${path}.delta`, errors);
}

function validateTableSection(
  section: Record<string, unknown>,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  const columns = section['columns'];
  if (!Array.isArray(columns)) {
    pushError(errors, `${path}.columns`, 'invalid_type', 'Expected an array of columns');
  } else {
    if (columns.length > STATUS_VIEW_LIMITS.maxTableColumns) {
      pushError(
        errors,
        `${path}.columns`,
        'limit_exceeded',
        `Table columns exceed limit of ${STATUS_VIEW_LIMITS.maxTableColumns}`,
      );
    }
    columns.forEach((col, idx) => {
      const cPath = `${path}.columns[${idx}]`;
      if (!isRecord(col)) {
        pushError(errors, cPath, 'invalid_type', 'Expected a column object');
        return;
      }
      validateId(col['id'], `${cPath}.id`, errors);
      if (!isNonEmptyString(col['label'])) {
        pushError(errors, `${cPath}.label`, 'invalid_string', 'Expected a non-empty column label');
      }
      if (col['align'] !== undefined && col['align'] !== 'start' && col['align'] !== 'end') {
        pushError(errors, `${cPath}.align`, 'invalid_align', 'Column align must be "start" or "end"');
      }
      if (col['sortable'] !== undefined && typeof col['sortable'] !== 'boolean') {
        pushError(errors, `${cPath}.sortable`, 'invalid_type', 'Expected a boolean');
      }
    });
  }

  const rows = section['rows'];
  if (!Array.isArray(rows)) {
    pushError(errors, `${path}.rows`, 'invalid_type', 'Expected an array of rows');
  } else {
    if (rows.length > STATUS_VIEW_LIMITS.maxTableRows) {
      pushError(
        errors,
        `${path}.rows`,
        'limit_exceeded',
        `Table rows exceed limit of ${STATUS_VIEW_LIMITS.maxTableRows}`,
      );
    }
    rows.forEach((row, idx) => {
      const rPath = `${path}.rows[${idx}]`;
      if (!isRecord(row)) {
        pushError(errors, rPath, 'invalid_type', 'Expected a row object');
        return;
      }
      validateId(row['id'], `${rPath}.id`, errors);
      validateOptionalHttpUrl(row['href'], `${rPath}.href`, errors);
      validateOptionalString(row['thread_link'], `${rPath}.thread_link`, errors);
      validateOptionalString(row['action_ref'], `${rPath}.action_ref`, errors);
      validateOptionalHttpUrl(row['icon_url'], `${rPath}.icon_url`, errors);
      validateTone(row['tone'], `${rPath}.tone`, errors);
      const cells = row['cells'];
      if (!isRecord(cells)) {
        pushError(errors, `${rPath}.cells`, 'invalid_type', 'Expected a cells record');
      } else {
        for (const [key, cellVal] of Object.entries(cells)) {
          if (!isSafeKey(key)) {
            pushError(errors, `${rPath}.cells.${key}`, 'unsafe_key', `Unsafe cell key "${key}"`);
            continue;
          }
          validateCellValue(cellVal, `${rPath}.cells.${key}`, errors);
        }
      }
    });
  }

  const sort = section['sort'];
  if (sort !== undefined) {
    if (!isRecord(sort)) {
      pushError(errors, `${path}.sort`, 'invalid_type', 'Expected a sort object');
    } else {
      validateId(sort['column'], `${path}.sort.column`, errors);
      if (sort['direction'] !== 'asc' && sort['direction'] !== 'desc') {
        pushError(errors, `${path}.sort.direction`, 'invalid_direction', 'Sort direction must be "asc" or "desc"');
      }
    }
  }
  validateOptionalString(section['empty_label'], `${path}.empty_label`, errors);
}

function validateTreeNodes(
  nodes: unknown,
  path: string,
  depth: number,
  counter: { count: number },
  errors: StatusViewValidationErrorV1[],
): void {
  if (!Array.isArray(nodes)) {
    pushError(errors, path, 'invalid_type', 'Expected an array of tree nodes');
    return;
  }
  if (depth > STATUS_VIEW_LIMITS.maxTreeDepth) {
    pushError(
      errors,
      path,
      'limit_exceeded',
      `Tree depth exceeds limit of ${STATUS_VIEW_LIMITS.maxTreeDepth}`,
    );
    return;
  }
  for (let i = 0; i < nodes.length; i += 1) {
    counter.count += 1;
    if (counter.count > STATUS_VIEW_LIMITS.maxTreeNodes) {
      pushError(
        errors,
        `${path}[${i}]`,
        'limit_exceeded',
        `Tree nodes exceed limit of ${STATUS_VIEW_LIMITS.maxTreeNodes}`,
      );
      return;
    }
    const nPath = `${path}[${i}]`;
    const node = nodes[i];
    if (!isRecord(node)) {
      pushError(errors, nPath, 'invalid_type', 'Expected a tree node object');
      continue;
    }
    validateId(node['id'], `${nPath}.id`, errors);
    if (!isNonEmptyString(node['label'])) {
      pushError(errors, `${nPath}.label`, 'invalid_string', 'Expected a non-empty node label');
    }
    validateOptionalString(node['ref'], `${nPath}.ref`, errors);
    validateOptionalString(node['subtitle'], `${nPath}.subtitle`, errors);
    validateOptionalHttpUrl(node['href'], `${nPath}.href`, errors);
    validateOptionalString(node['thread_link'], `${nPath}.thread_link`, errors);
    validateOptionalString(node['action_ref'], `${nPath}.action_ref`, errors);
    validateOptionalHttpUrl(node['icon_url'], `${nPath}.icon_url`, errors);
    if (node['status'] !== undefined) {
      validateStatus(node['status'], `${nPath}.status`, errors);
    }
    const priority = node['priority'];
    if (priority !== undefined) {
      if (typeof priority === 'number') {
        if (!Number.isFinite(priority)) {
          pushError(errors, `${nPath}.priority`, 'invalid_number', 'Expected a finite number');
        }
      } else if (typeof priority !== 'string') {
        pushError(errors, `${nPath}.priority`, 'invalid_type', 'Expected a string or number');
      }
    }
    if (node['badges'] !== undefined) {
      if (!Array.isArray(node['badges'])) {
        pushError(errors, `${nPath}.badges`, 'invalid_type', 'Expected an array of badges');
      } else {
        if (node['badges'].length > STATUS_VIEW_LIMITS.maxBadgesPerNode) {
          pushError(
            errors,
            `${nPath}.badges`,
            'limit_exceeded',
            `Node badges exceed limit of ${STATUS_VIEW_LIMITS.maxBadgesPerNode}`,
          );
        }
        node['badges'].forEach((badge, bIdx) => {
          validateBadge(badge, `${nPath}.badges[${bIdx}]`, errors);
        });
      }
    }
    if (node['progress'] !== undefined) {
      validateProgress(node['progress'], `${nPath}.progress`, errors);
    }
    validateOptionalString(node['meta'], `${nPath}.meta`, errors);
    if (node['expanded'] !== undefined && typeof node['expanded'] !== 'boolean') {
      pushError(errors, `${nPath}.expanded`, 'invalid_type', 'Expected a boolean');
    }
    if (node['children'] !== undefined) {
      validateTreeNodes(node['children'], `${nPath}.children`, depth + 1, counter, errors);
    }
  }
}

function validateProgressSection(
  section: Record<string, unknown>,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  const items = section['items'];
  if (!Array.isArray(items)) {
    pushError(errors, `${path}.items`, 'invalid_type', 'Expected an array of progress items');
  } else {
    if (items.length > STATUS_VIEW_LIMITS.maxProgressItems) {
      pushError(
        errors,
        `${path}.items`,
        'limit_exceeded',
        `Progress items exceed limit of ${STATUS_VIEW_LIMITS.maxProgressItems}`,
      );
    }
    items.forEach((item, idx) => {
      const iPath = `${path}.items[${idx}]`;
      if (!isRecord(item)) {
        pushError(errors, iPath, 'invalid_type', 'Expected a progress item object');
        return;
      }
      validateId(item['id'], `${iPath}.id`, errors);
      if (!isNonEmptyString(item['label'])) {
        pushError(errors, `${iPath}.label`, 'invalid_string', 'Expected a non-empty label');
      }
      validateOptionalString(item['subtitle'], `${iPath}.subtitle`, errors);
      validateOptionalHttpUrl(item['href'], `${iPath}.href`, errors);
      validateOptionalString(item['action_ref'], `${iPath}.action_ref`, errors);
      validateTone(item['tone'], `${iPath}.tone`, errors);
      validateProgress(item['progress'], `${iPath}.progress`, errors);
    });
  }
  validateOptionalString(section['empty_label'], `${path}.empty_label`, errors);
}

function validateChartSection(
  section: Record<string, unknown>,
  path: string,
  errors: StatusViewValidationErrorV1[],
): void {
  const chartType = section['chart_type'];
  if (typeof chartType !== 'string' || !CHART_TYPE_SET.has(chartType)) {
    pushError(errors, `${path}.chart_type`, 'invalid_chart_type', `Invalid chart_type "${String(chartType)}"`);
  }
  validateOptionalString(section['unit'], `${path}.unit`, errors);
  const series = section['series'];
  if (!Array.isArray(series)) {
    pushError(errors, `${path}.series`, 'invalid_type', 'Expected an array of chart series');
  } else {
    if (series.length > STATUS_VIEW_LIMITS.maxChartSeries) {
      pushError(
        errors,
        `${path}.series`,
        'limit_exceeded',
        `Chart series exceed limit of ${STATUS_VIEW_LIMITS.maxChartSeries}`,
      );
    }
    series.forEach((s, sIdx) => {
      const sPath = `${path}.series[${sIdx}]`;
      if (!isRecord(s)) {
        pushError(errors, sPath, 'invalid_type', 'Expected a series object');
        return;
      }
      validateId(s['id'], `${sPath}.id`, errors);
      if (!isNonEmptyString(s['label'])) {
        pushError(errors, `${sPath}.label`, 'invalid_string', 'Expected a non-empty series label');
      }
      validateTone(s['tone'], `${sPath}.tone`, errors);
      const points = s['points'];
      if (!Array.isArray(points)) {
        pushError(errors, `${sPath}.points`, 'invalid_type', 'Expected an array of chart points');
      } else {
        if (points.length > STATUS_VIEW_LIMITS.maxChartPoints) {
          pushError(
            errors,
            `${sPath}.points`,
            'limit_exceeded',
            `Chart points exceed limit of ${STATUS_VIEW_LIMITS.maxChartPoints}`,
          );
        }
        points.forEach((pt, pIdx) => {
          const pPath = `${sPath}.points[${pIdx}]`;
          if (!isRecord(pt)) {
            pushError(errors, pPath, 'invalid_type', 'Expected a chart point object');
            return;
          }
          if (pt['id'] !== undefined) {
            validateId(pt['id'], `${pPath}.id`, errors);
          }
          if (!isNonEmptyString(pt['label'])) {
            pushError(errors, `${pPath}.label`, 'invalid_string', 'Expected a non-empty point label');
          }
          if (!isFiniteNonNegativeNumber(pt['value'])) {
            pushError(errors, `${pPath}.value`, 'invalid_number', 'Expected a finite non-negative number');
          }
          validateTone(pt['tone'], `${pPath}.tone`, errors);
          validateOptionalHttpUrl(pt['href'], `${pPath}.href`, errors);
        });
      }
    });
  }
  validateOptionalString(section['empty_label'], `${path}.empty_label`, errors);
}

export function validateStatusViewSpecV1(input: unknown): StatusViewValidationResultV1 {
  const errors: StatusViewValidationErrorV1[] = [];
  if (!isRecord(input)) {
    pushError(errors, '$', 'invalid_type', 'StatusViewSpecV1 must be an object');
    return { ok: false, errors };
  }

  if (input['schema'] !== STATUS_VIEW_SCHEMA_ID) {
    pushError(
      errors,
      '$.schema',
      'invalid_schema',
      `Expected schema "${STATUS_VIEW_SCHEMA_ID}"`,
    );
  }
  validateId(input['surface_id'], '$.surface_id', errors);
  if (!isNonEmptyString(input['title'])) {
    pushError(errors, '$.title', 'invalid_string', 'Expected a non-empty title');
  }
  validateOptionalString(input['subtitle'], '$.subtitle', errors);
  validateOptionalString(input['summary'], '$.summary', errors);

  if (input['query'] !== undefined) {
    validateQuery(input['query'], '$.query', errors);
  }

  if (input['metrics'] !== undefined) {
    if (!Array.isArray(input['metrics'])) {
      pushError(errors, '$.metrics', 'invalid_type', 'Expected an array of metrics');
    } else {
      if (input['metrics'].length > STATUS_VIEW_LIMITS.maxMetrics) {
        pushError(
          errors,
          '$.metrics',
          'limit_exceeded',
          `Metrics exceed limit of ${STATUS_VIEW_LIMITS.maxMetrics}`,
        );
      }
      input['metrics'].forEach((metric, idx) => {
        validateMetric(metric, `$.metrics[${idx}]`, errors);
      });
    }
  }

  const sections = input['sections'];
  if (!Array.isArray(sections)) {
    pushError(errors, '$.sections', 'invalid_type', 'Expected an array of sections');
  } else {
    if (sections.length > STATUS_VIEW_LIMITS.maxSections) {
      pushError(
        errors,
        '$.sections',
        'limit_exceeded',
        `Sections exceed limit of ${STATUS_VIEW_LIMITS.maxSections}`,
      );
    }
    sections.forEach((section, idx) => {
      const sPath = `$.sections[${idx}]`;
      if (!isRecord(section)) {
        pushError(errors, sPath, 'invalid_type', 'Expected a section object');
        return;
      }
      validateId(section['id'], `${sPath}.id`, errors);
      validateOptionalString(section['title'], `${sPath}.title`, errors);
      validateOptionalString(section['description'], `${sPath}.description`, errors);
      switch (section['kind']) {
        case 'table':
          validateTableSection(section, sPath, errors);
          break;
        case 'tree':
          validateTreeNodes(section['nodes'], `${sPath}.nodes`, 1, { count: 0 }, errors);
          validateOptionalString(section['empty_label'], `${sPath}.empty_label`, errors);
          break;
        case 'progress':
          validateProgressSection(section, sPath, errors);
          break;
        case 'chart':
          validateChartSection(section, sPath, errors);
          break;
        default:
          pushError(
            errors,
            `${sPath}.kind`,
            'invalid_section_kind',
            `Unsupported section kind "${String(section['kind'])}"`,
          );
      }
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: input as unknown as StatusViewSpecV1 };
}

export function isStatusViewSpecV1(input: unknown): input is StatusViewSpecV1 {
  return validateStatusViewSpecV1(input).ok;
}

function matchesOuterSurfaceId(outerId: unknown, innerId: string): boolean {
  if (outerId === undefined) {
    return true;
  }
  if (typeof outerId !== 'string') {
    return false;
  }
  return trimParityWhitespace(outerId) === trimParityWhitespace(innerId);
}

function matchesEnvelopeSurfaceIds(
  envelope: Record<string, unknown>,
  innerId: string,
): boolean {
  return (
    matchesOuterSurfaceId(envelope['surface_id'], innerId) &&
    matchesOuterSurfaceId(envelope['surfaceId'], innerId)
  );
}

/**
 * Deterministic extractor for MCP tool outputs, A2UI message arrays, AG-UI events,
 * or direct `StatusViewSpecV1` objects. Performs zero heuristic sniffing: only accepts
 * payloads that explicitly declare `schema === "agent-surfaces.status-view.v1"`,
 * pass full `validateStatusViewSpecV1` validation, and have consistent envelope IDs.
 */
export function extractStatusViewSpecV1(input: unknown): StatusViewSpecV1 | null {
  if (input === null || input === undefined) {
    return null;
  }

  // 1. Direct StatusViewSpecV1 or dual-content envelope `{ schema, surface_id?, spec, a2ui?, agui?, fallback? }`
  if (isRecord(input) && input['schema'] === STATUS_VIEW_SCHEMA_ID) {
    if (isRecord(input['spec'])) {
      const res = validateStatusViewSpecV1(input['spec']);
      if (!res.ok) {
        return null;
      }
      if (!matchesEnvelopeSurfaceIds(input, res.value.surface_id)) {
        return null;
      }
      return res.value;
    }
    const res = validateStatusViewSpecV1(input);
    if (!res.ok || !matchesEnvelopeSurfaceIds(input, res.value.surface_id)) {
      return null;
    }
    return res.value;
  }

  // 2. MCP structuredContent wrapper or content[].text JSON mirror (strictly type === 'text')
  if (isRecord(input)) {
    if (input['structuredContent'] !== undefined) {
      const fromStructured = extractStatusViewSpecV1(input['structuredContent']);
      if (fromStructured) {
        return fromStructured;
      }
    }
    if (Array.isArray(input['content'])) {
      for (const block of input['content']) {
        if (
          isRecord(block) &&
          block['type'] === 'text' &&
          typeof block['text'] === 'string'
        ) {
          const trimmed = block['text'].trim();
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
              const parsed: unknown = JSON.parse(trimmed);
              const fromText = extractStatusViewSpecV1(parsed);
              if (fromText) {
                return fromText;
              }
            } catch {
              // ignore non-JSON text blocks
            }
          }
        }
      }
    }
  }

  // 3. A2UI message array (dataModelUpdate at path '/statusView') or AG-UI event array
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!isRecord(item)) {
        continue;
      }
      const dmu = item['dataModelUpdate'];
      if (isRecord(dmu) && isRecord(dmu['contents'])) {
        const dmuPath = dmu['path'];
        if (dmuPath !== undefined && dmuPath !== '/statusView') {
          continue;
        }
        const contents = dmu['contents'];
        if (contents['schema'] === STATUS_VIEW_SCHEMA_ID) {
          const candidate = isRecord(contents['spec']) ? contents['spec'] : contents;
          const res = validateStatusViewSpecV1(candidate);
          if (
            res.ok &&
            matchesEnvelopeSurfaceIds(dmu, res.value.surface_id) &&
            matchesEnvelopeSurfaceIds(contents, res.value.surface_id)
          ) {
            return res.value;
          }
        }
      }
      // Also support AG-UI event arrays
      const fromEvent = extractStatusViewSpecV1(item);
      if (fromEvent) {
        return fromEvent;
      }
    }
    return null;
  }

  if (!isRecord(input)) {
    return null;
  }

  // 4. AG-UI CUSTOM event (`agent-surfaces.render`)
  if (
    input['type'] === 'CUSTOM' &&
    input['name'] === 'agent-surfaces.render' &&
    isRecord(input['value'])
  ) {
    const val = input['value'];
    if (val['schema'] === STATUS_VIEW_SCHEMA_ID) {
      const candidate = isRecord(val['spec']) ? val['spec'] : val;
      const res = validateStatusViewSpecV1(candidate);
      if (
        res.ok &&
        matchesEnvelopeSurfaceIds(val, res.value.surface_id)
      ) {
        return res.value;
      }
      return null;
    }
  }

  // 5. AG-UI STATE_SNAPSHOT (`surfaces[id]`)
  if (
    input['type'] === 'STATE_SNAPSHOT' &&
    isRecord(input['snapshot']) &&
    isRecord(input['snapshot']['surfaces'])
  ) {
    const surfaces = input['snapshot']['surfaces'];
    for (const [surfaceKey, entry] of Object.entries(surfaces)) {
      if (!isRecord(entry) || entry['schema'] !== STATUS_VIEW_SCHEMA_ID) {
        continue;
      }
      const candidate = isRecord(entry['spec']) ? entry['spec'] : entry;
      const res = validateStatusViewSpecV1(candidate);
      if (
        res.ok &&
        matchesOuterSurfaceId(surfaceKey, res.value.surface_id) &&
        matchesEnvelopeSurfaceIds(entry, res.value.surface_id)
      ) {
        return res.value;
      }
    }
  }

  return null;
}
