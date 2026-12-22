import type { SurfaceSchemaMetadata } from '../core/index.js';
import { createTriageListController } from './controller.js';
import { getTriageListCss, renderTriageListHtml } from './render.js';
import { TRIAGE_LIST_JSON_SCHEMA } from './schema.js';
import {
  normalizeTriageItem,
  TRIAGE_LIST_SCHEMA_ID,
} from './types.js';

export const TRIAGE_MODULE_ID = 'triage' as const;
export const TRIAGE_SCHEMA_VERSION = '0.1.0' as const;

export const TRIAGE_SURFACE_METADATA: SurfaceSchemaMetadata = {
  id: TRIAGE_MODULE_ID,
  schemaVersion: TRIAGE_SCHEMA_VERSION,
};

export * from './types.js';
export * from './schema.js';
export * from './controller.js';
export * from './render.js';

export const TriageList = {
  schemaId: TRIAGE_LIST_SCHEMA_ID,
  schema: TRIAGE_LIST_JSON_SCHEMA,
  normalizeItem: normalizeTriageItem,
  createController: createTriageListController,
  renderHtml: renderTriageListHtml,
  getCss: getTriageListCss,
} as const;
