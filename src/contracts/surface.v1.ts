// Draft of the surface document for @ergondev/agent-surfaces. Plain JSON, no functions, no HTML, no CSS.
//
// 1. Structure comes from the document only. Data is never read as structure: a value from a source that looks like
//    `{ "$event": ... }` or `{ "$msg": ... }` stays plain data. So data cannot add an action, a text or a hidden read.
// 2. What a reader does not know fails closed. An unknown condition hides the node. An unknown part of an action makes the
//    control not available. An unknown part of a list gives no rows, and not all rows. Each case gives a diagnostic.
// 3. A press is all or nothing. When one action of an event is not available, the event does nothing.
import type { SurfaceSourceRefV1 } from './binding.v1.js';

// ---------------------------------------------------------------- values

/** A live value. The path is RFC 6901. With no leading slash it starts at the current row of `each`. `@key` is the key of that row, and `@up/` goes to the row around it. */
export interface BindV1 {
  readonly $bind: string;
  /** Used while the value is missing or null. */
  readonly else?: ValueV1;
}
/** The number of rows in a list, or of fields in an object. With `filled`, only those that have a value: not false, 0 or an empty text. */
export interface CountV1 {
  readonly $count: string;
  readonly filled?: boolean;
}
/** The ids of the rows in a list. For an object: the names of the fields that are filled. It turns ticks `{ a: true, b: false }` into `["a"]`. */
export interface KeysV1 {
  readonly $keys: string;
}
/** Choose by a word from the data, for example an icon for a state. A boolean uses the names `true` and `false`. */
export interface MapV1 {
  readonly $map: ValueV1;
  readonly of: Readonly<Record<string, ValueV1>>;
  readonly else?: ValueV1;
}
/** True when both values have the same content. */
export interface IsV1 {
  readonly $is: readonly [ValueV1, ValueV1];
}
/** A text of the package or of the host in ICU MessageFormat, with values. The platform formats it, so plural forms and dates follow the language of the person. */
export interface MessageV1 {
  readonly $msg: string;
  readonly args?: Readonly<Record<string, ValueV1>>;
}
/** A value from the press itself: `/value` and parts of it, `/actionId`, `/time`. Allowed only inside `on`. */
export interface EventValueV1 {
  readonly $event: string;
}
/** Use this when real data has a name such as `$bind`. */
export interface LiteralV1 {
  readonly $literal: unknown;
}
export type ValueV1<T = unknown> = T | BindV1 | CountV1 | KeysV1 | MapV1 | IsV1 | MessageV1 | EventValueV1 | LiteralV1;

// ---------------------------------------------------------------- actions

/**
 * Asks the host. Only a surface can do this, never a component template.
 * A path in `expect` and `optimistic` starts with the source. `@value` and `@value.name` are parts of the event, for example the row of a grid.
 * `@action` is the new action id, for a new row. A path never has a row number.
 */
export interface HostActionV1 {
  /** The host has a list of the types that the author of the document can send. */
  readonly type: string;
  readonly payload?: ValueV1;
  /** The source that the action changes. Not necessary when `expect` or `optimistic` names it. */
  readonly target?: string;
  /**
   * The path of the revision that the person sees, for example `revision` in a row. With no revision there, the action is not available.
   * After a long edit, `seen` is the revision from the start of the edit. Then the host can refuse a write on something that changed.
   */
  readonly expect?: string | { readonly path: string; readonly seen: ValueV1 };
  /** The change to show at once. */
  readonly optimistic?: readonly (
    | { readonly op: 'add' | 'replace'; readonly path: string; readonly value: ValueV1 }
    | { readonly op: 'remove'; readonly path: string }
  )[];
}
/** Changes the state of this screen, with no host. Paths start with `/local/` in a surface and with `/state/` in a template. */
export interface SetActionV1 {
  readonly set: Readonly<Record<string, ValueV1>>;
}
/** In a template only: calls the event `emit` of the component. The surface decides what the event does. */
export interface EmitActionV1 {
  readonly emit: string;
  readonly value?: ValueV1;
}
export type ActionV1 = HostActionV1 | SetActionV1 | EmitActionV1;

/** These events come while a person types, looks or closes something. They can use `set`, but they never send anything to the host. */
export const QUIET_EVENTS_V1 = {
  field: ['change', 'cancel'], slider: ['change'], overlay: ['close'], disclosure: ['change'], tabs: ['change'],
  group: ['cancel'], list: ['cancel'], text: ['select'], markdown: ['select'],
} as const;

// ---------------------------------------------------------------- the document

export type DensityV1 = 'line' | 'card' | 'full';

