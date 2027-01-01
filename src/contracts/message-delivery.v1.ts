// Canonical v1 contract (spec 1.1.0) for user-message delivery states, transition events,
// and race-free transcript ordering (schema: `agent-foundry.message-delivery.v1`).

export const MESSAGE_DELIVERY_SCHEMA_VERSION_V1 = 'agent-foundry.message-delivery.v1' as const;
export type MessageDeliverySchemaVersionV1 = typeof MESSAGE_DELIVERY_SCHEMA_VERSION_V1;

export const MESSAGE_DELIVERY_CONTRACT_VERSION_V1 = '1.1.0' as const;

export const DELIVERY_STATES_V1 = Object.freeze([
  'sending',
  'queued',
  'steering',
  'committed',
  'failed',
] as const);

export type DeliveryStateV1 = (typeof DELIVERY_STATES_V1)[number];

export const ALLOWED_DELIVERY_TRANSITIONS_V1: Readonly<
  Record<DeliveryStateV1 | 'null', readonly DeliveryStateV1[]>
> = Object.freeze({
  null: Object.freeze(['sending'] as const),
  sending: Object.freeze(['queued', 'steering', 'committed', 'failed'] as const),
  queued: Object.freeze(['steering', 'committed', 'failed'] as const),
  steering: Object.freeze(['committed', 'queued'] as const),
  failed: Object.freeze(['sending'] as const),
  committed: Object.freeze([] as const),
});

const DELIVERY_STATE_SET = new Set<string>(DELIVERY_STATES_V1);

const ENVELOPE_REQUIRED_KEYS = [
  'schemaVersion',
  'clientMessageId',
  'messageId',
  'deliveryState',
  'boundRunId',
  'sequenceOrdinal',
  'queuePosition',
  'failureReason',
  'updatedAt',
] as const;

const ENVELOPE_OPTIONAL_KEYS = ['consumedByModelStep'] as const;

const EVENT_KEYS = [
  'schemaVersion',
  'eventId',
  'clientMessageId',
  'messageId',
  'fromState',
  'toState',
  'occurredAt',
  'envelope',
] as const;

const NON_WHITESPACE_RE = /\S/;
// RFC 3339 date-time with mandatory timezone designator (`Z`/`z` or `±HH:MM`).
// Captures YYYY, MM, DD for strict calendar-date validation (no leap seconds `:60`).
const RFC3339_DATE_TIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

interface MessageDeliveryEnvelopeBaseV1 {
  readonly schemaVersion: MessageDeliverySchemaVersionV1;
  readonly clientMessageId: string;
  readonly updatedAt: string;
}

export interface SendingDeliveryEnvelopeV1 extends MessageDeliveryEnvelopeBaseV1 {
  readonly deliveryState: 'sending';
  readonly messageId: null;
  readonly boundRunId: null;
  readonly sequenceOrdinal: null;
  readonly queuePosition: null;
  readonly failureReason: null;
  readonly consumedByModelStep?: null;
}

export interface QueuedDeliveryEnvelopeV1 extends MessageDeliveryEnvelopeBaseV1 {
  readonly deliveryState: 'queued';
  readonly messageId: string;
  readonly boundRunId: null;
  readonly sequenceOrdinal: null;
  readonly queuePosition: number;
  readonly failureReason: null;
  readonly consumedByModelStep?: null;
}

export interface SteeringDeliveryEnvelopeV1 extends MessageDeliveryEnvelopeBaseV1 {
  readonly deliveryState: 'steering';
  readonly messageId: string;
  readonly boundRunId: string;
  readonly sequenceOrdinal: number;
  readonly queuePosition: null;
  readonly failureReason: null;
  readonly consumedByModelStep?: string | null;
}

export interface CommittedDeliveryEnvelopeV1 extends MessageDeliveryEnvelopeBaseV1 {
  readonly deliveryState: 'committed';
  readonly messageId: string;
  readonly boundRunId: string;
  readonly sequenceOrdinal: number;
  readonly queuePosition: null;
  readonly failureReason: null;
  readonly consumedByModelStep?: string | null;
}

