import {
  isSafeSurfaceUrl,
  resolveSafeImageUrl,
  type SurfaceDispatchErrorV1,
  type SurfaceImagePolicyOptions,
} from '../../core/index.js';
import {
  readChoiceOptionNotes,
  type ChoiceAgentInfoV1,
  type ChoiceArtifactV1,
  type ChoiceOptionV1,
  type ChoiceStateV1,
} from '../../choice/index.js';
import {
  isTriageSeverity,
  isTriageStatus,
  normalizeTriageItem,
  type TriageEvidenceV1,
  type TriageExternalRefV1,
  type TriageItemV1,
  type TriageListStateV1,
  type TriageSeverityV1,
  type TriageStatusV1,
} from '../../triage/index.js';
import {
  AG_UI_JSON_PATCH_OPS,
  type AgUiJsonPatchOp,
  type AgUiJsonPatchOperation,
  type AgUiStateDeltaValidationResult,
} from './types.js';

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PATCH_OP_SET = new Set<string>(AG_UI_JSON_PATCH_OPS);
const MAX_AG_UI_NESTING_DEPTH = 128;
const URL_FIELD_NAMES = new Set([
  'href',
  'url',
  'issue_url',
  'issueUrl',
  'image_url',
  'imageUrl',
  'avatar_url',
  'avatarUrl',
  'thread_link',
  'threadLink',
]);

function isSafeRelativeUrl(url: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(url) || url.includes('\\')) {
    return false;
  }
  if (url.startsWith('//')) {
    return false;
  }
  return url.startsWith('/') || url.startsWith('./') || url.startsWith('../');
}

function isSafeAgUiUrlValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  return isSafeSurfaceUrl(trimmed) || isSafeRelativeUrl(trimmed);
}

export function isAgUiUnsafeKey(key: string): boolean {
  return UNSAFE_OBJECT_KEYS.has(key);
}

export function isAgUiPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasAgUiUnsafeKeysDeep(value: unknown): boolean {
  const seen = new WeakSet<object>();
  const stack: unknown[] = [value];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || typeof current !== 'object') {
      continue;
    }
    if (seen.has(current)) {
      continue;
    }
    seen.add(current);

    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push(item);
      }
      continue;
    }

    for (const key of Object.getOwnPropertyNames(current)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) {
        return true;
      }
      stack.push((current as Record<string, unknown>)[key]);
    }
  }
  return false;
}

export function escapeAgUiJsonPointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function unescapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Validates an RFC 6901 JSON Pointer path and rejects any segment that targets
 * prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 */
export function isSafeAgUiJsonPointer(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0) {
    return false;
  }
  if (!path.startsWith('/')) {
    return false;
  }
  const rawSegments = path.slice(1).split('/');
  for (const rawSegment of rawSegments) {
    const segment = unescapeJsonPointerSegment(rawSegment);
    if (UNSAFE_OBJECT_KEYS.has(segment)) {
      return false;
    }
  }
  return true;
}

type UrlScanResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'UNSAFE_URL'; readonly field: string }
  | { readonly ok: false; readonly reason: 'MAX_DEPTH_EXCEEDED' };

function scanValueUrlsIterative(
  rootValue: unknown,
  rootKey?: string,
): UrlScanResult {
  const seen = new WeakSet<object>();
  const stack: Array<{ value: unknown; key?: string; depth: number }> = [
    rootKey !== undefined
      ? { value: rootValue, key: rootKey, depth: 0 }
      : { value: rootValue, depth: 0 },
  ];

  while (stack.length > 0) {
    const current = stack.pop()!;
    const { value, key, depth } = current;

    if (depth > MAX_AG_UI_NESTING_DEPTH) {
      return { ok: false, reason: 'MAX_DEPTH_EXCEEDED' };
    }

    if (key !== undefined && URL_FIELD_NAMES.has(key)) {
      if (!isSafeAgUiUrlValue(value)) {
        return { ok: false, reason: 'UNSAFE_URL', field: key };
      }
      continue;
    }

    if (value === null || typeof value !== 'object') {
      continue;
    }
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }

    const entries = Object.entries(value as Record<string, unknown>);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const pair = entries[i];
      if (!pair) {
        continue;
      }
      const [entryKey, entryValue] = pair;
      if (UNSAFE_OBJECT_KEYS.has(entryKey)) {
        continue;
      }
      stack.push({ value: entryValue, key: entryKey, depth: depth + 1 });
    }
  }

  return { ok: true };
}

