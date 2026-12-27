import type {
  SurfaceAdapter,
  SurfaceDispatchErrorV1,
  SurfaceDispatchResultV1,
  SurfaceImagePolicyOptions,
  SurfaceSchemaMetadata,
} from '../../core/index.js';
import type { ChoiceActionV1, ChoiceStateV1 } from '../../choice/index.js';
import type { TriageActionV1, TriageListStateV1 } from '../../triage/index.js';

export const A2UI_PROTOCOL_ID = 'a2ui' as const;
export const A2UI_ADAPTER_VERSION = '0.1.0' as const;
export const A2UI_CATALOG_ID = 'agent-surfaces.v1' as const;
export const A2UI_TRIAGE_COMPONENT = 'AgentSurfacesTriageList' as const;
export const A2UI_CHOICE_COMPONENT = 'AgentSurfacesChoiceSurface' as const;
export const A2UI_STATUS_VIEW_COMPONENT = 'AgentSurfacesStatusView' as const;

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

export interface A2UiComponentNode {
  readonly id: string;
  readonly component: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface A2UiSurfaceUpdateMessage {
  readonly surfaceUpdate: {
    readonly surfaceId: string;
    readonly components: readonly A2UiComponentNode[];
  };
}

export interface A2UiDataModelUpdateMessage {
  readonly dataModelUpdate: {
    readonly surfaceId: string;
    readonly path?: string;
    readonly contents: Readonly<Record<string, unknown>>;
  };
}

export interface A2UiBeginRenderingMessage {
  readonly beginRendering: {
    readonly surfaceId: string;
    readonly root: string;
    readonly catalogId?: string;
  };
}

export type A2UiProtocolMessage =
  | A2UiSurfaceUpdateMessage
  | A2UiDataModelUpdateMessage
  | A2UiBeginRenderingMessage;

export interface A2UiTriageRenderOptions extends SurfaceImagePolicyOptions {
  readonly title?: string;
  readonly summary?: string;
  readonly state?: Partial<TriageListStateV1>;
  readonly catalogId?: string;
  readonly rootId?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface A2UiChoiceRenderOptions extends SurfaceImagePolicyOptions {
  readonly state?: Partial<ChoiceStateV1>;
  readonly catalogId?: string;
  readonly rootId?: string;
}

export interface A2UiStatusViewRenderOptions extends SurfaceImagePolicyOptions {
  readonly catalogId?: string;
  readonly rootId?: string;
}

export interface A2UiUserActionPayload {
  readonly name: string;
  readonly surfaceId: string;
  readonly sourceComponentId?: string;
  readonly timestamp?: string;
  readonly context?: Readonly<Record<string, unknown>>;
}

export interface A2UiUserActionEvent {
  readonly userAction: A2UiUserActionPayload;
}

export type A2UiParsedSurfaceAction =
  | {
      readonly kind: 'triage';
      readonly surfaceId: string;
      readonly action: TriageActionV1;
      readonly sourceComponentId?: string;
      readonly timestamp?: string;
    }
  | {
      readonly kind: 'choice';
      readonly surfaceId: string;
      readonly action: ChoiceActionV1;
      readonly sourceComponentId?: string;
      readonly timestamp?: string;
    };

export type A2UiParseResult =
  | { readonly ok: true; readonly value: A2UiParsedSurfaceAction }
  | { readonly ok: false; readonly error: SurfaceDispatchErrorV1 };

export interface A2UiActionDispatcher {
  dispatch(event: unknown): Promise<SurfaceDispatchResultV1>;
}