export interface TestV1 {
  readonly value: ValueV1;
  /** With no `equals`, the value must be filled: not missing, false, 0, or an empty text, list or object. */
  readonly equals?: ValueV1;
  readonly not?: boolean;
}
export interface EachV1 {
  /** The path of a list: `{ order, byId }`, or an array with a key field. */
  readonly each: string;
  /** The key field in an array. Default `id`. */
  readonly key?: string;
  readonly node: string;
  /** Where the first window is. A feed starts at the `end`, so a window that stops early keeps the newest rows. Default `start`. */
  readonly from?: 'start' | 'end';
}
export interface NodeV1 {
  /** A primitive (`stack`) or a component (`task-card`). `slot` in a template is the place for the children of the component. */
  readonly type: string;
  /** The major version. Default 1. */
  readonly v?: number;
  readonly props?: Readonly<Record<string, ValueV1>>;
  /** The name for a screen reader, when the visible text is not enough. */
  readonly name?: ValueV1<string>;
  readonly description?: ValueV1<string>;
  readonly density?: DensityV1;
  /** A screen reader says this part when it appears or changes. Not for a text that streams. */
  readonly announce?: boolean;
  /** The first focus of the surface, for a keyboard and for a TV. Default: the first control. */
  readonly first?: boolean;
  /** Ids of other nodes, or one node repeated for each row. One node has one place. */
  readonly children?: readonly string[] | EachV1;
  /** One condition, or a list in which all must hold. If not, the node is not there. */
  readonly when?: TestV1 | readonly TestV1[];
  /** One action or several. At most one of them goes to the host. */
  readonly on?: Readonly<Record<string, ActionV1 | readonly ActionV1[]>>;
  /** The node to draw when this renderer does not know `type` or `v`. */
  readonly fallback?: string;
}

export interface SurfaceDocumentV1 {
  /** A reader that does not know this value draws nothing. */
  readonly schema: 'agent-surfaces.surface.v1';
  readonly id: string;
  /**
   * Each source is in the data at `/<alias>`. `local` and `links` are reserved: the state of this screen, and the link state of each source.
   * A value in `params` can read `/local`, so a filter, a sort order or a page needs no host action.
   */
  readonly sources?: Readonly<Record<string, SurfaceSourceRefV1>>;
  readonly root: string;
  readonly nodes: Readonly<Record<string, NodeV1>>;
}

/** A component as data. It sees only `/props`, `/on` and `/state`, never the data of the surface. */
export interface TemplateV1 {
  /**
   * First values of `/state`. The core keeps the state of each instance at `/local/$state/<key>:<type>@<major>#<id>`, where `id` is the prop `id`.
   * A surface cannot read or write this place. Another record or another major starts with a new state.
   */
  readonly state?: Readonly<Record<string, unknown>>;
  /** One start node for each density. `card` is used when the wanted one is missing. */
  readonly roots: Readonly<Partial<Record<DensityV1, string>>>;
  readonly nodes: Readonly<Record<string, NodeV1>>;
}

// ---------------------------------------------------------------- resolve(document, view, options) -> { tree, complete, diagnostics }

/** Only the rows of the window are resolved. The renderer moves the window, and keeps the row with the focus or with an open edit. */
export interface WindowV1 {
  /** The id of the first row. Missing: the window is at the side that `from` names. */
  readonly first?: string;
  /**
   * Missing: the list takes its rows from the budget `limits.rows`. A renderer that knows the height of the list sends a count.
   * A count with a fraction is rounded up, so a row that is half visible is drawn.
   */
  readonly count?: number;
  /** These rows are always resolved. A row outside the window does not use the budget. */
  readonly keep?: readonly string[];
}
export interface SurfaceViewV1 {
  readonly data: Readonly<Record<string, unknown>>;
  readonly links?: Readonly<Record<string, unknown>>;
  /** The own writes that have no end yet, from the core. */
  readonly pending?: readonly { readonly target?: string; readonly paths: readonly string[]; readonly status: string }[];
  /** By the key of the list node. */
  readonly windows?: Readonly<Record<string, WindowV1>>;
}
/** The host sets all four. They are whole numbers. The limit of `rows` only makes lists shorter. The other three make `complete` false. */
export interface SurfaceLimitsV1 {
  readonly depth: number;
  readonly nodes: number;
  /**
   * One budget of rows for all lists that have no `count` from the renderer. The lists use it in the order of the document.
   * Such a list also starts no new row when half of `nodes` is used. So a long list leaves room for the part after it.
   * The surface can still reach the limit of `nodes` when one row, or the part after the list, is very large.
   */
  readonly rows: number;
  /** Values that are read, copied or compared. It stops a small document that makes a lot of work. */
  readonly work: number;
}
export interface SurfaceOptionsV1 {
  /** The majors of each primitive and component that this renderer knows. */
  readonly registry: Readonly<Record<string, readonly number[]>>;
  readonly templates?: Readonly<Record<string, TemplateV1>>;
  readonly limits: SurfaceLimitsV1;
  readonly density?: DensityV1;
  /** The action types that the author of this document can send. Missing: all, for a document of the host itself. */
  readonly actions?: readonly string[];
}

