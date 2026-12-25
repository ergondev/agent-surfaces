import { isSafeSurfaceUrl } from '../core/index.js';

export const TRIAGE_LIST_SCHEMA_ID = 'agent-surfaces.triage-list.v1' as const;

export const TRIAGE_STATUSES = [
  'auto_fixed',
  'fixed',
  'needs_decision',
  'open',
  'in_progress',
  'parked',
  'deferred',
] as const;

export type TriageStatusV1 = (typeof TRIAGE_STATUSES)[number];

export const TRIAGE_SEVERITIES = [
  'critical',
  'high',
  'medium',
  'low',
  'info',
] as const;

export type TriageSeverityV1 = (typeof TRIAGE_SEVERITIES)[number];

export const TRIAGE_KNOWN_CATEGORIES = [
  'bug',
  'qa',
  'investigation',
  'security',
  'ui',
] as const;

export type TriageCategoryV1 =
  | (typeof TRIAGE_KNOWN_CATEGORIES)[number]
  | (string & {});

export const TRIAGE_DISCUSS_MODES = ['draft', 'send'] as const;

export type TriageDiscussModeV1 = (typeof TRIAGE_DISCUSS_MODES)[number];

export interface TriageEvidenceV1 {
  readonly label: string;
  readonly href?: string;
  readonly path?: string;
  readonly line?: number;
  readonly image_url?: string;
}

export interface TriageExternalRefV1 {
  readonly system: string;
  readonly id: string;
  readonly url?: string;
  readonly project?: string;
}

export interface TriageDiagnosticV1 {
  readonly code: 'UNKNOWN_STATUS';
  readonly itemId: string;
  readonly rawStatus: string;
  readonly message: string;
}

export interface NormalizeTriageItemOptions {
  readonly onDiagnostic?: (diagnostic: TriageDiagnosticV1) => void;
}

