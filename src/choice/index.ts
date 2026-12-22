import type { SurfaceSchemaMetadata } from '../core/index.js';

export const CHOICE_MODULE_ID = 'choice' as const;
export const CHOICE_SCHEMA_VERSION = '0.1.0' as const;

export type ChoiceSelectionMode = 'single' | 'multiple';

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