export interface FailedDeliveryEnvelopeV1 extends MessageDeliveryEnvelopeBaseV1 {
  readonly deliveryState: 'failed';
  readonly messageId: string | null;
  readonly boundRunId: null;
  readonly sequenceOrdinal: null;
  readonly queuePosition: null;
  readonly failureReason: string;
  readonly consumedByModelStep?: null;
}

export type MessageDeliveryEnvelopeV1 =
  | SendingDeliveryEnvelopeV1
  | QueuedDeliveryEnvelopeV1
  | SteeringDeliveryEnvelopeV1
  | CommittedDeliveryEnvelopeV1
  | FailedDeliveryEnvelopeV1;

export interface DeliveryTransitionEventV1 {
  readonly schemaVersion: MessageDeliverySchemaVersionV1;
  readonly eventId: string;
  readonly clientMessageId: string;
  readonly messageId: string | null;
  readonly fromState: DeliveryStateV1 | null;
  readonly toState: DeliveryStateV1;
  readonly occurredAt: string;
  readonly envelope: MessageDeliveryEnvelopeV1;
}

export type DeliveryValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && NON_WHITESPACE_RE.test(value);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isRfc3339DateTime(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = RFC3339_DATE_TIME_RE.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const maxDay = month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month] ?? 0);
  return day >= 1 && day <= maxDay;
}

function formatUnexpectedValue(value: unknown): string {
  if (typeof value === 'string') {
    return `"${value}"`;
  }
  if (value === null) {
    return 'null';
  }
  return `<${typeof value}>`;
}

/**
 * Validates a zero-based monotonic integer representable safely in IEEE-754 JSON numbers
 * (`0..Number.MAX_SAFE_INTEGER`). The wire schema allows uint64 (`0..18446744073709551615`),
 * and values above `Number.MAX_SAFE_INTEGER` are rejected to avoid JSON precision loss.
 */
function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isQueuePositionNumber(value: unknown): value is number {
  return isSafeNonNegativeInteger(value) && value >= 1;
}

function checkExactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  label: string,
  optional: readonly string[] = [],
): string | null {
  const allowedSet = new Set([...required, ...optional]);
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      return `${label}: missing required property "${key}"`;
    }
  }
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      return `${label}: unexpected property "${key}"`;
    }
  }
  return null;
}

export function isDeliveryStateV1(value: unknown): value is DeliveryStateV1 {
  return typeof value === 'string' && DELIVERY_STATE_SET.has(value);
}

export function isBoundDeliveryStateV1(
  state: DeliveryStateV1,
): state is 'steering' | 'committed' {
  return state === 'steering' || state === 'committed';
}

export function isAllowedDeliveryTransitionV1(
  fromState: DeliveryStateV1 | null,
  toState: DeliveryStateV1,
): boolean {
  if (fromState !== null && !isDeliveryStateV1(fromState)) {
    return false;
  }
  if (!isDeliveryStateV1(toState)) {
    return false;
  }
  const key = fromState === null ? 'null' : fromState;
  const allowed = ALLOWED_DELIVERY_TRANSITIONS_V1[key];
  return allowed.includes(toState);
}

/**
 * Compare two bound delivery envelopes strictly by `sequenceOrdinal` ascending
 * to maintain race-free, zero-jump transcript ordering.
 */
export function compareBoundDeliveriesV1(
  a: SteeringDeliveryEnvelopeV1 | CommittedDeliveryEnvelopeV1,
  b: SteeringDeliveryEnvelopeV1 | CommittedDeliveryEnvelopeV1,
): number {
  return a.sequenceOrdinal - b.sequenceOrdinal;
}