/**
 * Post-patch state validator: iteratively inspects a materialized AG-UI state
 * tree to ensure no URL field holds an unsafe URL and nesting depth is bounded.
 */
export function validateAgUiStateUrls(
  state: unknown,
): { readonly ok: true } | { readonly ok: false; readonly error: SurfaceDispatchErrorV1 } {
  const scan = scanValueUrlsIterative(state);
  if (scan.ok) {
    return { ok: true };
  }
  if (scan.reason === 'MAX_DEPTH_EXCEEDED') {
    return {
      ok: false,
      error: {
        code: 'UNSAFE_PAYLOAD',
        message: `AG-UI state exceeds maximum nesting depth of ${MAX_AG_UI_NESTING_DEPTH}`,
      },
    };
  }
  return {
    ok: false,
    error: {
      code: 'UNSAFE_URL',
      message: `AG-UI state URL field "${scan.field}" contains an unsafe URL`,
    },
  };
}

const URL_CONTAINER_FIELD_NAMES = new Set<string>([
  'items',
  'options',
  'evidence',
  'external_ref',
  'externalRef',
  'agent',
  'artifacts',
]);

function pathTargetsUrlField(path: string): string | null {
  if (path === '' || path === '/') {
    return '/';
  }
  const rawSegments = path.slice(1).split('/');
  const segments = rawSegments.map(unescapeJsonPointerSegment);
  if (segments[0] === 'surfaces' && segments.length <= 2) {
    return path;
  }
  for (const segment of segments) {
    if (URL_FIELD_NAMES.has(segment) || URL_CONTAINER_FIELD_NAMES.has(segment)) {
      return segment;
    }
  }
  return null;
}

export function validateAgUiStateDelta(
  input: unknown,
): AgUiStateDeltaValidationResult {
  const rawDelta =
    isAgUiPlainObject(input) && input['type'] === 'STATE_DELTA'
      ? input['delta']
      : input;

  if (!Array.isArray(rawDelta)) {
    return {
      ok: false,
      error: {
        code: 'MALFORMED_STATE_DELTA',
        message: 'AG-UI STATE_DELTA requires a delta array of JSON Patch operations',
      },
    };
  }

  const validated: AgUiJsonPatchOperation[] = [];
  for (const rawOp of rawDelta) {
    if (!isAgUiPlainObject(rawOp)) {
      return {
        ok: false,
        error: {
          code: 'MALFORMED_STATE_DELTA',
          message: 'Each JSON Patch operation must be a plain object',
        },
      };
    }

    if (hasAgUiUnsafeKeysDeep(rawOp)) {
      return {
        ok: false,
        error: {
          code: 'UNSAFE_PAYLOAD',
          message: 'JSON Patch operation contains forbidden prototype-pollution keys',
        },
      };
    }

    const op = rawOp['op'];
    const path = rawOp['path'];
    if (typeof op !== 'string' || !PATCH_OP_SET.has(op)) {
      return {
        ok: false,
        error: {
          code: 'MALFORMED_STATE_DELTA',
          message: 'JSON Patch operation has an unsupported op',
        },
      };
    }

    if (!isSafeAgUiJsonPointer(path)) {
      return {
        ok: false,
        error: {
          code: 'UNSAFE_PATCH_PATH',
          message: 'JSON Patch path is invalid or targets a forbidden prototype key',
        },
      };
    }

    const from = rawOp['from'];
    if (op === 'move' || op === 'copy') {
      if (!isSafeAgUiJsonPointer(from)) {
        return {
          ok: false,
          error: {
            code: 'UNSAFE_PATCH_PATH',
            message: `JSON Patch ${op} operation requires a valid safe from path`,
          },
        };
      }
      const targetUrlField = pathTargetsUrlField(path);
      if (targetUrlField !== null) {
        return {
          ok: false,
          error: {
            code: 'UNSAFE_URL',
            message: `JSON Patch ${op} cannot target URL field "${targetUrlField}"`,
          },
        };
      }
    } else if (from !== undefined && !isSafeAgUiJsonPointer(from)) {
      return {
        ok: false,
        error: {
          code: 'UNSAFE_PATCH_PATH',
          message: 'JSON Patch from path is invalid or targets a forbidden prototype key',
        },
      };
    }

    if ((op === 'add' || op === 'replace') && Object.prototype.hasOwnProperty.call(rawOp, 'value')) {
      const lastRawSegment = path.slice(path.lastIndexOf('/') + 1);
      const lastSegment = unescapeJsonPointerSegment(lastRawSegment);
      const scan = scanValueUrlsIterative(
        rawOp['value'],
        URL_FIELD_NAMES.has(lastSegment) ? lastSegment : undefined,
      );
      if (!scan.ok) {
        if (scan.reason === 'MAX_DEPTH_EXCEEDED') {
          return {
            ok: false,
            error: {
              code: 'UNSAFE_PAYLOAD',
              message: `JSON Patch ${op} value exceeds maximum nesting depth of ${MAX_AG_UI_NESTING_DEPTH}`,
            },
          };
        }
        return {
          ok: false,
          error: {
            code: 'UNSAFE_URL',
            message: `JSON Patch ${op} targeting URL field "${scan.field}" contains an unsafe URL`,
          },
        };
      }
    }

    const cleanOp: {
      op: AgUiJsonPatchOp;
      path: string;
      from?: string;
      value?: unknown;
    } = {
      op: op as AgUiJsonPatchOp,
      path,
    };

    if (from !== undefined) {
      cleanOp.from = from;
    }
    if (Object.prototype.hasOwnProperty.call(rawOp, 'value')) {
      cleanOp.value = rawOp['value'];
    }

    validated.push(cleanOp);
  }

  return { ok: true, delta: validated };
}

