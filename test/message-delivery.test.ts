import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ALLOWED_DELIVERY_TRANSITIONS_V1,
  DELIVERY_STATES_V1,
  MESSAGE_DELIVERY_CONTRACT_VERSION_V1,
  MESSAGE_DELIVERY_SCHEMA_VERSION_V1,
  compareBoundDeliveriesV1,
  isAllowedDeliveryTransitionV1,
  isBoundDeliveryStateV1,
  isDeliveryStateV1,
  parseDeliveryTransitionEventV1,
  parseMessageDeliveryEnvelopeV1,
  validateDeliveryTransitionEventV1,
  validateMessageDeliveryEnvelopeV1,
  type CommittedDeliveryEnvelopeV1,
  type DeliveryStateV1,
  type SteeringDeliveryEnvelopeV1,
} from '../src/contracts/message-delivery.v1.js';
import { resolveStatusMeta } from '../src/web/statuses.js';

// Canonical fixtures aligned 1:1 with `agent-foundry.message-delivery.v1`.
const VALID_ENVELOPES = {
  sending: {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9example0001',
    messageId: null,
    deliveryState: 'sending',
    boundRunId: null,
    sequenceOrdinal: null,
    queuePosition: null,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:00Z',
  },
  queued: {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9example0002',
    messageId: 'msg_01j9example0002',
    deliveryState: 'queued',
    boundRunId: null,
    sequenceOrdinal: null,
    queuePosition: 1,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:01Z',
  },
  steering: {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9example0003',
    messageId: 'msg_01j9example0003',
    deliveryState: 'steering',
    boundRunId: 'run_01j9example0003',
    sequenceOrdinal: 7,
    queuePosition: null,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:02Z',
  },
  committed: {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9example0004',
    messageId: 'msg_01j9example0004',
    deliveryState: 'committed',
    boundRunId: 'run_01j9example0004',
    sequenceOrdinal: 42,
    queuePosition: null,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:03Z',
  },
  failed: {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9example0005',
    messageId: null,
    deliveryState: 'failed',
    boundRunId: null,
    sequenceOrdinal: null,
    queuePosition: null,
    failureReason: 'Transport timeout before server acknowledgement.',
    updatedAt: '2026-12-26T00:00:04Z',
  },
} as const;

const INVALID_ENVELOPES = {
  'committed-missing-ordinal': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9invalid0002',
    messageId: 'msg_01j9invalid0002',
    deliveryState: 'committed',
    boundRunId: 'run_01j9invalid0002',
    sequenceOrdinal: null,
    queuePosition: null,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:06Z',
  },
  'failed-missing-reason': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9invalid0003',
    messageId: null,
    deliveryState: 'failed',
    boundRunId: null,
    sequenceOrdinal: null,
    queuePosition: null,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:07Z',
  },
  'queued-with-bound-run': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9invalid0001',
    messageId: 'msg_01j9invalid0001',
    deliveryState: 'queued',
    boundRunId: 'run_01j9invalid0001',
    sequenceOrdinal: null,
    queuePosition: 1,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:05Z',
  },
  'sending-with-queue-position': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9invalid0004',
    messageId: null,
    deliveryState: 'sending',
    boundRunId: null,
    sequenceOrdinal: null,
    queuePosition: 1,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:08Z',
  },
  'unknown-state': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    clientMessageId: 'cmsg_01j9invalid0005',
    messageId: 'msg_01j9invalid0005',
    deliveryState: 'pending',
    boundRunId: null,
    sequenceOrdinal: null,
    queuePosition: null,
    failureReason: null,
    updatedAt: '2026-12-26T00:00:09Z',
  },
} as const;

