import {
  CHOICE_SURFACE_SCHEMA_ID,
  readChoiceOptionNotes,
  type ChoiceActionV1,
  type ChoiceOptionV1,
} from '../../choice/index.js';
import {
  isSafeSurfaceUrl,
  type SurfaceDispatchErrorV1,
  type SurfaceDispatchResultV1,
  type SurfaceHostAdapterV1,
} from '../../core/index.js';
import {
  isTriageStatus,
  normalizeTriageItem,
  TRIAGE_DISCUSS_MODES,
  TRIAGE_LIST_SCHEMA_ID,
  type TriageActionV1,
  type TriageDiscussModeV1,
  type TriageItemV1,
} from '../../triage/index.js';
import {
  OPENUI_PROTOCOL_ID,
  type OpenUiSupportedSchemaId,
} from './catalog.js';

export type OpenUiBridgeAction = TriageActionV1 | ChoiceActionV1;

export interface OpenUiTriageActionMessage {
  readonly protocol: typeof OPENUI_PROTOCOL_ID;
  readonly surfaceId: string;
  readonly schema: typeof TRIAGE_LIST_SCHEMA_ID;
  readonly action: TriageActionV1;
}

export interface OpenUiChoiceActionMessage {
  readonly protocol: typeof OPENUI_PROTOCOL_ID;
  readonly surfaceId: string;
  readonly schema: typeof CHOICE_SURFACE_SCHEMA_ID;
  readonly action: ChoiceActionV1;
}

export type OpenUiActionMessage =
  | OpenUiTriageActionMessage
  | OpenUiChoiceActionMessage;

export interface OpenUiActionBridgeOptions<
  TAction extends OpenUiBridgeAction = OpenUiBridgeAction,
  TState = Record<string, unknown>,
> {
  readonly adapter: SurfaceHostAdapterV1<TAction, TState>;
  readonly surfaceId: string;
}

export type OpenUiActionValidationResult =
  | {
      readonly ok: true;
      readonly message: OpenUiActionMessage;
    }
  | {
      readonly ok: false;
      readonly error: SurfaceDispatchErrorV1;
    };

export interface OpenUiActionBridge {
  readonly protocol: typeof OPENUI_PROTOCOL_ID;
  readonly surfaceId: string;
  validateMessage(message: unknown): OpenUiActionValidationResult;
  dispatch(message: unknown): Promise<SurfaceDispatchResultV1>;
  createMessage(
    schema: typeof TRIAGE_LIST_SCHEMA_ID,
    action: TriageActionV1,
  ): OpenUiTriageActionMessage;
  createMessage(
    schema: typeof CHOICE_SURFACE_SCHEMA_ID,
    action: ChoiceActionV1,
  ): OpenUiChoiceActionMessage;
  createMessage(
    schema: OpenUiSupportedSchemaId,
    action: OpenUiBridgeAction,
  ): OpenUiActionMessage;
}

const TRIAGE_DISCUSS_MODE_SET = new Set<string>(TRIAGE_DISCUSS_MODES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

const FORBIDDEN_META_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeMetaValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) {
      out.push(sanitizeMetaValue(item, seen));
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_META_KEYS.has(key)) {
      continue;
    }
    out[key] = sanitizeMetaValue((value as Record<string, unknown>)[key], seen);
  }
  return out;
}

function sanitizeMetaRecord(meta: Record<string, unknown>): Record<string, unknown> {
  return sanitizeMetaValue(meta, new WeakMap()) as Record<string, unknown>;
}

function safeDescribe(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  return typeof value;
}

