import {
  createSurfaceActionEnvelope,
  type SurfaceActionEnvelopeV1,
  type SurfaceDispatchResultV1,
  type SurfaceHostAdapterV1,
} from '../../core/index.js';
import { readChoiceOptionNotes, type ChoiceActionV1, type ChoiceOptionV1 } from '../../choice/index.js';
import {
  isTriageStatus,
  TRIAGE_DISCUSS_MODES,
  type TriageActionV1,
  type TriageDiscussModeV1,
  type TriageItemV1,
} from '../../triage/index.js';
import {
  hasUnsafeKeysDeep,
  isPlainObject,
  isUnsafeKey,
  parseAndSanitizeChoiceOption,
  parseAndSanitizeTriageItem,
} from './sanitize.js';
import {
  A2UI_PROTOCOL_ID,
  type A2UiActionDispatcher,
  type A2UiParsedSurfaceAction,
  type A2UiParseResult,
} from './types.js';

const DISCUSS_MODE_SET = new Set<string>(TRIAGE_DISCUSS_MODES);

function fail(code: string, message: string): A2UiParseResult {
  return {
    ok: false,
    error: { code, message },
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === 'string' && entry.length > 0)
  );
}

function resolveChoiceSurfaceId(
  envelopeSurfaceId: string,
  context: Record<string, unknown>,
): string | null {
  const ctxSurfaceId = context['surface_id'];
  if (ctxSurfaceId === undefined) {
    return envelopeSurfaceId;
  }
  if (!isNonEmptyString(ctxSurfaceId) || isUnsafeKey(ctxSurfaceId)) {
    return null;
  }
  if (ctxSurfaceId !== envelopeSurfaceId) {
    return null;
  }
  return ctxSurfaceId;
}

function parseTriageAction(
  actionName: string,
  context: Record<string, unknown>,
): TriageActionV1 | A2UiParseResult {
  if (actionName === 'action_now' || actionName === 'triage.action_now') {
    const itemIds = context['item_ids'];
    const rawItems = context['items'];
    if (!isStringArray(itemIds) || itemIds.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'action_now requires a non-empty item_ids array');
    }
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'action_now requires a non-empty items array');
    }
    const items: TriageItemV1[] = [];
    for (const rawItem of rawItems) {
      const sanitized = parseAndSanitizeTriageItem(rawItem);
      if (!sanitized) {
        return fail('INVALID_ACTION_PAYLOAD', 'action_now contains an invalid triage item');
      }
      items.push(sanitized);
    }
    if (
      itemIds.length !== items.length ||
      itemIds.some((id, index) => id !== items[index]?.id)
    ) {
      return fail(
        'INVALID_ACTION_PAYLOAD',
        'action_now item_ids must match items[].id in order',
      );
    }
    const note = context['note'];
    if (note !== undefined && typeof note !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'action_now note must be a string');
    }
    return note !== undefined
      ? { type: 'action_now', item_ids: [...itemIds], items, note }
      : { type: 'action_now', item_ids: [...itemIds], items };
  }

  if (actionName === 'set_status' || actionName === 'triage.set_status') {
    const itemId = context['item_id'];
    const status = context['status'];
    if (!isNonEmptyString(itemId)) {
      return fail('INVALID_ACTION_PAYLOAD', 'set_status requires a non-empty item_id');
    }
    if (!isTriageStatus(status)) {
      return fail('INVALID_ACTION_PAYLOAD', 'set_status requires a valid TriageStatusV1 status');
    }
    const note = context['note'];
    if (note !== undefined && typeof note !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'set_status note must be a string');
    }
    return note !== undefined
      ? { type: 'set_status', item_id: itemId, status, note }
      : { type: 'set_status', item_id: itemId, status };
  }

  if (actionName === 'discuss' || actionName === 'triage.discuss') {
    const itemId = context['item_id'];
    const rawItem = context['item'];
    const mode = context['mode'];
    if (!isNonEmptyString(itemId)) {
      return fail('INVALID_ACTION_PAYLOAD', 'discuss requires a non-empty item_id');
    }
    const item = parseAndSanitizeTriageItem(rawItem);
    if (!item) {
      return fail('INVALID_ACTION_PAYLOAD', 'discuss requires a valid triage item');
    }
    if (itemId !== item.id) {
      return fail('INVALID_ACTION_PAYLOAD', 'discuss item_id must match item.id');
    }
    if (typeof mode !== 'string' || !DISCUSS_MODE_SET.has(mode)) {
      return fail('INVALID_ACTION_PAYLOAD', 'discuss mode must be "draft" or "send"');
    }
    return {
      type: 'discuss',
      item_id: itemId,
      item,
      mode: mode as TriageDiscussModeV1,
    };
  }

  return fail('UNKNOWN_ACTION', `Unknown A2UI triage action "${actionName}"`);
}

