import { JSON_SCHEMA_DRAFT_2020_12 } from '../core/index.js';
import { CHOICE_SELECTION_MODES, CHOICE_SURFACE_SCHEMA_ID } from './types.js';

export const CHOICE_OPTION_V1_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'label'],
  properties: {
    id: {
      type: 'string',
      minLength: 1,
    },
    label: {
      type: 'string',
      minLength: 1,
    },
    agent: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: {
          type: 'string',
          minLength: 1,
        },
        model: {
          type: 'string',
        },
        role: {
          type: 'string',
        },
        avatar_url: {
          type: 'string',
          format: 'uri',
        },
      },
    },
    summary: {
      type: 'string',
    },
    recommended: {
      type: 'boolean',
    },
    pros: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
    cons: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
    metrics: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'value'],
        properties: {
          label: {
            type: 'string',
          },
          value: {
            type: 'string',
          },
        },
      },
    },
    artifacts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label'],
        properties: {
          label: {
            type: 'string',
          },
          href: {
            type: 'string',
            format: 'uri',
          },
          preview_text: {
            type: 'string',
          },
        },
      },
    },
    meta: {
      type: 'object',
      additionalProperties: true,
    },
  },
} as const;

const OPTION_NOTES_JSON_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['option_id', 'note'],
    properties: {
      option_id: { type: 'string', minLength: 1 },
      note: { type: 'string', minLength: 1 },
    },
  },
} as const;

export const CHOICE_SURFACE_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:choice:choice-surface-v1',
  title: 'ChoiceSurfaceSpecV1',
  description:
    'Host-agnostic multi-agent side-by-side Choice UI surface specification (agent-surfaces.choice.v1).',
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'surface_id', 'prompt', 'options'],
  properties: {
    schema: {
      type: 'string',
      const: CHOICE_SURFACE_SCHEMA_ID,
    },
    surface_id: {
      type: 'string',
      minLength: 1,
    },
    prompt: {
      type: 'string',
      minLength: 1,
    },
    description: {
      type: 'string',
    },
    selection_mode: {
      type: 'string',
      enum: [...CHOICE_SELECTION_MODES],
      default: 'single',
    },
    allow_custom_note: {
      type: 'boolean',
      default: false,
    },
    options: {
      type: 'array',
      items: CHOICE_OPTION_V1_JSON_SCHEMA,
    },
  },
} as const;

export const CHOICE_STATE_V1_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:choice:choice-state-v1',
  title: 'ChoiceStateV1',
  type: 'object',
  additionalProperties: false,
  required: ['selectedOptionIds', 'comparedOptionIds'],
  properties: {
    selectedOptionIds: {
      type: 'array',
      items: {
        type: 'string',
        minLength: 1,
      },
    },
    comparedOptionIds: {
      type: 'array',
      items: {
        type: 'string',
        minLength: 1,
      },
    },
    note: {
      type: 'string',
    },
    optionNotes: OPTION_NOTES_JSON_SCHEMA,
    committed: {
      type: 'boolean',
    },
    committedOptionIds: {
      type: 'array',
      items: {
        type: 'string',
        minLength: 1,
      },
    },
    committedNote: {
      type: 'string',
    },
    committedOptionNotes: OPTION_NOTES_JSON_SCHEMA,
  },
} as const;

export const CHOICE_ACTION_V1_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: 'urn:ergondev:agent-surfaces:choice:choice-action-v1',
  title: 'ChoiceActionV1',
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'surface_id', 'option_ids', 'options'],
      properties: {
        type: { const: 'select_option' },
        surface_id: { type: 'string', minLength: 1 },
        option_ids: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
        },
        options: {
          type: 'array',
          items: CHOICE_OPTION_V1_JSON_SCHEMA,
        },
        note: { type: 'string' },
        option_notes: OPTION_NOTES_JSON_SCHEMA,
        actionId: { type: 'string', minLength: 1 },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'surface_id', 'option_ids'],
      properties: {
        type: { const: 'compare_toggle' },
        surface_id: { type: 'string', minLength: 1 },
        option_ids: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'surface_id', 'option_id', 'note'],
      properties: {
        type: { const: 'request_revision' },
        surface_id: { type: 'string', minLength: 1 },
        option_id: { type: 'string', minLength: 1 },
        note: { type: 'string', minLength: 1 },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'surface_id'],
      properties: {
        type: { const: 'dismiss' },
        surface_id: { type: 'string', minLength: 1 },
        reason: { type: 'string' },
      },
    },
  ],
} as const;
