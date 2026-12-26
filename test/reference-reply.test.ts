import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  DISPATCH_MODES_V1,
  DOCUMENT_KINDS_V1,
  DOCUMENT_LOCATION_KINDS_V1,
  EXTERNAL_SOURCE_KINDS_V1,
  MAX_FREEHAND_POINTS_V1,
  MAX_POLYGON_POINTS_V1,
  PARTICIPANT_KINDS_V1,
  REFERENCE_ANCHOR_KINDS_V1,
  REFERENCE_REPLY_SCHEMA_VERSION_V1,
  SPATIAL_SHAPE_KINDS_V1,
  parseReplyBatchEnvelopeV1,
  validateReplyBatchEnvelopeV1,
  validateSpatialShapeV1,
} from '../src/contracts/reference-reply.v1.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface ReferenceReplyVector {
  name: string;
  valid: boolean;
  input: unknown;
}

const vectors = JSON.parse(
  readFileSync(resolve(repoRoot, 'vectors/reference-reply.json'), 'utf8'),
) as ReferenceReplyVector[];

describe('agent-surfaces.reference-reply.v1 contract and shared parity vectors', () => {
  it('exports frozen canonical schema version and enum lists', () => {
    expect(REFERENCE_REPLY_SCHEMA_VERSION_V1).toBe('agent-surfaces.reference-reply.v1');
    expect(Object.isFrozen(PARTICIPANT_KINDS_V1)).toBe(true);
    expect(Object.isFrozen(DISPATCH_MODES_V1)).toBe(true);
    expect(Object.isFrozen(SPATIAL_SHAPE_KINDS_V1)).toBe(true);
    expect(Object.isFrozen(REFERENCE_ANCHOR_KINDS_V1)).toBe(true);
    expect(Object.isFrozen(DOCUMENT_KINDS_V1)).toBe(true);
    expect(Object.isFrozen(DOCUMENT_LOCATION_KINDS_V1)).toBe(true);
    expect(Object.isFrozen(EXTERNAL_SOURCE_KINDS_V1)).toBe(true);
    expect(PARTICIPANT_KINDS_V1).toEqual(['user', 'agent', 'system']);
    expect(DISPATCH_MODES_V1).toEqual(['direct', 'batch']);
    expect(SPATIAL_SHAPE_KINDS_V1).toEqual(['rect', 'pin', 'polygon', 'freehand']);
    expect(REFERENCE_ANCHOR_KINDS_V1).toEqual([
      'message',
      'text_excerpt',
      'image_region',
      'video_annotation',
      'document_anchor',
      'external_anchor',
    ]);
  });

  it('passes 100% of shared vectors in vectors/reference-reply.json', () => {
    expect(vectors.length).toBeGreaterThan(0);
    for (const vec of vectors) {
      const result = validateReplyBatchEnvelopeV1(vec.input);
      expect(result.ok, `Vector "${vec.name}": expected valid=${vec.valid}, got ${JSON.stringify(result)}`).toBe(
        vec.valid,
      );
      if (vec.valid) {
        expect(parseReplyBatchEnvelopeV1(vec.input)).toEqual(vec.input);
      } else {
        expect(() => parseReplyBatchEnvelopeV1(vec.input)).toThrow();
      }
    }
  });

  it('enforces polygon and freehand point count upper bounds', () => {
    const tooManyPoly = Array.from({ length: MAX_POLYGON_POINTS_V1 + 1 }, () => ({ x: 0.1, y: 0.1 }));
    expect(validateSpatialShapeV1({ kind: 'polygon', points: tooManyPoly }).ok).toBe(false);

    const exactMaxPoly = Array.from({ length: MAX_POLYGON_POINTS_V1 }, () => ({ x: 0.1, y: 0.1 }));
    expect(validateSpatialShapeV1({ kind: 'polygon', points: exactMaxPoly }).ok).toBe(true);

    const tooManyFreehand = Array.from({ length: MAX_FREEHAND_POINTS_V1 + 1 }, () => ({ x: 0.2, y: 0.2 }));
    expect(validateSpatialShapeV1({ kind: 'freehand', points: tooManyFreehand }).ok).toBe(false);

    const exactMaxFreehand = Array.from({ length: MAX_FREEHAND_POINTS_V1 }, () => ({ x: 0.2, y: 0.2 }));
    expect(validateSpatialShapeV1({ kind: 'freehand', points: exactMaxFreehand }).ok).toBe(true);
  });

  it('rejects non-finite coordinates and __proto__ own property safely', () => {
    expect(validateSpatialShapeV1({ kind: 'pin', x: Number.NaN, y: 0.5 }).ok).toBe(false);
    expect(validateSpatialShapeV1({ kind: 'pin', x: Number.POSITIVE_INFINITY, y: 0.5 }).ok).toBe(false);

    const protoPayload = JSON.parse(
      '{"schemaVersion":"agent-surfaces.reference-reply.v1","replyId":"r1","dispatchMode":"direct","author":{"kind":"user","id":"u1"},"createdAt":"2026-12-26T10:00:00Z","items":[{"itemId":"i1","createdAt":"2026-12-26T10:00:00Z","anchor":{"kind":"message","messageId":"m1"}}],"__proto__":{"polluted":true}}',
    );
    const res = validateReplyBatchEnvelopeV1(protoPayload);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('forbidden property "__proto__"');
    }
  });

  it('rejects non-plain prototypes and Object.assign __proto__ URL smuggling (B1)', () => {
    const rawAnchor = JSON.parse(
      '{"kind":"image_region","mediaId":"img_1","shape":{"kind":"pin","x":0.5,"y":0.5},"__proto__":{"uri":"javascript:alert(1)"}}',
    );
    const copiedAnchor = Object.assign({}, rawAnchor);
    expect(Object.getPrototypeOf(copiedAnchor)).not.toBe(Object.prototype);
    const envelopeFromAssign = {
      schemaVersion: 'agent-surfaces.reference-reply.v1',
      replyId: 'rep_assign',
      dispatchMode: 'direct',
      author: { kind: 'user', id: 'u1' },
      createdAt: '2026-12-26T10:00:00Z',
      items: [
        {
          itemId: 'i1',
          createdAt: '2026-12-26T10:00:00Z',
          anchor: copiedAnchor,
        },
      ],
    };
    expect(validateReplyBatchEnvelopeV1(envelopeFromAssign).ok).toBe(false);

    const inheritedAnchor = Object.assign(Object.create({ uri: 'javascript:alert(1)' }), {
      kind: 'image_region',
      mediaId: 'img_2',
      shape: { kind: 'pin', x: 0.25, y: 0.75 },
    });
    const envelopeInherited = {
      ...envelopeFromAssign,
      items: [{ itemId: 'i1', createdAt: '2026-12-26T10:00:00Z', anchor: inheritedAnchor }],
    };
    expect(validateReplyBatchEnvelopeV1(envelopeInherited).ok).toBe(false);

    // Null-prototype plain objects remain accepted when valid.
    const nullProtoAnchor = Object.assign(Object.create(null), {
      kind: 'message',
      messageId: 'm_null_proto',
    });
    const validNullProto = {
      ...envelopeFromAssign,
      items: [{ itemId: 'i1', createdAt: '2026-12-26T10:00:00Z', anchor: nullProtoAnchor }],
    };
    expect(validateReplyBatchEnvelopeV1(validNullProto).ok).toBe(true);
  });

  it('rejects control characters in voiceSegments audioRef', () => {
    const res = validateReplyBatchEnvelopeV1({
      schemaVersion: 'agent-surfaces.reference-reply.v1',
      replyId: 'rep_ctrl',
      dispatchMode: 'direct',
      author: { kind: 'user', id: 'u1' },
      createdAt: '2026-12-26T10:00:00Z',
      items: [
        {
          itemId: 'i1',
          createdAt: '2026-12-26T10:00:00Z',
          voiceSegments: [
            {
              startMs: 0,
              endMs: 500,
              transcript: 'hello',
              audioRef: 'aud_1\u0000evil',
            },
          ],
          anchor: { kind: 'message', messageId: 'm1' },
        },
      ],
    });
    expect(res.ok).toBe(false);
  });
});
