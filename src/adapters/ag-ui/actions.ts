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
  hasAgUiUnsafeKeysDeep,
  isAgUiPlainObject,
  isAgUiUnsafeKey,
  parseAndSanitizeAgUiChoiceOption,
  parseAndSanitizeAgUiTriageItem,
  validateAgUiStateDelta,
} from './security.js';
import {
  AG_UI_ACTION_EVENT_NAME,
  AG_UI_PROTOCOL_ID,
  type AgUiActionDispatcher,
  type AgUiCustomEvent,
  type AgUiParsedSurfaceAction,
  type AgUiParseResult,
} from './types.js';

export interface AgUiActionParseOptions {
  /**
   * Host-supplied single-use trusted `toolCallId` allowlist for `TOOL_CALL_RESULT`
   * dispatch. Every allowlisted ID is consumed on first valid dispatch in
   * `createAgUiActionDispatcher` so an agent stream cannot replay it.
   * Pass a `ReadonlyMap<string, string>` (`toolCallId -> surfaceId`) or a
   * predicate `(toolCallId, surfaceId) => boolean` to bind each ID to its target
   * surface.
   */
  readonly allowedToolCallIds?:
    | ReadonlySet<string>
    | ReadonlyMap<string, string>
    | ((toolCallId: string, surfaceId?: string) => boolean);
  /**
   * Optional non-privileged listener for incoming AG-UI `CUSTOM` stream events.
   * Incoming `CUSTOM` events from the agent stream never invoke the host user-action
   * `adapter.dispatch(...)` handler.
   */
  readonly onCustomEvent?: (event: AgUiCustomEvent) => void | Promise<void>;
}

function isAllowedToolCallId(
  toolCallId: string,
  allowedToolCallIds: AgUiActionParseOptions['allowedToolCallIds'],
  surfaceId?: string,
): boolean {
  if (!allowedToolCallIds) {
    return false;
  }
  if (typeof allowedToolCallIds === 'function') {
    return allowedToolCallIds(toolCallId, surfaceId) === true;
  }
  if (allowedToolCallIds instanceof Map) {
    if (!allowedToolCallIds.has(toolCallId)) {
      return false;
    }
    if (surfaceId !== undefined) {
      return allowedToolCallIds.get(toolCallId) === surfaceId;
    }
    return true;
  }
  return allowedToolCallIds.has(toolCallId);
}

const DISCUSS_MODE_SET = new Set<string>(TRIAGE_DISCUSS_MODES);

const TRIAGE_ACTION_TYPES = new Set([
  'action_now',
  'set_status',
  'discuss',
  'triage.action_now',
  'triage.set_status',
  'triage.discuss',
]);

const CHOICE_ACTION_TYPES = new Set([
  'select_option',
  'compare_toggle',
  'request_revision',
  'dismiss',
  'choice.select_option',
  'choice.compare_toggle',
  'choice.request_revision',
  'choice.dismiss',
]);

function fail(code: string, message: string): AgUiParseResult {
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

function parseTriageAction(
  actionType: string,
  payload: Record<string, unknown>,
): TriageActionV1 | AgUiParseResult {
  if (actionType === 'action_now' || actionType === 'triage.action_now') {
    const itemIds = payload['item_ids'];
    const rawItems = payload['items'];
    if (!isStringArray(itemIds) || itemIds.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'action_now requires a non-empty item_ids array');
    }
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'action_now requires a non-empty items array');
    }
    const items: TriageItemV1[] = [];
    for (const rawItem of rawItems) {
      const sanitized = parseAndSanitizeAgUiTriageItem(rawItem);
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
    const note = payload['note'];
    if (note !== undefined && typeof note !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'action_now note must be a string');
    }
    return note !== undefined
      ? { type: 'action_now', item_ids: [...itemIds], items, note }
      : { type: 'action_now', item_ids: [...itemIds], items };
  }

  if (actionType === 'set_status' || actionType === 'triage.set_status') {
    const itemId = payload['item_id'];
    const status = payload['status'];
    if (!isNonEmptyString(itemId)) {
      return fail('INVALID_ACTION_PAYLOAD', 'set_status requires a non-empty item_id');
    }
    if (!isTriageStatus(status)) {
      return fail('INVALID_ACTION_PAYLOAD', 'set_status requires a valid TriageStatusV1 status');
    }
    const note = payload['note'];
    if (note !== undefined && typeof note !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'set_status note must be a string');
    }
    return note !== undefined
      ? { type: 'set_status', item_id: itemId, status, note }
      : { type: 'set_status', item_id: itemId, status };
  }

  if (actionType === 'discuss' || actionType === 'triage.discuss') {
    const itemId = payload['item_id'];
    const rawItem = payload['item'];
    const mode = payload['mode'];
    if (!isNonEmptyString(itemId)) {
      return fail('INVALID_ACTION_PAYLOAD', 'discuss requires a non-empty item_id');
    }
    const item = parseAndSanitizeAgUiTriageItem(rawItem);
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

  return fail('UNKNOWN_ACTION', `Unsupported AG-UI triage action "${actionType}"`);
}

