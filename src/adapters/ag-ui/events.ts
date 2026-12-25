import {
  resolveSafeImageUrl,
  type SurfaceImagePolicyOptions,
} from '../../core/index.js';
import {
  CHOICE_SURFACE_SCHEMA_ID,
  isChoiceSurfaceSpecV1,
  type ChoiceStateV1,
  type ChoiceSurfaceSpecV1,
} from '../../choice/index.js';
import {
  normalizeTriageItem,
  TRIAGE_LIST_SCHEMA_ID,
  type TriageItemV1,
  type TriageListStateV1,
} from '../../triage/index.js';
import {
  escapeAgUiJsonPointerSegment,
  isAgUiUnsafeKey,
  sanitizeAgUiChoiceOption,
  sanitizeAgUiChoiceState,
  sanitizeAgUiTriageState,
} from './security.js';
import {
  AG_UI_RENDER_EVENT_NAME,
  type AgUiProtocolEvent,
} from './types.js';

function assertSafeSurfaceId(surfaceId: string): string {
  if (typeof surfaceId !== 'string' || surfaceId.trim().length === 0) {
    throw new Error('AG-UI surfaceId must be a non-empty string');
  }
  const trimmed = surfaceId.trim();
  if (isAgUiUnsafeKey(trimmed)) {
    throw new Error(`AG-UI surfaceId "${trimmed}" is not allowed`);
  }
  return trimmed;
}

function applyImagePolicyToTriageItem(
  item: TriageItemV1,
  imagePolicy?: SurfaceImagePolicyOptions,
): TriageItemV1 {
  if (!item.evidence) {
    return item;
  }
  const filteredEvidence = item.evidence.map((entry) => {
    if (entry.image_url === undefined) {
      return entry;
    }
    const safeImageUrl = resolveSafeImageUrl(entry.image_url, imagePolicy);
    if (safeImageUrl !== null) {
      return safeImageUrl === entry.image_url ? entry : { ...entry, image_url: safeImageUrl };
    }
    const { image_url: _dropped, ...rest } = entry;
    return rest;
  });
  return {
    ...item,
    evidence: filteredEvidence,
  };
}

export function toAgUiTriageEvents(
  surfaceId: string,
  items: readonly TriageItemV1[],
  state?: Partial<TriageListStateV1>,
  options?: SurfaceImagePolicyOptions,
): readonly AgUiProtocolEvent[] {
  const safeSurfaceId = assertSafeSurfaceId(surfaceId);
  const normalizedItems = items.map((item) =>
    applyImagePolicyToTriageItem(normalizeTriageItem(item), options),
  );
  const cleanState = sanitizeAgUiTriageState(state);
  const escapedSurfaceId = escapeAgUiJsonPointerSegment(safeSurfaceId);

  const surfacePayload: Record<string, unknown> = {
    schema: TRIAGE_LIST_SCHEMA_ID,
    surfaceId: safeSurfaceId,
    items: normalizedItems,
    state: cleanState,
  };

  const events: AgUiProtocolEvent[] = [
    {
      type: 'STATE_SNAPSHOT',
      snapshot: {
        surfaces: {
          [safeSurfaceId]: surfacePayload,
        },
      },
    },
  ];

  if (state !== undefined) {
    events.push({
      type: 'STATE_DELTA',
      delta: [
        {
          op: 'replace',
          path: `/surfaces/${escapedSurfaceId}/state`,
          value: cleanState,
        },
      ],
    });
  }

  events.push({
    type: 'CUSTOM',
    name: AG_UI_RENDER_EVENT_NAME,
    value: surfacePayload,
  });

  return events;
}

export function toAgUiChoiceEvents(
  spec: ChoiceSurfaceSpecV1,
  state?: Partial<ChoiceStateV1>,
  options?: SurfaceImagePolicyOptions,
): readonly AgUiProtocolEvent[] {
  if (!isChoiceSurfaceSpecV1(spec)) {
    throw new Error('Invalid ChoiceSurfaceSpecV1 payload for AG-UI adapter');
  }

  const safeSurfaceId = assertSafeSurfaceId(spec.surface_id);
  const sanitizedOptions = spec.options.map((option) =>
    sanitizeAgUiChoiceOption(option, options),
  );
  const cleanState = sanitizeAgUiChoiceState(state);
  const escapedSurfaceId = escapeAgUiJsonPointerSegment(safeSurfaceId);

  const sanitizedSpec: ChoiceSurfaceSpecV1 = {
    schema: CHOICE_SURFACE_SCHEMA_ID,
    surface_id: safeSurfaceId,
    prompt: spec.prompt,
    selection_mode: spec.selection_mode ?? 'single',
    allow_custom_note: spec.allow_custom_note ?? false,
    options: sanitizedOptions,
    ...(spec.description !== undefined ? { description: spec.description } : {}),
  };

  const surfacePayload: Record<string, unknown> = {
    schema: CHOICE_SURFACE_SCHEMA_ID,
    surfaceId: safeSurfaceId,
    spec: sanitizedSpec,
    state: cleanState,
  };

  const events: AgUiProtocolEvent[] = [
    {
      type: 'STATE_SNAPSHOT',
      snapshot: {
        surfaces: {
          [safeSurfaceId]: surfacePayload,
        },
      },
    },
  ];

  if (state !== undefined) {
    events.push({
      type: 'STATE_DELTA',
      delta: [
        {
          op: 'replace',
          path: `/surfaces/${escapedSurfaceId}/state`,
          value: cleanState,
        },
      ],
    });
  }

  events.push({
    type: 'CUSTOM',
    name: AG_UI_RENDER_EVENT_NAME,
    value: surfacePayload,
  });

  return events;
}
