import type { SurfaceAdapter, SurfaceSchemaMetadata } from '../../core/index.js';
import { OPENUI_ADAPTER_VERSION, OPENUI_PROTOCOL_ID } from './catalog.js';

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

export * from './catalog.js';
export * from './render.js';
export * from './bridge.js';