const VALID_EVENTS = {
  'initial-to-sending': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9example0001',
    clientMessageId: 'cmsg_01j9example0001',
    messageId: null,
    fromState: null,
    toState: 'sending',
    occurredAt: '2026-12-26T00:00:00Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9example0001',
      messageId: null,
      deliveryState: 'sending',
      boundRunId: null,
      sequenceOrdinal: null,
      queuePosition: null,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:00Z',
    },
  },
  'queued-to-steering': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9example0002',
    clientMessageId: 'cmsg_01j9example0002',
    messageId: 'msg_01j9example0002',
    fromState: 'queued',
    toState: 'steering',
    occurredAt: '2026-12-26T00:00:02Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9example0002',
      messageId: 'msg_01j9example0002',
      deliveryState: 'steering',
      boundRunId: 'run_01j9example0001',
      sequenceOrdinal: 12,
      queuePosition: null,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:02Z',
    },
  },
  'steering-to-committed': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9example0003',
    clientMessageId: 'cmsg_01j9example0002',
    messageId: 'msg_01j9example0002',
    fromState: 'steering',
    toState: 'committed',
    occurredAt: '2026-12-26T00:00:05Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9example0002',
      messageId: 'msg_01j9example0002',
      deliveryState: 'committed',
      boundRunId: 'run_01j9example0001',
      sequenceOrdinal: 12,
      queuePosition: null,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:05Z',
      consumedByModelStep: 'step_1',
    },
  },
  'steering-to-queued': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9example0004',
    clientMessageId: 'cmsg_01j9example0003',
    messageId: 'msg_01j9example0003',
    fromState: 'steering',
    toState: 'queued',
    occurredAt: '2026-12-26T00:00:06Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9example0003',
      messageId: 'msg_01j9example0003',
      deliveryState: 'queued',
      boundRunId: null,
      sequenceOrdinal: null,
      queuePosition: 1,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:06Z',
    },
  },
} as const;

const INVALID_EVENTS = {
  'committed-to-queued': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9invalid0001',
    clientMessageId: 'cmsg_01j9invalid0001',
    messageId: 'msg_01j9invalid0001',
    fromState: 'committed',
    toState: 'queued',
    occurredAt: '2026-12-26T00:00:10Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9invalid0001',
      messageId: 'msg_01j9invalid0001',
      deliveryState: 'queued',
      boundRunId: null,
      sequenceOrdinal: null,
      queuePosition: 1,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:10Z',
    },
  },
  'failed-to-committed': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9invalid0003',
    clientMessageId: 'cmsg_01j9invalid0003',
    messageId: 'msg_01j9invalid0003',
    fromState: 'failed',
    toState: 'committed',
    occurredAt: '2026-12-26T00:00:12Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9invalid0003',
      messageId: 'msg_01j9invalid0003',
      deliveryState: 'committed',
      boundRunId: 'run_01j9invalid0003',
      sequenceOrdinal: 100,
      queuePosition: null,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:12Z',
    },
  },
  'to-state-envelope-mismatch': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9invalid0002',
    clientMessageId: 'cmsg_01j9invalid0002',
    messageId: 'msg_01j9invalid0002',
    fromState: 'sending',
    toState: 'queued',
    occurredAt: '2026-12-26T00:00:11Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9invalid0002',
      messageId: 'msg_01j9invalid0002',
      deliveryState: 'committed',
      boundRunId: 'run_01j9invalid0002',
      sequenceOrdinal: 99,
      queuePosition: null,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:11Z',
    },
  },
  'steering-to-committed-without-watermark': {
    schemaVersion: 'agent-foundry.message-delivery.v1',
    eventId: 'evt_01j9invalid0014',
    clientMessageId: 'cmsg_01j9invalid0014',
    messageId: 'msg_01j9invalid0014',
    fromState: 'steering',
    toState: 'committed',
    occurredAt: '2026-12-26T00:00:05Z',
    envelope: {
      schemaVersion: 'agent-foundry.message-delivery.v1',
      clientMessageId: 'cmsg_01j9invalid0014',
      messageId: 'msg_01j9invalid0014',
      deliveryState: 'committed',
      boundRunId: 'run_01j9invalid0014',
      sequenceOrdinal: 12,
      queuePosition: null,
      failureReason: null,
      updatedAt: '2026-12-26T00:00:05Z',
    },
  },
} as const;