export function validateMessageDeliveryEnvelopeV1(
  value: unknown,
): DeliveryValidationResult<MessageDeliveryEnvelopeV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'envelope: expected an object' };
  }

  const keyErr = checkExactKeys(value, ENVELOPE_REQUIRED_KEYS, 'envelope', ENVELOPE_OPTIONAL_KEYS);
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }

  if (value.schemaVersion !== MESSAGE_DELIVERY_SCHEMA_VERSION_V1) {
    return {
      ok: false,
      error: `envelope: schemaVersion must be "${MESSAGE_DELIVERY_SCHEMA_VERSION_V1}"`,
    };
  }

  if (!isNonEmptyString(value.clientMessageId)) {
    return { ok: false, error: 'envelope: clientMessageId must be a non-empty string' };
  }

  if (!isRfc3339DateTime(value.updatedAt)) {
    return { ok: false, error: 'envelope: updatedAt must be an RFC 3339 date-time string' };
  }

  if (!isDeliveryStateV1(value.deliveryState)) {
    return {
      ok: false,
      error: `envelope: unknown deliveryState ${formatUnexpectedValue(value.deliveryState)}`,
    };
  }

  const hasConsumedByModelStep = Object.prototype.hasOwnProperty.call(
    value,
    'consumedByModelStep',
  );
  const {
    deliveryState,
    messageId,
    boundRunId,
    sequenceOrdinal,
    queuePosition,
    failureReason,
    consumedByModelStep,
  } = value;

  switch (deliveryState) {
    case 'sending':
      if (messageId !== null) {
        return { ok: false, error: 'envelope: sending requires messageId to be null' };
      }
      if (boundRunId !== null) {
        return { ok: false, error: 'envelope: sending requires boundRunId to be null' };
      }
      if (sequenceOrdinal !== null) {
        return { ok: false, error: 'envelope: sending requires sequenceOrdinal to be null' };
      }
      if (queuePosition !== null) {
        return { ok: false, error: 'envelope: sending requires queuePosition to be null' };
      }
      if (failureReason !== null) {
        return { ok: false, error: 'envelope: sending requires failureReason to be null' };
      }
      if (hasConsumedByModelStep && consumedByModelStep !== null) {
        return {
          ok: false,
          error: 'envelope: sending requires consumedByModelStep to be null or omitted',
        };
      }
      break;

    case 'queued':
      if (!isNonEmptyString(messageId)) {
        return { ok: false, error: 'envelope: queued requires non-empty string messageId' };
      }
      if (boundRunId !== null) {
        return { ok: false, error: 'envelope: queued requires boundRunId to be null' };
      }
      if (sequenceOrdinal !== null) {
        return { ok: false, error: 'envelope: queued requires sequenceOrdinal to be null' };
      }
      if (!isQueuePositionNumber(queuePosition)) {
        return {
          ok: false,
          error: 'envelope: queued requires safe integer queuePosition >= 1 (<= Number.MAX_SAFE_INTEGER)',
        };
      }
      if (failureReason !== null) {
        return { ok: false, error: 'envelope: queued requires failureReason to be null' };
      }
      if (hasConsumedByModelStep && consumedByModelStep !== null) {
        return {
          ok: false,
          error: 'envelope: queued requires consumedByModelStep to be null or omitted',
        };
      }
      break;

    case 'steering':
    case 'committed':
      if (!isNonEmptyString(messageId)) {
        return {
          ok: false,
          error: `envelope: ${deliveryState} requires non-empty string messageId`,
        };
      }
      if (!isNonEmptyString(boundRunId)) {
        return {
          ok: false,
          error: `envelope: ${deliveryState} requires non-empty string boundRunId`,
        };
      }
      if (!isSafeNonNegativeInteger(sequenceOrdinal)) {
        return {
          ok: false,
          error: `envelope: ${deliveryState} requires safe integer sequenceOrdinal >= 0 (<= Number.MAX_SAFE_INTEGER)`,
        };
      }
      if (queuePosition !== null) {
        return { ok: false, error: `envelope: ${deliveryState} requires queuePosition to be null` };
      }
      if (failureReason !== null) {
        return { ok: false, error: `envelope: ${deliveryState} requires failureReason to be null` };
      }
      if (
        hasConsumedByModelStep &&
        consumedByModelStep !== null &&
        !isNonEmptyString(consumedByModelStep)
      ) {
        return {
          ok: false,
          error: `envelope: ${deliveryState} requires consumedByModelStep to be null or a non-empty string`,
        };
      }
      break;

    case 'failed':
      if (messageId !== null && !isNonEmptyString(messageId)) {
        return {
          ok: false,
          error: 'envelope: failed requires messageId to be null or a non-empty string',
        };
      }
      if (boundRunId !== null) {
        return { ok: false, error: 'envelope: failed requires boundRunId to be null' };
      }
      if (sequenceOrdinal !== null) {
        return { ok: false, error: 'envelope: failed requires sequenceOrdinal to be null' };
      }
      if (queuePosition !== null) {
        return { ok: false, error: 'envelope: failed requires queuePosition to be null' };
      }
      if (!isNonEmptyString(failureReason)) {
        return { ok: false, error: 'envelope: failed requires non-empty string failureReason' };
      }
      if (hasConsumedByModelStep && consumedByModelStep !== null) {
        return {
          ok: false,
          error: 'envelope: failed requires consumedByModelStep to be null or omitted',
        };
      }
      break;
  }

  return { ok: true, value: value as unknown as MessageDeliveryEnvelopeV1 };
}