export function sanitizeAgUiUnknownValue(
  value: unknown,
  seen = new WeakMap<object, unknown>(),
): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) {
      out.push(sanitizeAgUiUnknownValue(item, seen));
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      continue;
    }
    out[key] = sanitizeAgUiUnknownValue(entry, seen);
  }
  return out;
}

export function sanitizeAgUiOptionalUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') {
    return undefined;
  }
  const trimmed = url.trim();
  if (!trimmed || !isSafeSurfaceUrl(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function sanitizeAgUiChoiceOption(
  option: ChoiceOptionV1,
  imagePolicy?: SurfaceImagePolicyOptions,
): ChoiceOptionV1 {
  const clean: ChoiceOptionV1 = {
    id: option.id,
    label: option.label,
  };

  if (option.agent !== undefined) {
    const cleanAgent: ChoiceAgentInfoV1 = {
      name: option.agent.name,
    };
    if (option.agent.model !== undefined) {
      cleanAgent.model = option.agent.model;
    }
    if (option.agent.role !== undefined) {
      cleanAgent.role = option.agent.role;
    }
    const safeAvatar = resolveSafeImageUrl(option.agent.avatar_url, imagePolicy);
    if (safeAvatar !== null) {
      cleanAgent.avatar_url = safeAvatar;
    }
    clean.agent = cleanAgent;
  }

  if (option.summary !== undefined) {
    clean.summary = option.summary;
  }
  if (option.recommended !== undefined) {
    clean.recommended = option.recommended;
  }
  if (option.pros !== undefined) {
    clean.pros = [...option.pros];
  }
  if (option.cons !== undefined) {
    clean.cons = [...option.cons];
  }
  if (option.metrics !== undefined) {
    clean.metrics = option.metrics.map((metric) => ({
      label: metric.label,
      value: metric.value,
    }));
  }
  if (option.artifacts !== undefined) {
    clean.artifacts = option.artifacts.map((artifact) => {
      const cleanArtifact: ChoiceArtifactV1 = {
        label: artifact.label,
      };
      const safeHref = sanitizeAgUiOptionalUrl(artifact.href);
      if (safeHref !== undefined) {
        cleanArtifact.href = safeHref;
      }
      if (artifact.preview_text !== undefined) {
        cleanArtifact.preview_text = artifact.preview_text;
      }
      return cleanArtifact;
    });
  }
  if (option.meta !== undefined) {
    clean.meta = sanitizeAgUiUnknownValue(option.meta) as Record<string, unknown>;
  }

  return clean;
}

export function sanitizeAgUiTriageState(
  state: Partial<TriageListStateV1> | undefined,
): TriageListStateV1 {
  const selectedIds = Array.isArray(state?.selectedIds)
    ? state.selectedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];

  const statusOverrides: Record<string, TriageStatusV1> = {};
  if (state?.statusOverrides && isAgUiPlainObject(state.statusOverrides)) {
    for (const [key, value] of Object.entries(state.statusOverrides)) {
      if (UNSAFE_OBJECT_KEYS.has(key) || !isTriageStatus(value)) {
        continue;
      }
      statusOverrides[key] = value;
    }
  }

  const result: {
    selectedIds: string[];
    statusOverrides: Record<string, TriageStatusV1>;
    collapsedGroups?: string[];
  } = {
    selectedIds,
    statusOverrides,
  };

  if (Array.isArray(state?.collapsedGroups)) {
    result.collapsedGroups = state.collapsedGroups.filter(
      (group): group is string => typeof group === 'string',
    );
  }

  return result;
}

export function sanitizeAgUiChoiceState(
  state: Partial<ChoiceStateV1> | undefined,
): ChoiceStateV1 {
  const result: ChoiceStateV1 = {
    selectedOptionIds: Array.isArray(state?.selectedOptionIds)
      ? state.selectedOptionIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        )
      : [],
    comparedOptionIds: Array.isArray(state?.comparedOptionIds)
      ? state.comparedOptionIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        )
      : [],
  };

  if (typeof state?.note === 'string') {
    result.note = state.note;
  }
  if (typeof state?.committed === 'boolean') {
    result.committed = state.committed;
  }
  if (Array.isArray(state?.committedOptionIds)) {
    result.committedOptionIds = state.committedOptionIds.filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
  }
  if (typeof state?.committedNote === 'string') {
    result.committedNote = state.committedNote;
  }
  const optionNotes = readChoiceOptionNotes(state?.optionNotes);
  if (optionNotes !== null) {
    result.optionNotes = optionNotes;
  }
  const committedOptionNotes = readChoiceOptionNotes(state?.committedOptionNotes);
  if (committedOptionNotes !== null) {
    result.committedOptionNotes = committedOptionNotes;
  }

  return result;
}