function parseChoiceAction(
  actionName: string,
  envelopeSurfaceId: string,
  context: Record<string, unknown>,
): ChoiceActionV1 | A2UiParseResult {
  const surfaceId = resolveChoiceSurfaceId(envelopeSurfaceId, context);
  if (!surfaceId) {
    return fail(
      'INVALID_ACTION_PAYLOAD',
      'Choice action surface_id must match the A2UI userAction surfaceId',
    );
  }

  if (actionName === 'select_option' || actionName === 'choice.select_option') {
    const optionIds = context['option_ids'];
    const rawOptions = context['options'];
    if (!isStringArray(optionIds) || optionIds.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'select_option requires a non-empty option_ids array');
    }
    if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'select_option requires a non-empty options array');
    }
    const options: ChoiceOptionV1[] = [];
    for (const rawOption of rawOptions) {
      const sanitized = parseAndSanitizeChoiceOption(rawOption);
      if (!sanitized) {
        return fail('INVALID_ACTION_PAYLOAD', 'select_option contains an invalid choice option');
      }
      options.push(sanitized);
    }
    if (
      optionIds.length !== options.length ||
      optionIds.some((id, index) => id !== options[index]?.id)
    ) {
      return fail(
        'INVALID_ACTION_PAYLOAD',
        'select_option option_ids must match options[].id in order',
      );
    }
    const note = context['note'];
    if (note !== undefined && typeof note !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'select_option note must be a string');
    }
    const optionNotes = context['option_notes'] === undefined ? [] : readChoiceOptionNotes(context['option_notes']);
    if (optionNotes === null || optionNotes.some(({ option_id }) => !optionIds.includes(option_id))) {
      return fail(
        'INVALID_ACTION_PAYLOAD',
        'select_option option_notes must be { option_id, note } entries of selected options',
      );
    }
    const actionId = context['actionId'];
    if (actionId !== undefined && !isNonEmptyString(actionId)) {
      return fail('INVALID_ACTION_PAYLOAD', 'select_option actionId must be a non-empty string');
    }
    return {
      type: 'select_option',
      surface_id: surfaceId,
      option_ids: [...optionIds],
      options,
      ...(note !== undefined ? { note } : {}),
      ...(optionNotes.length > 0 ? { option_notes: optionNotes } : {}),
      ...(actionId !== undefined ? { actionId } : {}),
    };
  }

  if (actionName === 'compare_toggle' || actionName === 'choice.compare_toggle') {
    const optionIds = context['option_ids'];
    if (!isStringArray(optionIds)) {
      return fail('INVALID_ACTION_PAYLOAD', 'compare_toggle requires an option_ids string array');
    }
    return {
      type: 'compare_toggle',
      surface_id: surfaceId,
      option_ids: [...optionIds],
    };
  }

  if (actionName === 'request_revision' || actionName === 'choice.request_revision') {
    const optionId = context['option_id'];
    const note = context['note'];
    if (!isNonEmptyString(optionId)) {
      return fail('INVALID_ACTION_PAYLOAD', 'request_revision requires a non-empty option_id');
    }
    if (!isNonEmptyString(note)) {
      return fail('INVALID_ACTION_PAYLOAD', 'request_revision requires a non-empty note');
    }
    return {
      type: 'request_revision',
      surface_id: surfaceId,
      option_id: optionId,
      note,
    };
  }

  if (actionName === 'dismiss' || actionName === 'choice.dismiss') {
    const reason = context['reason'];
    if (reason !== undefined && typeof reason !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'dismiss reason must be a string');
    }
    return reason !== undefined
      ? { type: 'dismiss', surface_id: surfaceId, reason }
      : { type: 'dismiss', surface_id: surfaceId };
  }

  return fail('UNKNOWN_ACTION', `Unknown A2UI choice action "${actionName}"`);
}

const TRIAGE_ACTION_NAMES = new Set([
  'action_now',
  'set_status',
  'discuss',
  'triage.action_now',
  'triage.set_status',
  'triage.discuss',
]);

const CHOICE_ACTION_NAMES = new Set([
  'select_option',
  'compare_toggle',
  'request_revision',
  'dismiss',
  'choice.select_option',
  'choice.compare_toggle',
  'choice.request_revision',
  'choice.dismiss',
]);

