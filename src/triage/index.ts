import type { SurfaceSchemaMetadata } from '../core/index.js';

export const TRIAGE_MODULE_ID = 'triage' as const;
export const TRIAGE_SCHEMA_VERSION = '0.1.0' as const;

export type TriageItemStatus = 'pending' | 'accepted' | 'deferred' | 'dismissed';

export interface TriageItem {
  readonly id: string;
  readonly title: string;
  readonly status: TriageItemStatus;
  readonly summary?: string;
}

export interface TriageListModel {
  readonly schemaVersion: typeof TRIAGE_SCHEMA_VERSION;
  readonly items: readonly TriageItem[];
}

export const TRIAGE_SURFACE_METADATA: SurfaceSchemaMetadata = {
  id: TRIAGE_MODULE_ID,
  schemaVersion: TRIAGE_SCHEMA_VERSION,
};