export function parseAndSanitizeAgUiTriageItem(value: unknown): TriageItemV1 | null {
  if (!isAgUiPlainObject(value)) {
    return null;
  }
  const id = value['id'];
  const title = value['title'];
  const status = value['status'];
  if (typeof id !== 'string' || id.trim().length === 0) {
    return null;
  }
  if (typeof title !== 'string' || title.trim().length === 0) {
    return null;
  }
  if (typeof status !== 'string' || status.trim().length === 0) {
    return null;
  }

  const draft: {
    id: string;
    title: string;
    status: TriageStatusV1;
    external_ref?: TriageExternalRefV1;
    issue_id?: string;
    issue_url?: string;
    project?: string;
    group?: string;
    summary?: string;
    severity?: TriageSeverityV1;
    category?: string;
    evidence?: TriageEvidenceV1[];
    thread_link?: string;
    meta?: Record<string, unknown>;
  } = {
    id,
    title,
    status: status as TriageStatusV1,
  };

  if (isAgUiPlainObject(value['external_ref'])) {
    const ext = value['external_ref'];
    if (typeof ext['system'] === 'string' && typeof ext['id'] === 'string') {
      const ref: {
        system: string;
        id: string;
        url?: string;
        project?: string;
      } = {
        system: ext['system'],
        id: ext['id'],
      };
      if (typeof ext['url'] === 'string') {
        ref.url = ext['url'];
      }
      if (typeof ext['project'] === 'string') {
        ref.project = ext['project'];
      }
      draft.external_ref = ref;
    }
  }

  if (typeof value['issue_id'] === 'string') {
    draft.issue_id = value['issue_id'];
  }
  if (typeof value['issue_url'] === 'string') {
    draft.issue_url = value['issue_url'];
  }
  if (typeof value['project'] === 'string') {
    draft.project = value['project'];
  }
  if (typeof value['group'] === 'string') {
    draft.group = value['group'];
  }
  if (typeof value['summary'] === 'string') {
    draft.summary = value['summary'];
  }
  if (isTriageSeverity(value['severity'])) {
    draft.severity = value['severity'];
  }
  if (typeof value['category'] === 'string') {
    draft.category = value['category'];
  }
  if (Array.isArray(value['evidence'])) {
    const evidence: TriageEvidenceV1[] = [];
    for (const entry of value['evidence']) {
      if (!isAgUiPlainObject(entry) || typeof entry['label'] !== 'string') {
        return null;
      }
      const ev: {
        label: string;
        href?: string;
        path?: string;
        line?: number;
        image_url?: string;
      } = {
        label: entry['label'],
      };
      if (typeof entry['href'] === 'string') {
        ev.href = entry['href'];
      }
      if (typeof entry['path'] === 'string') {
        ev.path = entry['path'];
      }
      if (typeof entry['line'] === 'number' && Number.isFinite(entry['line'])) {
        ev.line = entry['line'];
      }
      if (typeof entry['image_url'] === 'string') {
        ev.image_url = entry['image_url'];
      }
      evidence.push(ev);
    }
    draft.evidence = evidence;
  }
  if (typeof value['thread_link'] === 'string') {
    draft.thread_link = value['thread_link'];
  }
  if (isAgUiPlainObject(value['meta'])) {
    draft.meta = value['meta'];
  }

  return normalizeTriageItem(draft);
}

