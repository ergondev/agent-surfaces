import type { SurfaceSchemaMetadata } from '../core/index.js';
import { createChoiceController } from './controller.js';
import { getChoiceSurfaceCss, renderChoiceSurfaceHtml } from './render.js';
import {
  CHOICE_ACTION_V1_JSON_SCHEMA,
  CHOICE_OPTION_V1_JSON_SCHEMA,
  CHOICE_STATE_V1_JSON_SCHEMA,
  CHOICE_SURFACE_JSON_SCHEMA,
} from './schema.js';
import {
  CHOICE_MODULE_ID,
  CHOICE_SCHEMA_VERSION,
  CHOICE_SELECTION_MODES,
  CHOICE_SURFACE_SCHEMA_ID,
  isChoiceSurfaceSpecV1,
  type ChoiceSelectionMode,
} from './types.js';

export interface ChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

export interface ChoiceSurfaceModel {
  readonly schemaVersion: typeof CHOICE_SCHEMA_VERSION;
  readonly prompt: string;
  readonly mode: ChoiceSelectionMode;
  readonly options: readonly ChoiceOption[];
}

export const CHOICE_SURFACE_METADATA: SurfaceSchemaMetadata = {
  id: CHOICE_MODULE_ID,
  schemaVersion: CHOICE_SCHEMA_VERSION,
};

export const ChoiceSurface = {
  moduleId: CHOICE_MODULE_ID,
  schemaVersion: CHOICE_SCHEMA_VERSION,
  schemaId: CHOICE_SURFACE_SCHEMA_ID,
  selectionModes: CHOICE_SELECTION_MODES,
  metadata: CHOICE_SURFACE_METADATA,
  jsonSchema: CHOICE_SURFACE_JSON_SCHEMA,
  optionJsonSchema: CHOICE_OPTION_V1_JSON_SCHEMA,
  actionJsonSchema: CHOICE_ACTION_V1_JSON_SCHEMA,
  stateJsonSchema: CHOICE_STATE_V1_JSON_SCHEMA,
  isSpec: isChoiceSurfaceSpecV1,
  createController: createChoiceController,
  renderHtml: renderChoiceSurfaceHtml,
  getCss: getChoiceSurfaceCss,
} as const;

export * from './types.js';
export * from './schema.js';
export * from './controller.js';
export * from './render.js';
