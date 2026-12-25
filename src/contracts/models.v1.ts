// Draft of the canvas and multiplayer models for @ergondev/agent-surfaces.
// Every value is plain JSON, so the same shapes work in Rust, Swift and Kotlin.

import type { SurfaceOpV1 } from './binding.v1.js';

/** A list that people and agents can change. Rows have stable ids, so a write never uses an index. */
export interface KeyedV1<T> {
  readonly order: readonly string[];
  readonly byId: Readonly<Record<string, T>>;
}

/** An id that the host turns into a URL. A surface never loads a URL that an agent supplies. */
export type AssetRefV1 = string;

/** The host sets all of these fields from the login of the connection. A client or an agent never names itself. */
export interface ActorV1 {
  readonly id: string;
  readonly kind: 'human' | 'agent' | 'system';
  readonly name: string;
  readonly avatar?: AssetRefV1;
  /** For an agent: the person or agent that it works for. */
  readonly onBehalfOf?: string;
}

/** What the person can do here, by the name of the action. The host checks each write again. A locked control shows the reason. */
export type CanV1 = Readonly<Record<string, { readonly allowed: boolean; readonly reason?: string }>>;

// ---------------------------------------------------------------- places

/** Exact frame time. 24000/1001 frames per second has no rounding error. */
export interface FrameTimeV1 {
  readonly value: number;
  readonly rate: { readonly num: number; readonly den: number };
}
export interface FrameRangeV1 {
  readonly start: FrameTimeV1;
  readonly duration: FrameTimeV1;
}