function idsMatchSequence(ids: readonly string[], objectIds: readonly string[]): boolean {
  if (ids.length !== objectIds.length) {
    return false;
  }
  for (let i = 0; i < ids.length; i += 1) {
    if (ids[i] !== objectIds[i]) {
      return false;
    }
  }
  return true;
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isValidTriageItem(value: unknown): value is TriageItemV1 {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    !isNonEmptyString(value['id']) ||
    !isNonEmptyString(value['title']) ||
    !isNonEmptyString(value['status'])
  ) {
    return false;
  }
  const optionalStringFields = [
    'summary',
    'category',
    'group',
    'project',
    'issue_id',
    'issue_url',
    'thread_link',
    'severity',
    'agent_note',
    'raw_status',
  ] as const;
  for (const field of optionalStringFields) {
    if (!isOptionalString(value[field])) {
      return false;
    }
  }
  if (value['evidence'] !== undefined) {
    if (
      !Array.isArray(value['evidence']) ||
      !value['evidence'].every((entry) => isPlainRecord(entry))
    ) {
      return false;
    }
  }
  if (value['external_ref'] !== undefined && !isPlainRecord(value['external_ref'])) {
    return false;
  }
  return true;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isValidChoiceOption(value: unknown): value is ChoiceOptionV1 {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!isNonEmptyString(value['id']) || !isNonEmptyString(value['label'])) {
    return false;
  }
  if (value['agent'] !== undefined) {
    if (!isPlainRecord(value['agent']) || !isNonEmptyString(value['agent']['name'])) {
      return false;
    }
    const agent = value['agent'];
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

function cloneChoiceOption(option: ChoiceOptionV1): ChoiceOptionV1 {
  let agent: ChoiceOptionV1['agent'] | undefined;
  if (option.agent !== undefined) {
    const { avatar_url, ...restAgent } = option.agent;
    agent =
      avatar_url !== undefined && isSafeSurfaceUrl(avatar_url)
        ? { ...restAgent, avatar_url }
        : { ...restAgent };
  }

  const artifacts = option.artifacts?.map((artifact) => {
    const { href, ...restArtifact } = artifact;
    return href !== undefined && isSafeSurfaceUrl(href)
      ? { ...restArtifact, href }
      : { ...restArtifact };
  });

  return {
    id: option.id,
    label: option.label,
    ...(agent !== undefined ? { agent } : {}),
    ...(option.summary !== undefined ? { summary: option.summary } : {}),
    ...(option.recommended !== undefined ? { recommended: option.recommended } : {}),
    ...(option.pros !== undefined ? { pros: [...option.pros] } : {}),
    ...(option.cons !== undefined ? { cons: [...option.cons] } : {}),
    ...(option.metrics !== undefined
      ? { metrics: option.metrics.map((metric) => ({ ...metric })) }
      : {}),
    ...(artifacts !== undefined ? { artifacts } : {}),
    ...(option.meta !== undefined ? { meta: sanitizeMetaRecord(option.meta) } : {}),
  };
}

function fail(
  code: string,
  message: string,
): { readonly ok: false; readonly error: SurfaceDispatchErrorV1 } {
  return {
    ok: false,
    error: {
      code,
      message,
    },
  };
}

function validateTriageAction(
  rawAction: unknown,
):
  | { readonly ok: true; readonly action: TriageActionV1 }
  | { readonly ok: false; readonly error: SurfaceDispatchErrorV1 } {
  if (!isPlainRecord(rawAction) || typeof rawAction['type'] !== 'string') {
    return fail('INVALID_OPENUI_ACTION', 'Triage action must be an object with a string type.');
  }

  const actionType = rawAction['type'];

  if (actionType === 'action_now') {
    if (
      !isNonEmptyStringArray(rawAction['item_ids']) ||
      rawAction['item_ids'].length === 0
    ) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "action_now" requires a non-empty item_ids string array.',
      );
    }
    if (
      !Array.isArray(rawAction['items']) ||
      rawAction['items'].length === 0 ||
      !rawAction['items'].every(isValidTriageItem)
    ) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "action_now" requires a non-empty items array of valid TriageItemV1 objects.',
      );
    }
    if (
      !idsMatchSequence(
        rawAction['item_ids'],
        rawAction['items'].map((item) => item.id),
      )
    ) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "action_now" item_ids must match items ids in order.',
      );
    }
    if (rawAction['note'] !== undefined && typeof rawAction['note'] !== 'string') {
      return fail('INVALID_OPENUI_ACTION', 'Triage "action_now" note must be a string.');
    }

    const action: TriageActionV1 = {
      type: 'action_now',
      item_ids: [...rawAction['item_ids']],
      items: rawAction['items'].map((item) => normalizeTriageItem(item)),
      ...(rawAction['note'] !== undefined ? { note: rawAction['note'] } : {}),
    };
    return { ok: true, action };
  }

  if (actionType === 'set_status') {
    if (!isNonEmptyString(rawAction['item_id'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "set_status" requires a non-empty item_id.',
      );
    }
    if (!isTriageStatus(rawAction['status'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        `Triage "set_status" received invalid status "${String(rawAction['status'])}".`,
      );
    }
    if (rawAction['note'] !== undefined && typeof rawAction['note'] !== 'string') {
      return fail('INVALID_OPENUI_ACTION', 'Triage "set_status" note must be a string.');
    }

    const action: TriageActionV1 = {
      type: 'set_status',
      item_id: rawAction['item_id'],
      status: rawAction['status'],
      ...(rawAction['note'] !== undefined ? { note: rawAction['note'] } : {}),
    };
    return { ok: true, action };
  }

  if (actionType === 'discuss') {
    if (!isNonEmptyString(rawAction['item_id'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "discuss" requires a non-empty item_id.',
      );
    }
    if (!isValidTriageItem(rawAction['item'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "discuss" requires a valid TriageItemV1 item.',
      );
    }
    if (rawAction['item_id'] !== rawAction['item'].id) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "discuss" item_id must match item.id.',
      );
    }
    if (
      typeof rawAction['mode'] !== 'string' ||
      !TRIAGE_DISCUSS_MODE_SET.has(rawAction['mode'])
    ) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Triage "discuss" requires mode "draft" or "send".',
      );
    }

    const action: TriageActionV1 = {
      type: 'discuss',
      item_id: rawAction['item_id'],
      item: normalizeTriageItem(rawAction['item']),
      mode: rawAction['mode'] as TriageDiscussModeV1,
    };
    return { ok: true, action };
  }

  return fail(
    'UNKNOWN_ACTION_TYPE',
    `Unsupported TriageList action type "${actionType}".`,
  );
}

