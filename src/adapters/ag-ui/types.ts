import type {
  SurfaceAdapter,
  SurfaceDispatchErrorV1,
  SurfaceDispatchResultV1,
  SurfaceSchemaMetadata,
} from '../../core/index.js';
import type { ChoiceActionV1 } from '../../choice/index.js';
import type { TriageActionV1 } from '../../triage/index.js';

export const AG_UI_PROTOCOL_ID = 'ag-ui' as const;
export const AG_UI_ADAPTER_VERSION = '0.1.0' as const;
export const AG_UI_RENDER_EVENT_NAME = 'agent-surfaces.render' as const;
export const AG_UI_ACTION_EVENT_NAME = 'agent-surfaces.action' as const;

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

export const AG_UI_JSON_PATCH_OPS = [
  'add',
  'remove',
  'replace',
  'move',
  'copy',
  'test',
] as const;

export type AgUiJsonPatchOp = (typeof AG_UI_JSON_PATCH_OPS)[number];

export interface AgUiJsonPatchOperation {
  readonly op: AgUiJsonPatchOp;
  readonly path: string;
  readonly from?: string;
  readonly value?: unknown;
}

export interface AgUiStateSnapshotEvent {
  readonly type: 'STATE_SNAPSHOT';
  readonly snapshot: Readonly<Record<string, unknown>>;
  readonly timestamp?: number;
}

export interface AgUiStateDeltaEvent {
  readonly type: 'STATE_DELTA';
  readonly delta: readonly AgUiJsonPatchOperation[];
  readonly timestamp?: number;
}

export interface AgUiCustomEvent {
  readonly type: 'CUSTOM';
  readonly name: string;
  readonly value: Readonly<Record<string, unknown>>;
  readonly timestamp?: number;
}

export interface AgUiToolCallResultEvent {
  readonly type: 'TOOL_CALL_RESULT';
  readonly toolCallId?: string;
  readonly messageId?: string;
  readonly content: string | Readonly<Record<string, unknown>>;
  readonly role?: 'tool';
  readonly timestamp?: number;
}

export type AgUiProtocolEvent =
  | AgUiStateSnapshotEvent
  | AgUiStateDeltaEvent
  | AgUiCustomEvent;

export type AgUiIncomingEvent =
  | AgUiCustomEvent
  | AgUiToolCallResultEvent
  | AgUiStateDeltaEvent;

export type AgUiParsedSurfaceAction =
  | {
      readonly kind: 'triage';
      readonly surfaceId: string;
      readonly action: TriageActionV1;
      readonly eventType: 'CUSTOM' | 'TOOL_CALL_RESULT';
      readonly toolCallId?: string;
      readonly timestamp?: number;
    }
  | {
      readonly kind: 'choice';
      readonly surfaceId: string;
      readonly action: ChoiceActionV1;
      readonly eventType: 'CUSTOM' | 'TOOL_CALL_RESULT';
      readonly toolCallId?: string;
      readonly timestamp?: number;
    };

export type AgUiParseResult =
  | { readonly ok: true; readonly value: AgUiParsedSurfaceAction }
  | { readonly ok: false; readonly error: SurfaceDispatchErrorV1 };

export type AgUiStateDeltaValidationResult =
  | { readonly ok: true; readonly delta: readonly AgUiJsonPatchOperation[] }
  | { readonly ok: false; readonly error: SurfaceDispatchErrorV1 };

export interface AgUiActionDispatcher {
  dispatch(event: unknown): Promise<SurfaceDispatchResultV1>;
}