export function parseMessageDeliveryEnvelopeV1(value: unknown): MessageDeliveryEnvelopeV1 {
  const result = validateMessageDeliveryEnvelopeV1(value);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}

export function validateDeliveryTransitionEventV1(
  value: unknown,
): DeliveryValidationResult<DeliveryTransitionEventV1> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'event: expected an object' };
  }

  const keyErr = checkExactKeys(value, EVENT_KEYS, 'event');
  if (keyErr !== null) {
    return { ok: false, error: keyErr };
  }

  if (value.schemaVersion !== MESSAGE_DELIVERY_SCHEMA_VERSION_V1) {
    return {
      ok: false,
      error: `event: schemaVersion must be "${MESSAGE_DELIVERY_SCHEMA_VERSION_V1}"`,
    };
  }

  if (!isNonEmptyString(value.eventId)) {
    return { ok: false, error: 'event: eventId must be a non-empty string' };
  }

  if (!isNonEmptyString(value.clientMessageId)) {
    return { ok: false, error: 'event: clientMessageId must be a non-empty string' };
  }

  if (value.messageId !== null && !isNonEmptyString(value.messageId)) {
    return { ok: false, error: 'event: messageId must be null or a non-empty string' };
  }

  if (value.fromState !== null && !isDeliveryStateV1(value.fromState)) {
    return {
      ok: false,
      error: `event: unknown fromState ${formatUnexpectedValue(value.fromState)}`,
    };
  }

  if (!isDeliveryStateV1(value.toState)) {
    return {
      ok: false,
      error: `event: unknown toState ${formatUnexpectedValue(value.toState)}`,
    };
  }

  if (!isRfc3339DateTime(value.occurredAt)) {
    return { ok: false, error: 'event: occurredAt must be an RFC 3339 date-time string' };
  }

  if (!isAllowedDeliveryTransitionV1(value.fromState, value.toState)) {
    return {
      ok: false,
      error: `event: forbidden transition ${String(value.fromState)} -> ${value.toState}`,
    };
  }

  const envelopeResult = validateMessageDeliveryEnvelopeV1(value.envelope);
  if (!envelopeResult.ok) {
    return { ok: false, error: `event: invalid ${envelopeResult.error}` };
  }

  const envelope = envelopeResult.value;
  if (envelope.deliveryState !== value.toState) {
    return {
      ok: false,
      error: `event: envelope.deliveryState "${envelope.deliveryState}" does not match toState "${value.toState}"`,
    };
  }

  if (envelope.clientMessageId !== value.clientMessageId) {
    return {
      ok: false,
      error: 'event: envelope.clientMessageId does not match clientMessageId',
    };
  }

  if (envelope.messageId !== value.messageId) {
    return {
      ok: false,
      error: 'event: envelope.messageId does not match messageId',
    };
  }

  // Zero-dropped-steer invariant (1.1.0): steering -> committed requires a
  // non-empty consumedByModelStep watermark.
  if (
    value.fromState === 'steering' &&
    value.toState === 'committed' &&
    !isNonEmptyString(envelope.consumedByModelStep)
  ) {
    return {
      ok: false,
      error: 'event: steering -> committed requires non-empty envelope.consumedByModelStep',
    };
  }

  return { ok: true, value: value as unknown as DeliveryTransitionEventV1 };
}

export function parseDeliveryTransitionEventV1(value: unknown): DeliveryTransitionEventV1 {
  const result = validateDeliveryTransitionEventV1(value);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}