function parseChoiceAction(
  actionType: string,
  surfaceId: string,
  payload: Record<string, unknown>,
): ChoiceActionV1 | AgUiParseResult {
  const payloadSurfaceId = payload['surface_id'];
  if (
    payloadSurfaceId !== undefined &&
    (!isNonEmptyString(payloadSurfaceId) ||
      isAgUiUnsafeKey(payloadSurfaceId) ||
      payloadSurfaceId !== surfaceId)
  ) {
    return fail(
      'INVALID_ACTION_PAYLOAD',
      'Choice action surface_id must match the AG-UI event surfaceId',
    );
  }

  if (actionType === 'select_option' || actionType === 'choice.select_option') {
    const optionIds = payload['option_ids'];
    const rawOptions = payload['options'];
    if (!isStringArray(optionIds) || optionIds.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'select_option requires a non-empty option_ids array');
    }
    if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
      return fail('INVALID_ACTION_PAYLOAD', 'select_option requires a non-empty options array');
    }
    const options: ChoiceOptionV1[] = [];
    for (const rawOption of rawOptions) {
      const sanitized = parseAndSanitizeAgUiChoiceOption(rawOption);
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
    const note = payload['note'];
    if (note !== undefined && typeof note !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'select_option note must be a string');
    }
    const optionNotes = payload['option_notes'] === undefined ? [] : readChoiceOptionNotes(payload['option_notes']);
    if (optionNotes === null || optionNotes.some(({ option_id }) => !optionIds.includes(option_id))) {
      return fail(
        'INVALID_ACTION_PAYLOAD',
        'select_option option_notes must be { option_id, note } entries of selected options',
      );
    }
    const actionId = payload['actionId'];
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

  if (actionType === 'compare_toggle' || actionType === 'choice.compare_toggle') {
    const optionIds = payload['option_ids'];
    if (!isStringArray(optionIds)) {
      return fail('INVALID_ACTION_PAYLOAD', 'compare_toggle requires an option_ids string array');
    }
    return {
      type: 'compare_toggle',
      surface_id: surfaceId,
      option_ids: [...optionIds],
    };
  }

  if (actionType === 'request_revision' || actionType === 'choice.request_revision') {
    const optionId = payload['option_id'];
    const note = payload['note'];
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

  if (actionType === 'dismiss' || actionType === 'choice.dismiss') {
    const reason = payload['reason'];
    if (reason !== undefined && typeof reason !== 'string') {
      return fail('INVALID_ACTION_PAYLOAD', 'dismiss reason must be a string');
    }
    return reason !== undefined
      ? { type: 'dismiss', surface_id: surfaceId, reason }
      : { type: 'dismiss', surface_id: surfaceId };
  }

  return fail('UNKNOWN_ACTION', `Unsupported AG-UI choice action "${actionType}"`);
}