/** Fill the place `at` with the value `from` of the press. */
export interface HoleV1 {
  readonly at: string;
  readonly from: string;
}
/** Format the message `key` with `args`, and put the text at `at` (for example `/props/text`). */
export interface TextV1 {
  readonly at: string;
  readonly key: string;
  readonly args: Readonly<Record<string, unknown>>;
}
/** A path is a list of segments, and the first one is the source. A segment that only the press knows is null and has a hole. */
export type ResolvedActionV1 =
  | {
      readonly type: string;
      readonly payload?: unknown;
      readonly target?: string;
      readonly expect?: { readonly path: readonly (string | null)[]; readonly revision: string | null; readonly look?: true };
      readonly optimistic?: readonly { readonly op: string; readonly path: readonly (string | null)[]; readonly value?: unknown }[];
      readonly holes?: readonly HoleV1[];
    }
  | { readonly set: readonly { readonly path: string; readonly value: unknown }[]; readonly holes?: readonly HoleV1[] };

export type WriteMarkV1 = 'saving' | 'queued';
/** No bindings and no conditions, only what to draw. */
export interface ResolvedNodeV1 {
  /**
   * Stable for one row, so focus and typed text stay in place. No two nodes have the same key.
   * `<node>[<list>:<row>]`, with one bracket for each `each` around the node, and `<component>/` before the nodes of a template. So two lists can use one row node.
   */
  readonly key: string;
  readonly type: string;
  readonly v: number;
  readonly props: Readonly<Record<string, unknown>>;
  readonly name?: string | null;
  readonly description?: string | null;
  readonly density?: DensityV1;
  readonly announce?: true;
  readonly first?: true;
  readonly texts?: readonly TextV1[];
  readonly children: readonly ResolvedNodeV1[];
  /** The length of the full list, for the scroll bar and the screen reader. */
  readonly rows?: number;
  /** The id and the position of this row in the full list. */
  readonly row?: { readonly id: string; readonly at: number };
  readonly on?: Readonly<Record<string, readonly ResolvedActionV1[]>>;
  /** A write of this person on this row is on its way. */
  readonly write?: WriteMarkV1;
  /** The places in the props that a write changes now, for example one cell of a grid. */
  readonly writes?: readonly { readonly at: string; readonly write: WriteMarkV1 }[];
  /** The type that this renderer does not know. */
  readonly unknown?: string;
  /** The drawn template. A renderer with a native version of `type` ignores it. */
  readonly body?: ResolvedNodeV1;
}
export interface ResolveResultV1 {
  readonly tree: ResolvedNodeV1 | null;
  /** False: the limit of `depth`, `nodes` or `work` was reached. The renderer says so at the top, and no control sends anything to the host. */
  readonly complete: boolean;
  readonly diagnostics: readonly SurfaceDiagnosticV1[];
}
export interface SurfaceDiagnosticV1 {
  readonly code:
    | 'unknown_schema' | 'unknown_component' | 'unknown_form' | 'unknown_field' | 'unknown_action' | 'unknown_source' | 'reserved_source'
    | 'missing_node' | 'duplicate_key' | 'bad_key' | 'limit' | 'unsafe_name'
    | 'action_not_allowed' | 'template_action' | 'unbound_event' | 'quiet_event' | 'two_host_actions' | 'no_revision' | 'no_expect'
    | 'unsafe_optimistic_path' | 'unsafe_set_path' | 'private_state' | 'overlay_without_press' | 'event_outside_on' | 'message_in_action';
  readonly node: string;
}

// ---------------------------------------------------------------- rules for every renderer

/**
 * 1. A press uses the action that was on the screen when the key or the pointer went down. If another action has this key at the release, the press does nothing.
 * 2. After the action under a key changed, the control ignores a press for a short time. The host sets the time.
 * 3. The name of the author of a surface is outside the surface, and the surface cannot draw over it.
 * 4. An overlay stays inside the frame of the surface.
 * 5. A text from data never changes the direction of the text beside it. Code, paths, links and ids show hidden direction characters as marks.
 * 6. When the host refuses a write, the shell puts the draft back with the `back` list that `press` returned. It never writes over newer text.
 */
export type RendererRulesV1 = never;
