import type { SurfaceAdapter, SurfaceSchemaMetadata } from '../../core/index.js';

export const OPENUI_PROTOCOL_ID = 'openui' as const;
export const OPENUI_ADAPTER_VERSION = '0.1.0' as const;

export interface OpenUiSurfaceDocument {
  readonly protocol: typeof OPENUI_PROTOCOL_ID;
  readonly version: string;
  readonly root: Record<string, unknown>;
}

export type OpenUiAdapter<TInput = unknown> = SurfaceAdapter<
  typeof OPENUI_PROTOCOL_ID,
  TInput,
  OpenUiSurfaceDocument
>;

export const OPENUI_ADAPTER_METADATA: SurfaceSchemaMetadata = {
  id: 'adapters/openui',
  schemaVersion: OPENUI_ADAPTER_VERSION,
};
