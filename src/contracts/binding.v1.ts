// Live data contract for @ergondev/agent-surfaces.
// All values are plain JSON: no NaN, no Infinity, no `undefined`. Two values are equal when their content is equal. Key order has no meaning.
import type {
  SurfaceActionEnvelopeV1,
  SurfaceDispatchErrorV1,
  SurfaceDispatchResultV1,
  SurfaceHostAdapterV1,
} from '../core/contracts.js';

/** A named query. The host owns the list of names. The contract has no query language. Two references are equal when `source` and `params` are equal. No `params` is the same as `{}`. */
export interface SurfaceSourceRefV1 {
  readonly source: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/** RFC 6902 subset with RFC 6901 paths, plus `append` for token streams. */
export type SurfaceOpV1 =
  | { readonly op: 'add' | 'replace'; readonly path: string; readonly value: unknown }
  | { readonly op: 'remove'; readonly path: string }
  | { readonly op: 'append'; readonly path: string; readonly value: string };

/** A position in one source. `epoch` names one run of one source, and `seq` in it is the same for all params. A host can also use one epoch for each set of params. */
export interface SurfacePositionV1 {
  readonly epoch: string;
  /** A whole number from 0 to 2^53 - 1. */
  readonly seq: number;
}

/** This action is now in the data of this frame. With `error`, an accepted action failed later. */
export interface SurfaceSettlementV1 {
  readonly actionId: string;
  /** The new revision of the thing that `expect.path` names. If the host gives it, `own` stays short. A revision name is never used again, also after a restore. */
  readonly revision?: string;
  readonly error?: SurfaceDispatchErrorV1;
  /** Not final: the host accepted this action and still works on it. The other fields are absent. */
  readonly pending?: true;
}

export type SurfaceLinkStateV1 = 'connecting' | 'live' | 'polling' | 'reconnecting' | 'offline';

/**
 * `settles` has three states: missing (this host does not list writes), empty (it lists, and nothing settled), or a list.
 * A stream that ends without `complete` is `lost`. A frame that a client cannot read is a fatal error, because a new try gives the same frame.
 */
export type SurfaceFrameV1 =
  | (SurfacePositionV1 & {
      readonly type: 'snapshot';
      readonly value: unknown;
      readonly cursor?: string;
      readonly settles?: readonly SurfaceSettlementV1[];
    })
  | (SurfacePositionV1 & {
      readonly type: 'delta';
      readonly base: number;
      readonly ops: readonly SurfaceOpV1[];
      readonly cursor?: string;
      readonly settles?: readonly SurfaceSettlementV1[];
    })
  /** Information only. The subscription stays open. */
  | { readonly type: 'link'; readonly state: SurfaceLinkStateV1 }
  /** This connection ended. The core opens the next one. A transport never reconnects by itself. */
  | { readonly type: 'lost'; readonly retryAfterMs?: number }
  | { readonly type: 'complete' }
  /** `clear` removes the last value, for example when access is revoked. */
  | {
      readonly type: 'error';
      readonly error: SurfaceDispatchErrorV1;
      readonly fatal: boolean;
      readonly clear?: boolean;
    };

/** Protects one thing in the source, which `path` names. The host accepts the write only if each revision after `revision` was made by a write in `own`. */
export interface SurfaceExpectV1 {
  readonly path: string;
  /** The revision that the person saw. */
  readonly revision: string;
  /** Set by the core: the action ids of this person's other writes to it that can come after `revision`. */
  readonly own?: readonly string[];
}

/** The action envelope with a required id, which is the idempotency key. */
export interface SurfaceMutationV1<
  TType extends string = string,
  TPayload = Record<string, unknown>,
> extends SurfaceActionEnvelopeV1<TType, TPayload> {
  readonly actionId: string;
  /** The alias of the source that this write changes. */
  readonly target?: string;
  readonly expect?: SurfaceExpectV1;
  /** The epoch of the target source that the core saw last. A host in a later run changes nothing and answers `unknown`. */
  readonly epoch?: string;
  /** Set by the core: writes to this source that it gave up. The host records each id that it does not know as rejected, before it does this write. */
  readonly cancel?: readonly string[];
}

export interface SurfaceMutationResultV1<TData = unknown> extends SurfaceDispatchResultV1<TData> {
  /** Only a host that lists settlements can answer `accepted`. */
  readonly outcome: 'applied' | 'accepted' | 'rejected' | 'unknown';
  /** The position of the write in the source that `on` names, in its current epoch. */
  readonly at?: SurfacePositionV1;
  /** A promise: a subscription that opens after this reply sees the write. */
  readonly readYourWrites?: true;
  /** The new revision of the thing that `expect.path` names. */
  readonly revision?: string;
  /** The current server value, sent with a conflict. */
  readonly current?: unknown;
}

export interface SurfaceSubscribeOptionsV1 {
  /** Continue after this cursor. Without it, the first data frame is a snapshot. */
  readonly cursor?: string;
  /** Writes with no proof yet. The first answer settles each one that the host has finished. */
  readonly awaiting?: readonly string[];
}

export interface SurfaceDataBindingV1 {
  /** One subscription is one connection. */
  subscribe(
    ref: SurfaceSourceRefV1,
    observer: (frame: SurfaceFrameV1) => void,
    options?: SurfaceSubscribeOptionsV1,
  ): { close(): void };
  /** The promise always ends. A lost or late reply is `unknown`. */
  mutate(mutation: SurfaceMutationV1, on?: SurfaceSourceRefV1): Promise<SurfaceMutationResultV1>;
  /** Optional. Short-lived state, such as presence. A loss is harmless. */
  signal?(ref: SurfaceSourceRefV1, value: unknown): void;
}

/** One additive field on the host adapter. Hosts without it keep `dispatch` only. */
export interface SurfaceHostAdapterWithBindingV1 extends SurfaceHostAdapterV1 {
  readonly binding?: SurfaceDataBindingV1;
}