export interface TriageItemV1 {
  readonly id: string;
  readonly external_ref?: TriageExternalRefV1;
  readonly issue_id?: string;
  readonly issue_url?: string;
  readonly project?: string;
  readonly group?: string;
  readonly title: string;
  readonly summary?: string;
  readonly severity?: TriageSeverityV1;
  readonly category?: TriageCategoryV1;
  readonly status: TriageStatusV1;
  readonly raw_status?: string;
  readonly evidence?: readonly TriageEvidenceV1[];
  readonly thread_link?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface TriageActionNowV1 {
  readonly type: 'action_now';
  readonly item_ids: string[];
  readonly items: TriageItemV1[];
  readonly note?: string;
}

export interface TriageSetStatusActionV1 {
  readonly type: 'set_status';
  readonly item_id: string;
  readonly status: TriageStatusV1;
  readonly note?: string;
}

export interface TriageDiscussActionV1 {
  readonly type: 'discuss';
  readonly item_id: string;
  readonly item: TriageItemV1;
  readonly mode: TriageDiscussModeV1;
}

export type TriageActionV1 =
  | TriageActionNowV1
  | TriageSetStatusActionV1
  | TriageDiscussActionV1;

export interface TriageListStateV1 {
  readonly selectedIds: string[];
  readonly statusOverrides: Record<string, TriageStatusV1>;
  readonly overrideBases?: Record<string, string>;
  readonly collapsedGroups?: string[];
}

export interface TriageListDocumentV1 {
  readonly schema?: typeof TRIAGE_LIST_SCHEMA_ID;
  readonly surfaceId?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly items: readonly TriageItemV1[];
  readonly state?: Partial<TriageListStateV1>;
  readonly meta?: Readonly<Record<string, unknown>>;
}

const TRIAGE_STATUS_SET = new Set<string>(TRIAGE_STATUSES);
const TRIAGE_SEVERITY_SET = new Set<string>(TRIAGE_SEVERITIES);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isTriageStatus(value: unknown): value is TriageStatusV1 {
  return typeof value === 'string' && TRIAGE_STATUS_SET.has(value);
}

export function isTriageSeverity(value: unknown): value is TriageSeverityV1 {
  return typeof value === 'string' && TRIAGE_SEVERITY_SET.has(value);
}

function sanitizeOptionalUrl(url: string | undefined): string | undefined {
  if (typeof url !== 'string') {
    return undefined;
  }
  const trimmed = url.trim();
  if (!trimmed || !isSafeSurfaceUrl(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function sanitizeMetaValue(
  value: unknown,
  seen: WeakMap<object, unknown>,
): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const cleanArray: unknown[] = [];
    seen.set(value, cleanArray);
    for (const entry of value) {
      cleanArray.push(sanitizeMetaValue(entry, seen));
    }
    return cleanArray;
  }
  const cleanObject: Record<string, unknown> = {};
  seen.set(value, cleanObject);
  for (const [key, entry] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) {
      continue;
    }
    cleanObject[key] = sanitizeMetaValue(entry, seen);
  }
  return cleanObject;
}

function sanitizeMeta(
  meta: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined {
  if (!meta || typeof meta !== 'object') {
    return undefined;
  }
  return sanitizeMetaValue(meta, new WeakMap()) as Record<string, unknown>;
}

function normalizeEvidence(
  evidence: readonly TriageEvidenceV1[] | undefined,
): TriageEvidenceV1[] | undefined {
  if (!evidence) {
    return undefined;
  }

  return evidence.map((entry) => {
    const normalized: {
      label: string;
      href?: string;
      path?: string;
      line?: number;
      image_url?: string;
    } = {
      label: entry.label,
    };

    const safeHref = sanitizeOptionalUrl(entry.href);
    if (safeHref !== undefined) {
      normalized.href = safeHref;
    }

    if (entry.path !== undefined) {
      normalized.path = entry.path;
    }

    if (typeof entry.line === 'number' && Number.isFinite(entry.line)) {
      normalized.line = entry.line;
    }

    const safeImageUrl = sanitizeOptionalUrl(entry.image_url);
    if (safeImageUrl !== undefined) {
      normalized.image_url = safeImageUrl;
    }

    return normalized;
  });
}

function normalizeExternalRef(
  item: TriageItemV1,
): TriageExternalRefV1 | undefined {
  const existing = item.external_ref;
  const flatId = item.issue_id?.trim() || undefined;
  const flatUrl = sanitizeOptionalUrl(item.issue_url);
  const flatProject = item.project?.trim() || undefined;

  if (!existing && !flatId && !flatUrl && !flatProject) {
    return undefined;
  }

  const system = existing?.system?.trim() || 'issue';
  const id = existing?.id?.trim() || flatId || item.id;
  const safeUrl = sanitizeOptionalUrl(existing?.url) ?? flatUrl;
  const project = existing?.project?.trim() || flatProject;

  const ref: {
    system: string;
    id: string;
    url?: string;
    project?: string;
  } = {
    system,
    id,
  };

  if (safeUrl !== undefined) {
    ref.url = safeUrl;
  }

  if (project !== undefined) {
    ref.project = project;
  }

  return ref;
}

/**
 * Normalizes flat boundary aliases (`issue_id`, `issue_url`, `project`) into
 * `external_ref` while preserving existing fields and stripping unsafe URLs.
 */
export function normalizeTriageItem(
  item: TriageItemV1,
  options?: NormalizeTriageItemOptions,
): TriageItemV1 {
  const candidateStatus: unknown = item.status;
  const knownStatus = isTriageStatus(candidateStatus);
  const rawStatus =
    !knownStatus && typeof candidateStatus === 'string' && candidateStatus.trim().length > 0
      ? candidateStatus
      : undefined;

  if (!knownStatus) {
    const diagnosticRawStatus =
      rawStatus ??
      (typeof candidateStatus === 'string' ? candidateStatus : String(candidateStatus));
    options?.onDiagnostic?.({
      code: 'UNKNOWN_STATUS',
      itemId: item.id,
      rawStatus: diagnosticRawStatus,
      message:
        rawStatus !== undefined
          ? `Unknown triage status "${rawStatus}" for item "${item.id}"`
          : `Invalid or blank triage status (${diagnosticRawStatus}) for item "${item.id}"; falling back to "open"`,
    });
  }

  const normalized: {
    id: string;
    external_ref?: TriageExternalRefV1;
    issue_id?: string;
    issue_url?: string;
    project?: string;
    group?: string;
    title: string;
    summary?: string;
    severity?: TriageSeverityV1;
    category?: TriageCategoryV1;
    status: TriageStatusV1;
    raw_status?: string;
    evidence?: TriageEvidenceV1[];
    thread_link?: string;
    meta?: Record<string, unknown>;
  } = {
    id: item.id,
    title: item.title,
    status: knownStatus ? item.status : ((rawStatus ?? 'open') as TriageStatusV1),
  };

  if (rawStatus !== undefined) {
    normalized.raw_status = rawStatus;
  }

  const externalRef = normalizeExternalRef(item);
  if (externalRef !== undefined) {
    normalized.external_ref = externalRef;
  }

  if (item.issue_id !== undefined) {
    normalized.issue_id = item.issue_id;
  }

  const safeIssueUrl = sanitizeOptionalUrl(item.issue_url);
  if (safeIssueUrl !== undefined) {
    normalized.issue_url = safeIssueUrl;
  }

  if (item.project !== undefined) {
    normalized.project = item.project;
  }

  if (item.group !== undefined) {
    normalized.group = item.group;
  }

  if (item.summary !== undefined) {
    normalized.summary = item.summary;
  }

  if (isTriageSeverity(item.severity)) {
    normalized.severity = item.severity;
  }

  if (item.category !== undefined) {
    normalized.category = item.category;
  }

  const normalizedEvidence = normalizeEvidence(item.evidence);
  if (normalizedEvidence !== undefined) {
    normalized.evidence = normalizedEvidence;
  }

  const safeThreadLink = sanitizeOptionalUrl(item.thread_link);
  if (safeThreadLink !== undefined) {
    normalized.thread_link = safeThreadLink;
  }

  const safeMeta = sanitizeMeta(item.meta);
  if (safeMeta !== undefined) {
    normalized.meta = safeMeta;
  }

  return normalized;
}
