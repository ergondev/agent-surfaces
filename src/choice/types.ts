export const CHOICE_MODULE_ID = 'choice' as const;
export const CHOICE_SCHEMA_VERSION = '0.1.0' as const;
export const CHOICE_SURFACE_SCHEMA_ID = 'agent-surfaces.choice.v1' as const;

export const CHOICE_SELECTION_MODES = ['single', 'multiple'] as const;
export type ChoiceSelectionMode = (typeof CHOICE_SELECTION_MODES)[number];

export interface ChoiceAgentInfoV1 {
  name: string;
  model?: string;
  role?: string;
  avatar_url?: string;
}

export interface ChoiceMetricV1 {
  label: string;
  value: string;
}

export interface ChoiceArtifactV1 {
  label: string;
  href?: string;
  preview_text?: string;
}

export interface ChoiceOptionV1 {
  id: string;
  label: string;
  agent?: ChoiceAgentInfoV1;
  summary?: string;
  recommended?: boolean;
  pros?: string[];
  cons?: string[];
  metrics?: Array<{ label: string; value: string }>;
  artifacts?: Array<{ label: string; href?: string; preview_text?: string }>;
  meta?: Record<string, unknown>;
}

export interface ChoiceSurfaceSpecV1 {
  schema: typeof CHOICE_SURFACE_SCHEMA_ID;
  surface_id: string;
  prompt: string;
  description?: string;
  selection_mode?: ChoiceSelectionMode;
  allow_custom_note?: boolean;
  options: ChoiceOptionV1[];
}

/** What a person wrote about one option. It is a list and not a record, so no option id can be a name of the language. */
export interface ChoiceOptionNoteV1 {
  option_id: string;
  note: string;
}

export type ChoiceActionV1 =
  | {
      type: 'select_option';
      surface_id: string;
      option_ids: string[];
      options: ChoiceOptionV1[];
      note?: string;
      /** One note at most for each selected option, in the order of `option_ids`. */
      option_notes?: ChoiceOptionNoteV1[];
      actionId?: string;
    }
  | {
      type: 'compare_toggle';
      surface_id: string;
      option_ids: string[];
    }
  | {
      type: 'request_revision';
      surface_id: string;
      option_id: string;
      note: string;
    }
  | {
      type: 'dismiss';
      surface_id: string;
      reason?: string;
    };

export interface ChoiceStateV1 {
  selectedOptionIds: string[];
  comparedOptionIds: string[];
  note?: string;
  /** The notes of the options. A note stays when its option loses the selection, and only a selected option sends it. */
  optionNotes?: ChoiceOptionNoteV1[];
  committed?: boolean;
  committedOptionIds?: string[];
  committedNote?: string;
  committedOptionNotes?: ChoiceOptionNoteV1[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Reads option notes from data. An entry with no id or with no text is left out, and the last note of an option counts.
 * `null`: the value is not a list of option notes.
 */
export function readChoiceOptionNotes(value: unknown): ChoiceOptionNoteV1[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const notes = new Map<string, string>();
  for (const entry of value) {
    if (!isPlainRecord(entry) || typeof entry['option_id'] !== 'string' || typeof entry['note'] !== 'string') {
      return null;
    }
    if (entry['option_id'].length > 0 && entry['note'].trim().length > 0) {
      notes.set(entry['option_id'], entry['note']);
    }
  }
  return Array.from(notes, ([option_id, note]) => ({ option_id, note }));
}

function isChoiceOptionV1(value: unknown): value is ChoiceOptionV1 {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (typeof value['id'] !== 'string' || value['id'].length === 0) {
    return false;
  }
  if (typeof value['label'] !== 'string' || value['label'].length === 0) {
    return false;
  }
  if (value['agent'] !== undefined) {
    if (!isPlainRecord(value['agent'])) {
      return false;
    }
    const agent = value['agent'];
    if (typeof agent['name'] !== 'string' || agent['name'].length === 0) {
      return false;
    }
    if (agent['model'] !== undefined && typeof agent['model'] !== 'string') {
      return false;
    }
    if (agent['role'] !== undefined && typeof agent['role'] !== 'string') {
      return false;
    }
    if (agent['avatar_url'] !== undefined && typeof agent['avatar_url'] !== 'string') {
      return false;
    }
  }
  if (value['summary'] !== undefined && typeof value['summary'] !== 'string') {
    return false;
  }
  if (value['recommended'] !== undefined && typeof value['recommended'] !== 'boolean') {
    return false;
  }
  if (value['pros'] !== undefined && !isStringArray(value['pros'])) {
    return false;
  }
  if (value['cons'] !== undefined && !isStringArray(value['cons'])) {
    return false;
  }
  if (value['metrics'] !== undefined) {
    if (
      !Array.isArray(value['metrics']) ||
      !value['metrics'].every(
        (metric) =>
          isPlainRecord(metric) &&
          typeof metric['label'] === 'string' &&
          typeof metric['value'] === 'string',
      )
    ) {
      return false;
    }
  }
  if (value['artifacts'] !== undefined) {
    if (
      !Array.isArray(value['artifacts']) ||
      !value['artifacts'].every(
        (artifact) =>
          isPlainRecord(artifact) &&
          typeof artifact['label'] === 'string' &&
          (artifact['href'] === undefined || typeof artifact['href'] === 'string') &&
          (artifact['preview_text'] === undefined ||
            typeof artifact['preview_text'] === 'string'),
      )
    ) {
      return false;
    }
  }
  if (value['meta'] !== undefined && !isPlainRecord(value['meta'])) {
    return false;
  }
  return true;
}

export function isChoiceSurfaceSpecV1(value: unknown): value is ChoiceSurfaceSpecV1 {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (value['schema'] !== CHOICE_SURFACE_SCHEMA_ID) {
    return false;
  }
  if (typeof value['surface_id'] !== 'string' || value['surface_id'].length === 0) {
    return false;
  }
  if (typeof value['prompt'] !== 'string' || value['prompt'].length === 0) {
    return false;
  }
  if (value['description'] !== undefined && typeof value['description'] !== 'string') {
    return false;
  }
  if (
    value['selection_mode'] !== undefined &&
    value['selection_mode'] !== 'single' &&
    value['selection_mode'] !== 'multiple'
  ) {
    return false;
  }
  if (
    value['allow_custom_note'] !== undefined &&
    typeof value['allow_custom_note'] !== 'boolean'
  ) {
    return false;
  }
  if (!Array.isArray(value['options']) || !value['options'].every(isChoiceOptionV1)) {
    return false;
  }
  const seenOptionIds = new Set<string>();
  for (const option of value['options']) {
    if (seenOptionIds.has(option.id)) {
      return false;
    }
    seenOptionIds.add(option.id);
  }
  return true;
}
