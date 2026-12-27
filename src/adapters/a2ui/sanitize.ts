import {
  isSafeSurfaceUrl,
  resolveSafeImageUrl,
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

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isUnsafeKey(key: string): boolean {
  return UNSAFE_OBJECT_KEYS.has(key);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasUnsafeKeysDeep(value: unknown): boolean {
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

export function sanitizeUnknownValue(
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
      out.push(sanitizeUnknownValue(item, seen));
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      continue;
    }
    out[key] = sanitizeUnknownValue(entry, seen);
  }
  return out;
}

export function sanitizeOptionalUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') {
    return undefined;
  }
  const trimmed = url.trim();
  if (!trimmed || !isSafeSurfaceUrl(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function sanitizeChoiceOption(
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
      const safeHref = sanitizeOptionalUrl(artifact.href);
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
    clean.meta = sanitizeUnknownValue(option.meta) as Record<string, unknown>;
  }

  return clean;
}

export function sanitizeTriageState(
  state: Partial<TriageListStateV1> | undefined,
): TriageListStateV1 {
  const selectedIds = Array.isArray(state?.selectedIds)
    ? state.selectedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];

  const statusOverrides: Record<string, TriageStatusV1> = {};
  if (state?.statusOverrides && isPlainObject(state.statusOverrides)) {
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

export function sanitizeChoiceState(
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

export function parseAndSanitizeTriageItem(value: unknown): TriageItemV1 | null {
  if (!isPlainObject(value)) {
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

  if (isPlainObject(value['external_ref'])) {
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
      if (!isPlainObject(entry) || typeof entry['label'] !== 'string') {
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
  if (isPlainObject(value['meta'])) {
    draft.meta = value['meta'];
  }

  return normalizeTriageItem(draft);
}

export function parseAndSanitizeChoiceOption(value: unknown): ChoiceOptionV1 | null {
  if (!isPlainObject(value)) {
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
    if (!isPlainObject(value['agent'])) {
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
          isPlainObject(m) &&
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
      if (!isPlainObject(artifact) || typeof artifact['label'] !== 'string') {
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
    if (!isPlainObject(value['meta'])) {
      return null;
    }
    draft.meta = value['meta'];
  }

  return sanitizeChoiceOption(draft);
}