function parseActionRecord(
  container: Record<string, unknown>,
  fallbackActionType: string | undefined,
  eventType: 'TOOL_CALL_RESULT',
  toolCallId: string | undefined,
  timestamp: number | undefined,
): AgUiParseResult {
  const actionObj = isAgUiPlainObject(container['action'])
    ? container['action']
    : container;

  const surfaceIdCandidates: unknown[] = [
    container['surfaceId'],
    container['surface_id'],
    ...(actionObj !== container ? [actionObj['surfaceId'], actionObj['surface_id']] : []),
  ];
  let resolvedSurfaceId: string | undefined;
  for (const candidate of surfaceIdCandidates) {
    if (candidate === undefined) {
      continue;
    }
    if (!isNonEmptyString(candidate) || isAgUiUnsafeKey(candidate)) {
      return fail('MALFORMED_EVENT', 'AG-UI surface action requires a safe non-empty surfaceId');
    }
    if (resolvedSurfaceId !== undefined && candidate !== resolvedSurfaceId) {
      return fail(
        'INVALID_ACTION_PAYLOAD',
        'AG-UI surfaceId conflicts with nested surfaceId/surface_id',
      );
    }
    resolvedSurfaceId = candidate;
  }

  if (resolvedSurfaceId === undefined) {
    return fail('MALFORMED_EVENT', 'AG-UI surface action requires a safe non-empty surfaceId');
  }
  const rawSurfaceId = resolvedSurfaceId;

  const rawActionType = actionObj['type'] ?? fallbackActionType;
  if (!isNonEmptyString(rawActionType)) {
    return fail('MALFORMED_EVENT', 'AG-UI surface action requires a non-empty action type');
  }

  if (TRIAGE_ACTION_TYPES.has(rawActionType)) {
    const actionOrError = parseTriageAction(rawActionType, actionObj);
    if ('ok' in actionOrError) {
      return actionOrError;
    }
    const parsed: AgUiParsedSurfaceAction = {
      kind: 'triage',
      surfaceId: rawSurfaceId,
      action: actionOrError,
      eventType,
      ...(toolCallId !== undefined ? { toolCallId } : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
    };
    return { ok: true, value: parsed };
  }

  if (CHOICE_ACTION_TYPES.has(rawActionType)) {
    const actionOrError = parseChoiceAction(rawActionType, rawSurfaceId, actionObj);
    if ('ok' in actionOrError) {
      return actionOrError;
    }
    const parsed: AgUiParsedSurfaceAction = {
      kind: 'choice',
      surfaceId: rawSurfaceId,
      action: actionOrError,
      eventType,
      ...(toolCallId !== undefined ? { toolCallId } : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
    };
    return { ok: true, value: parsed };
  }

  return fail('UNKNOWN_ACTION', `Unsupported AG-UI surface action "${rawActionType}"`);
}

export function parseAgUiSurfaceEvent(
  event: unknown,
  options?: AgUiActionParseOptions,
): AgUiParseResult {
  if (!isAgUiPlainObject(event)) {
    return fail('MALFORMED_EVENT', 'AG-UI event must be a plain object');
  }

  if (hasAgUiUnsafeKeysDeep(event)) {
    return fail('UNSAFE_PAYLOAD', 'AG-UI event contains forbidden prototype-pollution keys');
  }

  const eventType = event['type'];
  if (!isNonEmptyString(eventType)) {
    return fail('MALFORMED_EVENT', 'AG-UI event requires a non-empty type');
  }

  let timestamp: number | undefined;
  if (event['timestamp'] !== undefined) {
    const rawTimestamp = event['timestamp'];
    if (
      typeof rawTimestamp !== 'number' ||
      !Number.isFinite(rawTimestamp) ||
      Number.isNaN(new Date(rawTimestamp).getTime())
    ) {
      return fail('MALFORMED_EVENT', 'AG-UI event timestamp must be a valid finite epoch ms number');
    }
    timestamp = rawTimestamp;
  }

  if (eventType === 'STATE_DELTA') {
    const deltaCheck = validateAgUiStateDelta(event);
    if (!deltaCheck.ok) {
      return { ok: false, error: deltaCheck.error };
    }
    return fail('NON_ACTION_EVENT', 'STATE_DELTA is not a surface action event');
  }

  if (eventType === 'CUSTOM') {
    const name = event['name'];
    if (!isNonEmptyString(name)) {
      return fail('MALFORMED_EVENT', 'AG-UI CUSTOM event requires a non-empty name');
    }
    if (name !== AG_UI_ACTION_EVENT_NAME) {
      return fail(
        'UNKNOWN_ACTION',
        `AG-UI CUSTOM event name must be "${AG_UI_ACTION_EVENT_NAME}"`,
      );
    }
    return fail(
      'UNTRUSTED_CUSTOM_EVENT',
      'AG-UI CUSTOM events from the agent stream cannot invoke user actions',
    );
  }

  if (eventType === 'TOOL_CALL_RESULT') {
    const rawContent = event['content'];
    const rawToolCallId = event['toolCallId'];
    if (!isNonEmptyString(rawToolCallId)) {
      return fail(
        'MALFORMED_EVENT',
        'AG-UI TOOL_CALL_RESULT event requires a non-empty toolCallId',
      );
    }
    const toolCallId = rawToolCallId;
    if (!options?.allowedToolCallIds) {
      return fail(
        'UNTRUSTED_TOOL_CALL_RESULT',
        `AG-UI TOOL_CALL_RESULT toolCallId "${toolCallId}" is not in allowedToolCallIds`,
      );
    }
    if (
      typeof options.allowedToolCallIds !== 'function' &&
      !isAllowedToolCallId(toolCallId, options.allowedToolCallIds)
    ) {
      return fail(
        'UNTRUSTED_TOOL_CALL_RESULT',
        `AG-UI TOOL_CALL_RESULT toolCallId "${toolCallId}" is not in allowedToolCallIds`,
      );
    }

    let parsedContent: unknown = rawContent;
    if (typeof rawContent === 'string') {
      try {
        parsedContent = JSON.parse(rawContent) as unknown;
      } catch {
        return fail('MALFORMED_EVENT', 'AG-UI TOOL_CALL_RESULT content is not valid JSON');
      }
      if (hasAgUiUnsafeKeysDeep(parsedContent)) {
        return fail(
          'UNSAFE_PAYLOAD',
          'AG-UI TOOL_CALL_RESULT content contains forbidden prototype-pollution keys',
        );
      }
    }

    if (!isAgUiPlainObject(parsedContent)) {
      return fail(
        'MALFORMED_EVENT',
        'AG-UI TOOL_CALL_RESULT content must decode to a plain object',
      );
    }

    const parsed = parseActionRecord(
      parsedContent,
      undefined,
      'TOOL_CALL_RESULT',
      toolCallId,
      timestamp,
    );
    if (!parsed.ok) {
      return parsed;
    }
    if (!isAllowedToolCallId(toolCallId, options?.allowedToolCallIds, parsed.value.surfaceId)) {
      return fail(
        'UNTRUSTED_TOOL_CALL_RESULT',
        `AG-UI TOOL_CALL_RESULT toolCallId "${toolCallId}" is not bound to surfaceId "${parsed.value.surfaceId}"`,
      );
    }
    return parsed;
  }

  return fail('UNSUPPORTED_EVENT_TYPE', `Unsupported AG-UI event type "${eventType}"`);
}

export function createAgUiActionDispatcher(
  adapter: SurfaceHostAdapterV1<SurfaceActionEnvelopeV1<string, TriageActionV1 | ChoiceActionV1>>,
  options?: AgUiActionParseOptions,
): AgUiActionDispatcher {
  const consumedToolCallIds = new Set<string>();

  return {
    async dispatch(event: unknown): Promise<SurfaceDispatchResultV1> {
      const parsed = parseAgUiSurfaceEvent(event, options);
      if (!parsed.ok) {
        if (
          parsed.error.code === 'UNTRUSTED_CUSTOM_EVENT' &&
          options?.onCustomEvent &&
          isAgUiPlainObject(event) &&
          typeof event['name'] === 'string' &&
          isAgUiPlainObject(event['value'])
        ) {
          const customEvent: AgUiCustomEvent = {
            type: 'CUSTOM',
            name: event['name'],
            value: event['value'],
            ...(typeof event['timestamp'] === 'number' && Number.isFinite(event['timestamp'])
              ? { timestamp: event['timestamp'] }
              : {}),
          };
          await options.onCustomEvent(customEvent);
          return {
            ok: false,
            status: 'ignored',
            error: parsed.error,
          };
        }
        return {
          ok: false,
          status: 'error',
          error: parsed.error,
        };
      }

      if (parsed.value.toolCallId !== undefined) {
        if (consumedToolCallIds.has(parsed.value.toolCallId)) {
          return {
            ok: false,
            status: 'error',
            error: {
              code: 'UNTRUSTED_TOOL_CALL_RESULT',
              message: `AG-UI TOOL_CALL_RESULT toolCallId "${parsed.value.toolCallId}" has already been consumed`,
            },
          };
        }
        consumedToolCallIds.add(parsed.value.toolCallId);
      }

      const metadata: Record<string, unknown> = {
        eventType: parsed.value.eventType,
      };
      if (parsed.value.toolCallId !== undefined) {
        metadata['toolCallId'] = parsed.value.toolCallId;
      }

      const actionId =
        'actionId' in parsed.value.action && typeof parsed.value.action.actionId === 'string'
          ? parsed.value.action.actionId
          : undefined;

      const envelope = createSurfaceActionEnvelope<string, TriageActionV1 | ChoiceActionV1>({
        surfaceId: parsed.value.surfaceId,
        type: `${parsed.value.kind}.${parsed.value.action.type}`,
        payload: parsed.value.action,
        source: AG_UI_PROTOCOL_ID,
        metadata,
        ...(actionId !== undefined ? { actionId } : {}),
        ...(parsed.value.timestamp !== undefined
          ? { timestamp: new Date(parsed.value.timestamp).toISOString() }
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