describe('agent-foundry.message-delivery.v1 contract alignment', () => {
  it('exports the canonical schema version, contract version 1.1.0, and five delivery states', () => {
    expect(MESSAGE_DELIVERY_SCHEMA_VERSION_V1).toBe('agent-foundry.message-delivery.v1');
    expect(MESSAGE_DELIVERY_CONTRACT_VERSION_V1).toBe('1.1.0');
    expect(DELIVERY_STATES_V1).toEqual([
      'sending',
      'queued',
      'steering',
      'committed',
      'failed',
    ]);
    for (const state of DELIVERY_STATES_V1) {
      expect(isDeliveryStateV1(state)).toBe(true);
    }
    expect(isDeliveryStateV1('pending')).toBe(false);
    expect(isBoundDeliveryStateV1('steering')).toBe(true);
    expect(isBoundDeliveryStateV1('committed')).toBe(true);
    expect(isBoundDeliveryStateV1('sending')).toBe(false);
    expect(isBoundDeliveryStateV1('queued')).toBe(false);
    expect(isBoundDeliveryStateV1('failed')).toBe(false);
  });

  it('validates all canonical valid envelope fixtures', () => {
    for (const [name, fixture] of Object.entries(VALID_ENVELOPES)) {
      const result = validateMessageDeliveryEnvelopeV1(fixture);
      expect(result.ok, `Expected ${name} to be valid`).toBe(true);
      expect(parseMessageDeliveryEnvelopeV1(fixture)).toEqual(fixture);
    }
    // Also allows non-null messageId on failed envelopes.
    const failedWithId = { ...VALID_ENVELOPES.failed, messageId: 'msg_01j9example0005' };
    expect(validateMessageDeliveryEnvelopeV1(failedWithId).ok).toBe(true);
  });

  it('rejects all canonical invalid envelope fixtures and edge cases', () => {
    for (const [name, fixture] of Object.entries(INVALID_ENVELOPES)) {
      const result = validateMessageDeliveryEnvelopeV1(fixture);
      expect(result.ok, `Expected ${name} to be invalid`).toBe(false);
      expect(() => parseMessageDeliveryEnvelopeV1(fixture)).toThrow();
    }

    // Extra property rejected
    expect(
      validateMessageDeliveryEnvelopeV1({ ...VALID_ENVELOPES.sending, extra: true }).ok,
    ).toBe(false);

    // Missing property rejected
    const { updatedAt: _omitted, ...missingUpdatedAt } = VALID_ENVELOPES.sending;
    expect(validateMessageDeliveryEnvelopeV1(missingUpdatedAt).ok).toBe(false);

    // Whitespace-only clientMessageId rejected
    expect(
      validateMessageDeliveryEnvelopeV1({ ...VALID_ENVELOPES.sending, clientMessageId: '   ' }).ok,
    ).toBe(false);

    // Invalid RFC 3339 timestamps rejected (missing tz, impossible calendar dates, leap seconds)
    for (const badTs of [
      '2026-12-26T00:00:00',
      '2026-02-29T00:00:00Z',
      '1900-02-29T00:00:00Z',
      '2026-02-30T00:00:00Z',
      '2026-02-31T00:00:00+07:00',
      '2026-04-31T00:00:00Z',
      '2026-12-26T23:59:60Z',
    ]) {
      expect(
        validateMessageDeliveryEnvelopeV1({
          ...VALID_ENVELOPES.sending,
          updatedAt: badTs,
        }).ok,
        `Expected envelope updatedAt "${badTs}" to be rejected`,
      ).toBe(false);
    }

    // Valid leap-day RFC 3339 timestamps accepted
    for (const goodTs of ['2024-02-29T00:00:00Z', '2000-02-29T23:59:59+07:00']) {
      expect(
        validateMessageDeliveryEnvelopeV1({
          ...VALID_ENVELOPES.sending,
          updatedAt: goodTs,
        }).ok,
        `Expected envelope updatedAt "${goodTs}" to be accepted`,
      ).toBe(true);
    }

    // Hostile non-primitive deliveryState must return { ok: false }, never throw
    const hostileObj = JSON.parse('{"toString":1,"valueOf":1}');
    const hostileEnvResult = validateMessageDeliveryEnvelopeV1({
      ...VALID_ENVELOPES.sending,
      deliveryState: hostileObj,
    });
    expect(hostileEnvResult.ok).toBe(false);
    if (!hostileEnvResult.ok) {
      expect(hostileEnvResult.error).toContain('<object>');
    }

    // queuePosition must be safe integer >= 1
    expect(
      validateMessageDeliveryEnvelopeV1({ ...VALID_ENVELOPES.queued, queuePosition: 0 }).ok,
    ).toBe(false);
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.queued,
        queuePosition: Number.MAX_SAFE_INTEGER,
      }).ok,
    ).toBe(true);
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.queued,
        queuePosition: Number.MAX_SAFE_INTEGER + 1,
      }).ok,
    ).toBe(false);

    // sequenceOrdinal must be safe integer >= 0
    expect(
      validateMessageDeliveryEnvelopeV1({ ...VALID_ENVELOPES.committed, sequenceOrdinal: -1 }).ok,
    ).toBe(false);
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.committed,
        sequenceOrdinal: Number.MAX_SAFE_INTEGER,
      }).ok,
    ).toBe(true);
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.committed,
        sequenceOrdinal: Number.MAX_SAFE_INTEGER + 1,
      }).ok,
    ).toBe(false);
  });

  it('validates all canonical valid transition event fixtures', () => {
    for (const [name, fixture] of Object.entries(VALID_EVENTS)) {
      const result = validateDeliveryTransitionEventV1(fixture);
      expect(result.ok, `Expected ${name} to be valid`).toBe(true);
      expect(parseDeliveryTransitionEventV1(fixture)).toEqual(fixture);
    }
  });

  it('rejects all canonical invalid transition event fixtures and sibling mismatches', () => {
    for (const [name, fixture] of Object.entries(INVALID_EVENTS)) {
      const result = validateDeliveryTransitionEventV1(fixture);
      expect(result.ok, `Expected ${name} to be invalid`).toBe(false);
      expect(() => parseDeliveryTransitionEventV1(fixture)).toThrow();
    }

    // Sibling clientMessageId mismatch
    expect(
      validateDeliveryTransitionEventV1({
        ...VALID_EVENTS['queued-to-steering'],
        clientMessageId: 'cmsg_different',
      }).ok,
    ).toBe(false);

    // Sibling messageId mismatch
    expect(
      validateDeliveryTransitionEventV1({
        ...VALID_EVENTS['queued-to-steering'],
        messageId: 'msg_different',
      }).ok,
    ).toBe(false);

    // Impossible calendar dates rejected on occurredAt
    expect(
      validateDeliveryTransitionEventV1({
        ...VALID_EVENTS['initial-to-sending'],
        occurredAt: '2026-02-29T00:00:00Z',
      }).ok,
    ).toBe(false);

    // Hostile non-primitive fromState and toState must return { ok: false }, never throw
    const hostileObj = JSON.parse('{"toString":1,"valueOf":1}');
    const hostileFromResult = validateDeliveryTransitionEventV1({
      ...VALID_EVENTS['queued-to-steering'],
      fromState: hostileObj,
    });
    expect(hostileFromResult.ok).toBe(false);
    if (!hostileFromResult.ok) {
      expect(hostileFromResult.error).toContain('<object>');
    }

    const hostileToResult = validateDeliveryTransitionEventV1({
      ...VALID_EVENTS['queued-to-steering'],
      toState: hostileObj,
    });
    expect(hostileToResult.ok).toBe(false);
    if (!hostileToResult.ok) {
      expect(hostileToResult.error).toContain('<object>');
    }
  });

  it('matches the complete canonical transition matrix and freezes transition tables', () => {
    const expectedMatrix: Record<DeliveryStateV1 | 'null', readonly DeliveryStateV1[]> = {
      null: ['sending'],
      sending: ['queued', 'steering', 'committed', 'failed'],
      queued: ['steering', 'committed', 'failed'],
      steering: ['committed', 'queued'],
      failed: ['sending'],
      committed: [],
    };
    const allFrom: readonly (DeliveryStateV1 | null)[] = [null, ...DELIVERY_STATES_V1];
    for (const from of allFrom) {
      const key = from === null ? 'null' : from;
      const expected = new Set(expectedMatrix[key]);
      for (const to of DELIVERY_STATES_V1) {
        expect(isAllowedDeliveryTransitionV1(from, to), `${key} -> ${to}`).toBe(
          expected.has(to),
        );
      }
    }

    // Prototype/untyped keys return false without throwing
    expect(isAllowedDeliveryTransitionV1('constructor' as unknown as DeliveryStateV1, 'sending')).toBe(
      false,
    );
    expect(isAllowedDeliveryTransitionV1('__proto__' as unknown as DeliveryStateV1, 'sending')).toBe(
      false,
    );
    expect(isAllowedDeliveryTransitionV1('sending', 'constructor' as unknown as DeliveryStateV1)).toBe(
      false,
    );

    // Runtime immutability
    expect(Object.isFrozen(DELIVERY_STATES_V1)).toBe(true);
    expect(Object.isFrozen(ALLOWED_DELIVERY_TRANSITIONS_V1)).toBe(true);
    for (const list of Object.values(ALLOWED_DELIVERY_TRANSITIONS_V1)) {
      expect(Object.isFrozen(list)).toBe(true);
    }
  });

  it('sorts bound messages strictly by sequenceOrdinal ascending', () => {
    const steering: SteeringDeliveryEnvelopeV1 = { ...VALID_ENVELOPES.steering, sequenceOrdinal: 12 };
    const committedLow: CommittedDeliveryEnvelopeV1 = {
      ...VALID_ENVELOPES.committed,
      sequenceOrdinal: 3,
    };
    const committedHigh: CommittedDeliveryEnvelopeV1 = {
      ...VALID_ENVELOPES.committed,
      sequenceOrdinal: 42,
    };
    const ordered = [committedHigh, steering, committedLow].sort(compareBoundDeliveriesV1);
    expect(ordered.map((m) => m.sequenceOrdinal)).toEqual([3, 12, 42]);
  });

  it('validates 1.1.0 consumedByModelStep watermark rules and 1.0.0 backwards compatibility', () => {
    // 1.1.0: steering and committed accept non-empty consumedByModelStep or null
    const steeringWithWatermark = {
      ...VALID_ENVELOPES.steering,
      consumedByModelStep: 'step_1',
    };
    const committedWithWatermark = {
      ...VALID_ENVELOPES.committed,
      consumedByModelStep: 'step_2',
    };
    expect(validateMessageDeliveryEnvelopeV1(steeringWithWatermark).ok).toBe(true);
    expect(validateMessageDeliveryEnvelopeV1(committedWithWatermark).ok).toBe(true);
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.steering,
        consumedByModelStep: null,
      }).ok,
    ).toBe(true);
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.committed,
        consumedByModelStep: null,
      }).ok,
    ).toBe(true);

    // 1.0.0 compatibility: omitting consumedByModelStep remains valid on envelopes
    expect(validateMessageDeliveryEnvelopeV1(VALID_ENVELOPES.steering).ok).toBe(true);
    expect(validateMessageDeliveryEnvelopeV1(VALID_ENVELOPES.committed).ok).toBe(true);

    // Non-bound states may omit or set null, but reject non-null consumedByModelStep
    for (const state of ['sending', 'queued', 'failed'] as const) {
      expect(
        validateMessageDeliveryEnvelopeV1({
          ...VALID_ENVELOPES[state],
          consumedByModelStep: null,
        }).ok,
        `Expected ${state} with null consumedByModelStep to be valid`,
      ).toBe(true);
      expect(
        validateMessageDeliveryEnvelopeV1({
          ...VALID_ENVELOPES[state],
          consumedByModelStep: 'step_1',
        }).ok,
        `Expected ${state} with non-null consumedByModelStep to be invalid`,
      ).toBe(false);
    }

    // Blank/whitespace consumedByModelStep rejected on steering and committed
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.steering,
        consumedByModelStep: '   ',
      }).ok,
    ).toBe(false);
    expect(
      validateMessageDeliveryEnvelopeV1({
        ...VALID_ENVELOPES.committed,
        consumedByModelStep: '',
      }).ok,
    ).toBe(false);

    // steering -> committed with null or blank watermark rejected
    expect(
      validateDeliveryTransitionEventV1({
        ...VALID_EVENTS['steering-to-committed'],
        envelope: {
          ...VALID_EVENTS['steering-to-committed'].envelope,
          consumedByModelStep: null,
        },
      }).ok,
    ).toBe(false);
    expect(
      validateDeliveryTransitionEventV1({
        ...VALID_EVENTS['steering-to-committed'],
        envelope: {
          ...VALID_EVENTS['steering-to-committed'].envelope,
          consumedByModelStep: '   ',
        },
      }).ok,
    ).toBe(false);
  });

  it('matches shared vectors/message-delivery.json parity fixtures', () => {
    const raw = readFileSync(resolve(import.meta.dirname, '../vectors/message-delivery.json'), 'utf8');
    const doc = JSON.parse(raw) as {
      schemaVersion: string;
      contractVersion: string;
      envelopes: Array<{ name: string; expect_ok: boolean; input: unknown }>;
      events: Array<{ name: string; expect_ok: boolean; input: unknown }>;
    };
    expect(doc.schemaVersion).toBe(MESSAGE_DELIVERY_SCHEMA_VERSION_V1);
    expect(doc.contractVersion).toBe(MESSAGE_DELIVERY_CONTRACT_VERSION_V1);
    for (const c of doc.envelopes) {
      expect(
        validateMessageDeliveryEnvelopeV1(c.input).ok,
        `envelope vector '${c.name}' mismatch`,
      ).toBe(c.expect_ok);
    }
    for (const c of doc.events) {
      expect(
        validateDeliveryTransitionEventV1(c.input).ok,
        `event vector '${c.name}' mismatch`,
      ).toBe(c.expect_ok);
    }
  });

  it('maps every canonical delivery state in web resolveStatusMeta', () => {
    for (const state of DELIVERY_STATES_V1) {
      const meta = resolveStatusMeta('delivery', state);
      expect(meta.unknown, `Expected delivery status "${state}" to be known`).toBe(false);
      expect(meta.label.length).toBeGreaterThan(0);
    }
  });
});
