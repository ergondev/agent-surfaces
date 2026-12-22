import {
  CHOICE_ACTION_V1_JSON_SCHEMA,
  CHOICE_SURFACE_JSON_SCHEMA,
  CHOICE_SURFACE_SCHEMA_ID,
} from '../../choice/index.js';
import {
  TRIAGE_LIST_JSON_SCHEMA,
  TRIAGE_LIST_SCHEMA_ID,
} from '../../triage/index.js';

export const OPENUI_PROTOCOL_ID = 'openui' as const;
export const OPENUI_ADAPTER_VERSION = '0.1.0' as const;

export const OPENUI_HEADER_FIELDS = [
  'title',
  'subtitle',
  'scope',
  'project',
] as const;

export const OPENUI_HEADER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: {
      type: 'string',
      description: 'Optional compact header title displayed above the surface body.',
    },
    subtitle: {
      type: 'string',
      description: 'Optional compact header subtitle displayed below the title.',
    },
    scope: {
      type: 'string',
      description: 'Optional scope chip label rendered in the surface header.',
    },
    project: {
      type: 'string',
      description: 'Optional project chip label rendered in the surface header.',
    },
  },
} as const;

export const OPENUI_SUPPORTED_SCHEMA_IDS = [
  TRIAGE_LIST_SCHEMA_ID,
  CHOICE_SURFACE_SCHEMA_ID,
] as const;

export type OpenUiSupportedSchemaId = (typeof OPENUI_SUPPORTED_SCHEMA_IDS)[number];

export type OpenUiComponentName = 'TriageList' | 'ChoiceSurface';

export interface OpenUiComponentSpec<
  TName extends OpenUiComponentName = OpenUiComponentName,
  TSchemaId extends OpenUiSupportedSchemaId = OpenUiSupportedSchemaId,
  TSchema extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>,
  TActionSchema extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>,
> {
  readonly name: TName;
  readonly schemaId: TSchemaId;
  readonly protocol: typeof OPENUI_PROTOCOL_ID;
  readonly version: typeof OPENUI_ADAPTER_VERSION;
  readonly description: string;
  readonly jsonSchema: TSchema;
  readonly actionSchema: TActionSchema;
  readonly actions: readonly string[];
}

export const OPENUI_SURFACE_COMPONENTS = {
  TriageList: {
    name: 'TriageList',
    schemaId: TRIAGE_LIST_SCHEMA_ID,
    protocol: OPENUI_PROTOCOL_ID,
    version: OPENUI_ADAPTER_VERSION,
    description:
      'Host-agnostic triage checklist surface backed by agent-surfaces.triage-list.v1.',
    jsonSchema: TRIAGE_LIST_JSON_SCHEMA,
    actionSchema: TRIAGE_LIST_JSON_SCHEMA.$defs.TriageActionV1,
    actions: ['action_now', 'set_status', 'discuss'] as const,
  },
  ChoiceSurface: {
    name: 'ChoiceSurface',
    schemaId: CHOICE_SURFACE_SCHEMA_ID,
    protocol: OPENUI_PROTOCOL_ID,
    version: OPENUI_ADAPTER_VERSION,
    description:
      'Host-agnostic multi-agent side-by-side choice surface backed by agent-surfaces.choice.v1.',
    jsonSchema: CHOICE_SURFACE_JSON_SCHEMA,
    actionSchema: CHOICE_ACTION_V1_JSON_SCHEMA,
    actions: ['select_option', 'compare_toggle', 'request_revision', 'dismiss'] as const,
  },
} as const satisfies Record<OpenUiComponentName, OpenUiComponentSpec>;

export type OpenUiSurfaceComponentMap = typeof OPENUI_SURFACE_COMPONENTS;

export type OpenUiSurfaceSchemaMap = {
  readonly [TRIAGE_LIST_SCHEMA_ID]: typeof TRIAGE_LIST_JSON_SCHEMA;
  readonly [CHOICE_SURFACE_SCHEMA_ID]: typeof CHOICE_SURFACE_JSON_SCHEMA;
};

export interface OpenUiCatalog {
  readonly protocol: typeof OPENUI_PROTOCOL_ID;
  readonly version: typeof OPENUI_ADAPTER_VERSION;
  readonly components: OpenUiSurfaceComponentMap;
  readonly schemas: OpenUiSurfaceSchemaMap;
  resolve(schemaId: string): OpenUiComponentSpec | undefined;
  has(schemaId: string): boolean;
  list(): readonly OpenUiComponentSpec[];
}

export function isOpenUiSupportedSchemaId(
  value: unknown,
): value is OpenUiSupportedSchemaId {
  return value === TRIAGE_LIST_SCHEMA_ID || value === CHOICE_SURFACE_SCHEMA_ID;
}

export function createOpenUiCatalog(): OpenUiCatalog {
  const bySchemaId = new Map<string, OpenUiComponentSpec>([
    [OPENUI_SURFACE_COMPONENTS.TriageList.schemaId, OPENUI_SURFACE_COMPONENTS.TriageList],
    [
      OPENUI_SURFACE_COMPONENTS.ChoiceSurface.schemaId,
      OPENUI_SURFACE_COMPONENTS.ChoiceSurface,
    ],
  ]);

  const schemas: OpenUiSurfaceSchemaMap = {
    [TRIAGE_LIST_SCHEMA_ID]: TRIAGE_LIST_JSON_SCHEMA,
    [CHOICE_SURFACE_SCHEMA_ID]: CHOICE_SURFACE_JSON_SCHEMA,
  };

  return {
    protocol: OPENUI_PROTOCOL_ID,
    version: OPENUI_ADAPTER_VERSION,
    components: OPENUI_SURFACE_COMPONENTS,
    schemas,
    resolve(schemaId: string): OpenUiComponentSpec | undefined {
      if (typeof schemaId !== 'string') {
        return undefined;
      }
      return bySchemaId.get(schemaId);
    },
    has(schemaId: string): boolean {
      return typeof schemaId === 'string' && bySchemaId.has(schemaId);
    },
    list(): readonly OpenUiComponentSpec[] {
      return Array.from(bySchemaId.values());
    },
  };
}
