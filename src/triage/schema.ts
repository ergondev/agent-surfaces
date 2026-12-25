import { JSON_SCHEMA_DRAFT_2020_12 } from '../core/index.js';
import {
  TRIAGE_DISCUSS_MODES,
  TRIAGE_KNOWN_CATEGORIES,
  TRIAGE_LIST_SCHEMA_ID,
  TRIAGE_SEVERITIES,
  TRIAGE_STATUSES,
} from './types.js';

export const TRIAGE_LIST_JSON_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  $id: TRIAGE_LIST_SCHEMA_ID,
  title: 'TriageListV1',
  description:
    'Host-agnostic TriageList surface payload schema (agent-surfaces.triage-list.v1), compatible with OpenUI, A2UI, and AG-UI.',
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    schema: {
      type: 'string',
      const: TRIAGE_LIST_SCHEMA_ID,
    },
    surfaceId: {
      type: 'string',
      minLength: 1,
    },
    title: {
      type: 'string',
    },
    summary: {
      type: 'string',
    },
    items: {
      type: 'array',
      items: {
        $ref: '#/$defs/TriageItemV1',
      },
    },
    state: {
      $ref: '#/$defs/TriageListStateV1',
    },
    meta: {
      type: 'object',
      additionalProperties: true,
    },
  },
  $defs: {
    TriageStatusV1: {
      type: 'string',
      enum: [...TRIAGE_STATUSES],
    },
    TriageSeverityV1: {
      type: 'string',
      enum: [...TRIAGE_SEVERITIES],
    },
    TriageEvidenceV1: {
      type: 'object',
      additionalProperties: false,
      required: ['label'],
      properties: {
        label: {
          type: 'string',
          minLength: 1,
        },
        href: {
          type: 'string',
          format: 'uri',
        },
        path: {
          type: 'string',
        },
        line: {
          type: 'integer',
          minimum: 1,
        },
        image_url: {
          type: 'string',
          format: 'uri',
        },
      },
    },
    TriageExternalRefV1: {
      type: 'object',
      additionalProperties: false,
      required: ['system', 'id'],
      properties: {
        system: {
          type: 'string',
          minLength: 1,
        },
        id: {
          type: 'string',
          minLength: 1,
        },
        url: {
          type: 'string',
          format: 'uri',
        },
        project: {
          type: 'string',
        },
      },
    },
    TriageItemV1: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'title', 'status'],
      properties: {
        id: {
          type: 'string',
          minLength: 1,
        },
        external_ref: {
          $ref: '#/$defs/TriageExternalRefV1',
        },
        issue_id: {
          type: 'string',
          minLength: 1,
        },
        issue_url: {
          type: 'string',
          format: 'uri',
        },
        project: {
          type: 'string',
        },
        group: {
          type: 'string',
        },
        title: {
          type: 'string',
          minLength: 1,
        },
        summary: {
          type: 'string',
        },
        severity: {
          $ref: '#/$defs/TriageSeverityV1',
        },
        category: {
          type: 'string',
          minLength: 1,
          examples: [...TRIAGE_KNOWN_CATEGORIES],
        },
        status: {
          anyOf: [
            {
              $ref: '#/$defs/TriageStatusV1',
            },
            {
              type: 'string',
              minLength: 1,
            },
          ],
        },
        raw_status: {
          type: 'string',
          minLength: 1,
        },
        evidence: {
          type: 'array',
          items: {
            $ref: '#/$defs/TriageEvidenceV1',
          },
        },
        thread_link: {
          type: 'string',
          format: 'uri',
        },
        meta: {
          type: 'object',
          additionalProperties: true,
        },
      },
    },
    TriageListStateV1: {
      type: 'object',
      additionalProperties: false,
      properties: {
        selectedIds: {
          type: 'array',
          items: {
            type: 'string',
            minLength: 1,
          },
          uniqueItems: true,
        },
        statusOverrides: {
          type: 'object',
          additionalProperties: {
            $ref: '#/$defs/TriageStatusV1',
          },
        },
        overrideBases: {
          type: 'object',
          additionalProperties: {
            type: 'string',
            minLength: 1,
          },
        },
        collapsedGroups: {
          type: 'array',
          items: {
            type: 'string',
          },
          uniqueItems: true,
        },
      },
    },
    TriageActionV1: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'item_ids', 'items'],
          properties: {
            type: {
              type: 'string',
              const: 'action_now',
            },
            item_ids: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'string',
                minLength: 1,
              },
            },
            items: {
              type: 'array',
              minItems: 1,
              items: {
                $ref: '#/$defs/TriageItemV1',
              },
            },
            note: {
              type: 'string',
            },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'item_id', 'status'],
          properties: {
            type: {
              type: 'string',
              const: 'set_status',
            },
            item_id: {
              type: 'string',
              minLength: 1,
            },
            status: {
              $ref: '#/$defs/TriageStatusV1',
            },
            note: {
              type: 'string',
            },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'item_id', 'item', 'mode'],
          properties: {
            type: {
              type: 'string',
              const: 'discuss',
            },
            item_id: {
              type: 'string',
              minLength: 1,
            },
            item: {
              $ref: '#/$defs/TriageItemV1',
            },
            mode: {
              type: 'string',
              enum: [...TRIAGE_DISCUSS_MODES],
            },
          },
        },
      ],
    },
  },
} as const;