function validateChoiceAction(
  rawAction: unknown,
  expectedSurfaceId: string,
):
  | { readonly ok: true; readonly action: ChoiceActionV1 }
  | { readonly ok: false; readonly error: SurfaceDispatchErrorV1 } {
  if (!isPlainRecord(rawAction) || typeof rawAction['type'] !== 'string') {
    return fail('INVALID_OPENUI_ACTION', 'Choice action must be an object with a string type.');
  }

  const rawSurfaceId = rawAction['surface_id'];
  if (rawSurfaceId !== undefined) {
    if (!isNonEmptyString(rawSurfaceId) || rawSurfaceId !== expectedSurfaceId) {
      return fail(
        'SURFACE_ID_MISMATCH',
        `Choice action surface_id "${String(rawSurfaceId)}" does not match "${expectedSurfaceId}".`,
      );
    }
  }

  const actionType = rawAction['type'];

  if (actionType === 'select_option') {
    if (
      !isNonEmptyStringArray(rawAction['option_ids']) ||
      rawAction['option_ids'].length === 0
    ) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "select_option" requires a non-empty option_ids string array.',
      );
    }
    if (
      !Array.isArray(rawAction['options']) ||
      rawAction['options'].length === 0 ||
      !rawAction['options'].every(isValidChoiceOption)
    ) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "select_option" requires a non-empty options array of valid ChoiceOptionV1 objects.',
      );
    }
    if (
      !idsMatchSequence(
        rawAction['option_ids'],
        rawAction['options'].map((option) => option.id),
      )
    ) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "select_option" option_ids must match options ids in order.',
      );
    }
    if (rawAction['note'] !== undefined && typeof rawAction['note'] !== 'string') {
      return fail('INVALID_OPENUI_ACTION', 'Choice "select_option" note must be a string.');
    }
    const optionIds = rawAction['option_ids'];
    const optionNotes =
      rawAction['option_notes'] === undefined ? [] : readChoiceOptionNotes(rawAction['option_notes']);
    if (optionNotes === null || optionNotes.some(({ option_id }) => !optionIds.includes(option_id))) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "select_option" option_notes must be { option_id, note } entries of selected options.',
      );
    }
    if (rawAction['actionId'] !== undefined && !isNonEmptyString(rawAction['actionId'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "select_option" actionId must be a non-empty string.',
      );
    }

    const action: ChoiceActionV1 = {
      type: 'select_option',
      surface_id: expectedSurfaceId,
      option_ids: [...rawAction['option_ids']],
      options: rawAction['options'].map(cloneChoiceOption),
      ...(rawAction['note'] !== undefined ? { note: rawAction['note'] } : {}),
      ...(optionNotes.length > 0 ? { option_notes: optionNotes } : {}),
      ...(rawAction['actionId'] !== undefined ? { actionId: rawAction['actionId'].trim() } : {}),
    };
    return { ok: true, action };
  }

  if (actionType === 'compare_toggle') {
    if (!isNonEmptyStringArray(rawAction['option_ids'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "compare_toggle" requires an option_ids array of non-empty strings.',
      );
    }

    const action: ChoiceActionV1 = {
      type: 'compare_toggle',
      surface_id: expectedSurfaceId,
      option_ids: [...rawAction['option_ids']],
    };
    return { ok: true, action };
  }

  if (actionType === 'request_revision') {
    if (!isNonEmptyString(rawAction['option_id'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "request_revision" requires a non-empty option_id.',
      );
    }
    if (!isNonEmptyString(rawAction['note'])) {
      return fail(
        'INVALID_OPENUI_ACTION',
        'Choice "request_revision" requires a non-empty note.',
      );
    }

    const action: ChoiceActionV1 = {
      type: 'request_revision',
      surface_id: expectedSurfaceId,
      option_id: rawAction['option_id'],
      note: rawAction['note'],
    };
    return { ok: true, action };
  }

  if (actionType === 'dismiss') {
    if (rawAction['reason'] !== undefined && typeof rawAction['reason'] !== 'string') {
      return fail('INVALID_OPENUI_ACTION', 'Choice "dismiss" reason must be a string.');
    }

    const action: ChoiceActionV1 = {
      type: 'dismiss',
      surface_id: expectedSurfaceId,
      ...(rawAction['reason'] !== undefined ? { reason: rawAction['reason'] } : {}),
    };
    return { ok: true, action };
  }

  return fail(
    'UNKNOWN_ACTION_TYPE',
    `Unsupported ChoiceSurface action type "${actionType}".`,
  );
}

export function createOpenUiActionBridge<
  TAction extends OpenUiBridgeAction = OpenUiBridgeAction,
  TState = Record<string, unknown>,
>(options: OpenUiActionBridgeOptions<TAction, TState>): OpenUiActionBridge {
  if (!options || typeof options.adapter?.dispatch !== 'function') {
    throw new Error('createOpenUiActionBridge requires an adapter with a dispatch function.');
  }
  if (!isNonEmptyString(options.surfaceId)) {
    throw new Error('createOpenUiActionBridge requires a non-empty surfaceId.');
  }

  const { adapter, surfaceId } = options;

  function validateMessage(message: unknown): OpenUiActionValidationResult {
    if (!isPlainRecord(message)) {
      return fail('INVALID_OPENUI_MESSAGE', 'OpenUI action message must be an object.');
    }

    if (message['protocol'] !== OPENUI_PROTOCOL_ID) {
      return fail(
        'INVALID_OPENUI_PROTOCOL',
        `Expected OpenUI protocol "${OPENUI_PROTOCOL_ID}", received "${safeDescribe(message['protocol'])}".`,
      );
    }

    if (message['surfaceId'] !== surfaceId) {
      return fail(
        'SURFACE_ID_MISMATCH',
        `Expected surfaceId "${surfaceId}", received "${safeDescribe(message['surfaceId'])}".`,
      );
    }

    const schema = message['schema'];

    if (schema === TRIAGE_LIST_SCHEMA_ID) {
      const validated = validateTriageAction(message['action']);
      if (!validated.ok) {
        return validated;
      }
      return {
        ok: true,
        message: {
          protocol: OPENUI_PROTOCOL_ID,
          surfaceId,
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: validated.action,
        },
      };
    }

    if (schema === CHOICE_SURFACE_SCHEMA_ID) {
      const validated = validateChoiceAction(message['action'], surfaceId);
      if (!validated.ok) {
        return validated;
      }
      return {
        ok: true,
        message: {
          protocol: OPENUI_PROTOCOL_ID,
          surfaceId,
          schema: CHOICE_SURFACE_SCHEMA_ID,
          action: validated.action,
        },
      };
    }

    return fail(
      'UNSUPPORTED_SCHEMA',
      `Unsupported OpenUI action schema "${String(schema)}".`,
    );
  }

  function createMessage(
    schema: typeof TRIAGE_LIST_SCHEMA_ID,
    action: TriageActionV1,
  ): OpenUiTriageActionMessage;
  function createMessage(
    schema: typeof CHOICE_SURFACE_SCHEMA_ID,
    action: ChoiceActionV1,
  ): OpenUiChoiceActionMessage;
  function createMessage(
    schema: OpenUiSupportedSchemaId,
    action: OpenUiBridgeAction,
  ): OpenUiActionMessage;
  function createMessage(
    schema: OpenUiSupportedSchemaId,
    action: OpenUiBridgeAction,
  ): OpenUiActionMessage {
    const candidate = {
      protocol: OPENUI_PROTOCOL_ID,
      surfaceId,
      schema,
      action,
    };
    const validated = validateMessage(candidate);
    if (!validated.ok) {
      throw new Error(validated.error.message);
    }
    return validated.message;
  }

  async function dispatch(message: unknown): Promise<SurfaceDispatchResultV1> {
    const validated = validateMessage(message);
    if (!validated.ok) {
      return {
        ok: false,
        status: 'error',
        error: validated.error,
      };
    }

    const result = await adapter.dispatch(validated.message.action as TAction);
    if (result === undefined) {
      return {
        ok: true,
        status: 'ok',
      };
    }
    return result;
  }

  return {
    protocol: OPENUI_PROTOCOL_ID,
    surfaceId,
    validateMessage,
    dispatch,
    createMessage,
  };
}
