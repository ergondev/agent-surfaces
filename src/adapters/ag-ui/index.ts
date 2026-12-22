import type { SurfaceAdapter, SurfaceSchemaMetadata } from '../../core/index.js';

export const AG_UI_PROTOCOL_ID = 'ag-ui' as const;
export const AG_UI_ADAPTER_VERSION = '0.1.0' as const;

export interface AgUiEventPayload {
  readonly protocol: typeof AG_UI_PROTOCOL_ID;
  readonly version: string;
  readonly eventType: string;
  readonly data: Record<string, unknown>;
}

export type AgUiAdapter<TInput = unknown> = SurfaceAdapter<
  typeof AG_UI_PROTOCOL_ID,
  TInput,
  AgUiEventPayload
>;

export const AG_UI_ADAPTER_METADATA: SurfaceSchemaMetadata = {
  id: 'adapters/ag-ui',
  schemaVersion: AG_UI_ADAPTER_VERSION,
};
