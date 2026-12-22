import type { SurfaceAdapter, SurfaceSchemaMetadata } from '../../core/index.js';

export const A2UI_PROTOCOL_ID = 'a2ui' as const;
export const A2UI_ADAPTER_VERSION = '0.1.0' as const;

export interface A2UiSurfaceMessage {
  readonly protocol: typeof A2UI_PROTOCOL_ID;
  readonly version: string;
  readonly surfaceId: string;
  readonly payload: Record<string, unknown>;
}

export type A2UiAdapter<TInput = unknown> = SurfaceAdapter<
  typeof A2UI_PROTOCOL_ID,
  TInput,
  A2UiSurfaceMessage
>;

export const A2UI_ADAPTER_METADATA: SurfaceSchemaMetadata = {
  id: 'adapters/a2ui',
  schemaVersion: A2UI_ADAPTER_VERSION,
};
