export const PACKAGE_NAME = '@ergondev/agent-surfaces' as const;
export const PACKAGE_VERSION = '0.1.0' as const;
export const CORE_SCHEMA_VERSION = '0.1.0' as const;

export const SURFACE_MODULE_IDS = [
  'core',
  'triage',
  'choice',
  'adapters/openui',
  'adapters/a2ui',
  'adapters/ag-ui',
] as const;

export type SurfaceModuleId = (typeof SURFACE_MODULE_IDS)[number];

export type SurfaceProtocolId = 'openui' | 'a2ui' | 'ag-ui';

export interface SurfaceSchemaMetadata {
  readonly id: SurfaceModuleId;
  readonly schemaVersion: string;
}

export interface SurfaceEnvelope<TPayload = unknown> {
  readonly module: SurfaceModuleId;
  readonly schemaVersion: string;
  readonly payload: TPayload;
}

export interface SurfaceAdapter<
  TProtocol extends SurfaceProtocolId = SurfaceProtocolId,
  TInput = unknown,
  TOutput = unknown,
> {
  readonly protocol: TProtocol;
  readonly adapterVersion: string;
  parse(input: TInput): TOutput;
}

export const CORE_SURFACE_METADATA: SurfaceSchemaMetadata = {
  id: 'core',
  schemaVersion: CORE_SCHEMA_VERSION,
};

export function createSurfaceEnvelope<TPayload>(
  module: SurfaceModuleId,
  schemaVersion: string,
  payload: TPayload,
): SurfaceEnvelope<TPayload> {
  return {
    module,
    schemaVersion,
    payload,
  };
}

export * from './contracts.js';
export * from './schemas.js';
export * from './tokens.js';