export function parseA2uiUserAction(event: unknown): A2UiParseResult {
  if (!isPlainObject(event)) {
    return fail('MALFORMED_EVENT', 'A2UI event must be a plain object');
  }

  if (hasUnsafeKeysDeep(event)) {
    return fail('UNSAFE_PAYLOAD', 'A2UI event contains forbidden prototype-pollution keys');
  }

  const rawPayload = Object.prototype.hasOwnProperty.call(event, 'userAction')
    ? event['userAction']
    : event;

  if (!isPlainObject(rawPayload)) {
    return fail('MALFORMED_EVENT', 'A2UI userAction payload must be a plain object');
  }

  const name = rawPayload['name'];
  const surfaceId = rawPayload['surfaceId'];
  if (!isNonEmptyString(name)) {
    return fail('MALFORMED_EVENT', 'A2UI userAction requires a non-empty name');
  }
  if (!isNonEmptyString(surfaceId) || isUnsafeKey(surfaceId)) {
    return fail('MALFORMED_EVENT', 'A2UI userAction requires a safe non-empty surfaceId');
  }

  const rawContext = rawPayload['context'];
  if (rawContext !== undefined && !isPlainObject(rawContext)) {
    return fail('MALFORMED_EVENT', 'A2UI userAction context must be a plain object');
  }
  const context: Record<string, unknown> = rawContext ?? {};

  const surfaceIdCandidates: unknown[] = [
    event !== rawPayload ? event['surfaceId'] : undefined,
    event !== rawPayload ? event['surface_id'] : undefined,
    rawPayload['surface_id'],
    context['surfaceId'],
    context['surface_id'],
  ];
  for (const candidate of surfaceIdCandidates) {
    if (candidate === undefined) {
      continue;
    }
    if (!isNonEmptyString(candidate) || isUnsafeKey(candidate) || candidate !== surfaceId) {
      return fail(
        'INVALID_ACTION_PAYLOAD',
        'A2UI surfaceId conflicts with nested or outer surfaceId/surface_id',
      );
    }
  }

  const sourceComponentId =
    typeof rawPayload['sourceComponentId'] === 'string' &&
    rawPayload['sourceComponentId'].length > 0
      ? rawPayload['sourceComponentId']
      : undefined;

  const timestamp =
    typeof rawPayload['timestamp'] === 'string' && rawPayload['timestamp'].length > 0
      ? rawPayload['timestamp']
      : undefined;

  if (TRIAGE_ACTION_NAMES.has(name)) {
    const actionOrError = parseTriageAction(name, context);
    if ('ok' in actionOrError) {
      return actionOrError;
    }
    const parsed: A2UiParsedSurfaceAction = {
      kind: 'triage',
      surfaceId,
      action: actionOrError,
      ...(sourceComponentId !== undefined ? { sourceComponentId } : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
    };
    return { ok: true, value: parsed };
  }

  if (CHOICE_ACTION_NAMES.has(name)) {
    const actionOrError = parseChoiceAction(name, surfaceId, context);
    if ('ok' in actionOrError) {
      return actionOrError;
    }
    const parsed: A2UiParsedSurfaceAction = {
      kind: 'choice',
      surfaceId,
      action: actionOrError,
      ...(sourceComponentId !== undefined ? { sourceComponentId } : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
    };
    return { ok: true, value: parsed };
  }

  return fail('UNKNOWN_ACTION', `Unsupported A2UI userAction "${name}"`);
}

export function createA2uiActionDispatcher(
  adapter: SurfaceHostAdapterV1<SurfaceActionEnvelopeV1<string, TriageActionV1 | ChoiceActionV1>>,
): A2UiActionDispatcher {
  return {
    async dispatch(event: unknown): Promise<SurfaceDispatchResultV1> {
      const parsed = parseA2uiUserAction(event);
      if (!parsed.ok) {
        return {
          ok: false,
          status: 'error',
          error: parsed.error,
        };
      }

      const actionId =
        'actionId' in parsed.value.action && typeof parsed.value.action.actionId === 'string'
          ? parsed.value.action.actionId
          : undefined;

      const envelope = createSurfaceActionEnvelope<string, TriageActionV1 | ChoiceActionV1>({
        surfaceId: parsed.value.surfaceId,
        type: `${parsed.value.kind}.${parsed.value.action.type}`,
        payload: parsed.value.action,
        source: A2UI_PROTOCOL_ID,
        ...(actionId !== undefined ? { actionId } : {}),
        ...(parsed.value.timestamp !== undefined ? { timestamp: parsed.value.timestamp } : {}),
        ...(parsed.value.sourceComponentId !== undefined
          ? { metadata: { sourceComponentId: parsed.value.sourceComponentId } }
          : {}),
      });

      const result = await adapter.dispatch(envelope);
      if (result !== undefined) {
        return result;
      }

      return {
        ok: true,
        status: 'ok',
        data: parsed.value.action,
      };
    },
  };
}
