import { SURFACE_DISPATCH_STATUSES, SURFACE_THEME_MODES } from './contracts.js';

export const JSON_SCHEMA_DRAFT_2020_12 =
  'https://json-schema.org/draft/2020-12/schema' as const;

export const SURFACE_THEME_MODE_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:core:surface-theme-mode',
  title: 'SurfaceThemeMode',
  type: 'string',
  enum: [...SURFACE_THEME_MODES],
} as const;

export const SURFACE_ACTION_ENVELOPE_V1_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:core:surface-action-envelope-v1',
  title: 'SurfaceActionEnvelopeV1',
  type: 'object',
  additionalProperties: false,
  required: ['surfaceId', 'type'],
  properties: {
    surfaceId: {
      type: 'string',
      minLength: 1,
    },
    type: {
      type: 'string',
      minLength: 1,
    },
    payload: {},
    actionId: {
      type: 'string',
      minLength: 1,
    },
    timestamp: {
      type: 'string',
      format: 'date-time',
    },
    source: {
      type: 'string',
      minLength: 1,
    },
    metadata: {
      type: 'object',
      additionalProperties: true,
    },
  },
} as const;

export const SURFACE_DISPATCH_ERROR_V1_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:core:surface-dispatch-error-v1',
  title: 'SurfaceDispatchErrorV1',
  type: 'object',
  additionalProperties: false,
  required: ['code', 'message'],
  properties: {
    code: {
      type: 'string',
      minLength: 1,
    },
    message: {
      type: 'string',
    },
    retryable: {
      type: 'boolean',
    },
    details: {
      type: 'object',
      additionalProperties: true,
    },
  },
} as const;

export const SURFACE_DISPATCH_RESULT_V1_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:core:surface-dispatch-result-v1',
  title: 'SurfaceDispatchResultV1',
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: {
    ok: {
      type: 'boolean',
    },
    status: {
      type: 'string',
      enum: [...SURFACE_DISPATCH_STATUSES],
    },
    actionId: {
      type: 'string',
      minLength: 1,
    },
    data: {},
    error: SURFACE_DISPATCH_ERROR_V1_JSON_SCHEMA,
  },
} as const;

export const SURFACE_HOST_CAPABILITIES_V1_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:core:surface-host-capabilities-v1',
  title: 'SurfaceHostCapabilitiesV1',
  type: 'object',
  additionalProperties: false,
  properties: {
    supportsStateStore: {
      type: 'boolean',
    },
    supportsOpenLink: {
      type: 'boolean',
    },
    supportsStreaming: {
      type: 'boolean',
    },
    supportsThemeSync: {
      type: 'boolean',
    },
    themeMode: SURFACE_THEME_MODE_JSON_SCHEMA,
    protocols: {
      type: 'array',
      items: {
        type: 'string',
        minLength: 1,
      },
    },
    features: {
      type: 'object',
      additionalProperties: {
        type: 'boolean',
      },
    },
  },
} as const;

export const CORE_JSON_SCHEMAS = {
  themeMode: SURFACE_THEME_MODE_JSON_SCHEMA,
  actionEnvelopeV1: SURFACE_ACTION_ENVELOPE_V1_JSON_SCHEMA,
  dispatchErrorV1: SURFACE_DISPATCH_ERROR_V1_JSON_SCHEMA,
  dispatchResultV1: SURFACE_DISPATCH_RESULT_V1_JSON_SCHEMA,
  hostCapabilitiesV1: SURFACE_HOST_CAPABILITIES_V1_JSON_SCHEMA,
} as const;