/** Fractions from 0 to 1, from the top left corner, after the image is turned upright. */
export type ShapeV1 =
  | { readonly kind: 'point'; readonly x: number; readonly y: number }
  | { readonly kind: 'box'; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  /** Objects, not pairs: the Rust generator cannot read a tuple in a JSON Schema. */
  | { readonly kind: 'polygon'; readonly points: readonly { readonly x: number; readonly y: number }[] }
  | { readonly kind: 'mask'; readonly mask: AssetRefV1 };

/** One union for comments, cursors, quotes and proposals. */
export type PlaceV1 =
  | { readonly kind: 'whole' }
  /** Unicode code points, start included, end excluded. */
  | { readonly kind: 'text'; readonly block?: string; readonly start: number; readonly end: number }
  | { readonly kind: 'cell'; readonly rowId: string; readonly columnId?: string }
  /** A part of a 3D model. */
  | { readonly kind: 'part'; readonly partId: string }
  | { readonly kind: 'element'; readonly elementId: string; readonly selector?: string }
  | { readonly kind: 'region'; readonly shape: ShapeV1 }
  | { readonly kind: 'time'; readonly range: FrameRangeV1; readonly shape?: ShapeV1 }
  | { readonly kind: 'lines'; readonly file: string; readonly side: 'old' | 'new'; readonly start: number; readonly end: number };

export interface AnchorV1 {
  /** The artefact, message or table. */
  readonly target: string;
  /** The version that the author saw. */
  readonly version: string;
  readonly place: PlaceV1;
  /** Facts that find the place again after a change. */
  readonly hints?: {
    readonly text?: string;
    readonly before?: string;
    readonly after?: string;
    readonly hash?: string;
  };
}

/** Each viewer computes this. It is never stored. */
export type AnchorStateV1 = 'exact' | 'moved' | 'stale' | 'lost';

// ---------------------------------------------------------------- people and agents together

export interface PresenceV1 {
  readonly actor: ActorV1;
  /** One person can have two tabs, so the key is the session. */
  readonly sessionId: string;
  readonly activity: 'active' | 'idle' | 'working' | 'away';
  /** What this participant looks at or changes now. For an agent this is its cursor. */
  readonly at?: AnchorV1;
  readonly selection?: PlaceV1;
  readonly typing?: boolean;
  /** Short text such as "Edits row 14". */
  readonly note?: string;
}

export interface QuoteV1 {
  readonly anchor: AnchorV1;
  /** A short copy, so the quote stays readable when the source changes. */
  readonly text?: string;
  readonly preview?: AssetRefV1;
  readonly author?: ActorV1;
}

export interface CommentV1 {
  readonly id: string;
  readonly author: ActorV1;
  readonly body: string;
  readonly createdAt: string;
  readonly editedAt?: string;
  readonly quote?: QuoteV1;
  readonly attachments?: readonly AssetRefV1[];
}

export interface CommentThreadV1 {
  readonly id: string;
  /** The number on the pin. The host gives it once. */
  readonly number: number;
  readonly revision: string;
  readonly anchor: AnchorV1;
  readonly status: 'open' | 'agent_working' | 'needs_review' | 'resolved';
  readonly assignee?: string;
  readonly comments: KeyedV1<CommentV1>;
}

export interface UploadV1 {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly state: 'waiting' | 'uploading' | 'processing' | 'ready' | 'failed' | 'refused';
  readonly sent?: number;
  readonly asset?: AssetRefV1;
  readonly error?: string;
}

/** Binary data does not travel in JSON frames. The host supplies these two functions. */
export interface SurfaceAssetsV1 {
  resolve(ref: AssetRefV1, options?: { readonly width?: number }): Promise<{ readonly url: string; readonly expiresAt?: string }>;
  put(
    file: Blob,
    options: { readonly name: string; readonly signal?: AbortSignal; onProgress?(sent: number, total: number): void },
  ): Promise<{ readonly ref: AssetRefV1 }>;
}

// ---------------------------------------------------------------- versions and proposals

export interface VersionV1 {
  readonly id: string;
  readonly number: number;
  readonly author: ActorV1;
  readonly createdAt: string;
  readonly note?: string;
  readonly parent?: string;
  /** The person who accepted the change of an agent. */
  readonly acceptedBy?: ActorV1;
  /** Parts that a new generation must not change. */
  readonly locks?: readonly PlaceV1[];
}

/** One shape for a text change, a cell change, a design change and a code change. */
export interface ProposalV1 {
  readonly id: string;
  readonly author: ActorV1;
  readonly summary: string;
  readonly target: string;
  /** The version that the agent changed. */
  readonly base: string;
  readonly parts: KeyedV1<ProposalPartV1>;
  /** A hash of the parts. An accept names it, so nothing can change between the look and the press. */
  readonly digest: string;
}
export interface ProposalPartV1 {
  readonly id: string;
  readonly place: PlaceV1;
  /** The host calculates both from the base version and `ops`. It ignores values from an agent, so a person sees what the host applies. */
  readonly before?: unknown;
  readonly after?: unknown;
  /** The host refuses a part that changes something outside `place`. */
  readonly ops: readonly SurfaceOpV1[];
  readonly state: 'open' | 'accepted' | 'rejected' | 'stale';
}

// ---------------------------------------------------------------- editors

export interface DocumentV1 {
  readonly id: string;
  readonly version: string;
  readonly format: 'markdown' | 'rich_text' | 'code';
  readonly language?: string;
  readonly blocks: KeyedV1<{ readonly id: string; readonly kind: string; readonly text: string; readonly attrs?: Readonly<Record<string, unknown>> }>;
  /** Set when a shared text engine such as Yjs or Loro owns the body. */
  readonly shared?: { readonly engine: string; readonly room: string };
}

export interface RecordTableV1 {
  readonly id: string;
  readonly columns: KeyedV1<RecordColumnV1>;
  readonly rows: KeyedV1<RecordRowV1>;
  readonly total?: number;
  readonly nextPage?: string;
}
export interface RecordColumnV1 {
  readonly id: string;
  readonly label: string;
  readonly type: 'text' | 'number' | 'boolean' | 'date' | 'choice' | 'reference' | 'json';
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly choices?: readonly { readonly value: string; readonly label: string }[];
}
export interface RecordRowV1 {
  readonly id: string;
  readonly revision: string;
  readonly cells: Readonly<Record<string, unknown>>;
  readonly changedBy?: ActorV1;
}

export interface ImageEditV1 {
  readonly id: string;
  readonly version: string;
  readonly base: AssetRefV1;
  readonly width: number;
  readonly height: number;
  readonly regions: KeyedV1<ImageRegionV1>;
  readonly results: KeyedV1<TakeV1>;
}
export interface ImageRegionV1 {
  readonly id: string;
  readonly label: string;
  readonly shape: ShapeV1;
  readonly intent: 'change' | 'keep' | 'note';
  readonly prompt?: string;
}

/** One result of a generation. Images and clips use the same shape. */
export interface TakeV1 {
  readonly id: string;
  readonly state: 'queued' | 'generating' | 'ready' | 'failed' | 'cancelled';
  readonly media?: AssetRefV1;
  readonly progress?: number;
  readonly prompt?: string;
  readonly model?: string;
  readonly seed?: string;
  readonly inputs?: readonly { readonly role: 'first_frame' | 'last_frame' | 'reference' | 'extend_from'; readonly ref: string }[];
  readonly error?: string;
}

export interface TimelineV1 {
  readonly id: string;
  readonly version: string;
  readonly rate: { readonly num: number; readonly den: number };
  readonly tracks: KeyedV1<TrackV1>;
}
export interface TrackV1 {
  readonly id: string;
  readonly kind: 'video' | 'audio' | 'caption';
  readonly clips: KeyedV1<ClipV1>;
}
export interface ClipV1 {
  readonly id: string;
  /** A clip with no takes is a gap. */
  readonly range: FrameRangeV1;
  readonly label?: string;
  readonly takes: KeyedV1<TakeV1>;
  readonly activeTake?: string;
  readonly regions?: KeyedV1<TimedRegionV1>;
}
/** A region that can move: the shape between two keys is a straight blend. */
export interface TimedRegionV1 {
  readonly id: string;
  readonly intent: 'change' | 'keep' | 'note';
  readonly prompt?: string;
  readonly keys: readonly { readonly at: FrameTimeV1; readonly shape: ShapeV1 }[];
}

export interface ChangeSetV1 {
  readonly id: string;
  readonly base: string;
  readonly head: string;
  readonly files: KeyedV1<ChangedFileV1>;
}
export interface ChangedFileV1 {
  readonly id: string;
  readonly path: string;
  readonly oldPath?: string;
  readonly change: 'added' | 'modified' | 'deleted' | 'renamed';
  readonly added: number;
  readonly removed: number;
  /** Source of the patch text. The viewer loads it when the file opens. */
  readonly patch?: AssetRefV1;
  /** The full text of both sides, for "show more lines". */
  readonly oldText?: AssetRefV1;
  readonly newText?: AssetRefV1;
  /** Pictures of the rendered result, for a design review. */
  readonly before?: AssetRefV1;
  readonly after?: AssetRefV1;
  readonly viewed?: boolean;
}

/** One value that the host lets a person change in the inspector. */
export interface TweakV1 {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly control:
    | { readonly kind: 'number'; readonly min?: number; readonly max?: number; readonly step?: number; readonly unit?: string }
    | { readonly kind: 'choice'; readonly options: readonly { readonly value: string; readonly label: string }[] }
    | { readonly kind: 'toggle' }
    | { readonly kind: 'colour' }
    | { readonly kind: 'text' };
  readonly value: unknown;
  readonly initial: unknown;
}