export function parseAndSanitizeAgUiChoiceOption(value: unknown): ChoiceOptionV1 | null {
  if (!isAgUiPlainObject(value)) {
    return null;
  }
  const id = value['id'];
  const label = value['label'];
  if (typeof id !== 'string' || id.length === 0) {
    return null;
  }
  if (typeof label !== 'string' || label.length === 0) {
    return null;
  }

  const draft: ChoiceOptionV1 = { id, label };

  if (value['agent'] !== undefined) {
    if (!isAgUiPlainObject(value['agent'])) {
      return null;
    }
    const agent = value['agent'];
    if (typeof agent['name'] !== 'string' || agent['name'].length === 0) {
      return null;
    }
    const agentDraft: ChoiceAgentInfoV1 = { name: agent['name'] };
    if (agent['model'] !== undefined) {
      if (typeof agent['model'] !== 'string') {
        return null;
      }
      agentDraft.model = agent['model'];
    }
    if (agent['role'] !== undefined) {
      if (typeof agent['role'] !== 'string') {
        return null;
      }
      agentDraft.role = agent['role'];
    }
    if (agent['avatar_url'] !== undefined) {
      if (typeof agent['avatar_url'] !== 'string') {
        return null;
      }
      agentDraft.avatar_url = agent['avatar_url'];
    }
    draft.agent = agentDraft;
  }

  if (value['summary'] !== undefined) {
    if (typeof value['summary'] !== 'string') {
      return null;
    }
    draft.summary = value['summary'];
  }
  if (value['recommended'] !== undefined) {
    if (typeof value['recommended'] !== 'boolean') {
      return null;
    }
    draft.recommended = value['recommended'];
  }
  if (value['pros'] !== undefined) {
    if (!Array.isArray(value['pros']) || !value['pros'].every((x) => typeof x === 'string')) {
      return null;
    }
    draft.pros = [...value['pros']];
  }
  if (value['cons'] !== undefined) {
    if (!Array.isArray(value['cons']) || !value['cons'].every((x) => typeof x === 'string')) {
      return null;
    }
    draft.cons = [...value['cons']];
  }
  if (value['metrics'] !== undefined) {
    if (
      !Array.isArray(value['metrics']) ||
      !value['metrics'].every(
        (m) =>
          isAgUiPlainObject(m) &&
          typeof m['label'] === 'string' &&
          typeof m['value'] === 'string',
      )
    ) {
      return null;
    }
    draft.metrics = value['metrics'].map((m) => ({
      label: m['label'] as string,
      value: m['value'] as string,
    }));
  }
  if (value['artifacts'] !== undefined) {
    if (!Array.isArray(value['artifacts'])) {
      return null;
    }
    const artifacts: ChoiceArtifactV1[] = [];
    for (const artifact of value['artifacts']) {
      if (!isAgUiPlainObject(artifact) || typeof artifact['label'] !== 'string') {
        return null;
      }
      const next: ChoiceArtifactV1 = { label: artifact['label'] };
      if (artifact['href'] !== undefined) {
        if (typeof artifact['href'] !== 'string') {
          return null;
        }
        next.href = artifact['href'];
      }
      if (artifact['preview_text'] !== undefined) {
        if (typeof artifact['preview_text'] !== 'string') {
          return null;
        }
        next.preview_text = artifact['preview_text'];
      }
      artifacts.push(next);
    }
    draft.artifacts = artifacts;
  }
  if (value['meta'] !== undefined) {
    if (!isAgUiPlainObject(value['meta'])) {
      return null;
    }
    draft.meta = value['meta'];
  }

  return sanitizeAgUiChoiceOption(draft);
}
